/**
 * @fileoverview Discrete-event simulation runner that feeds a deterministic
 * request trace through any rate limiter, handles optional retry storms,
 * buckets telemetry into time series, and computes full performance metrics.
 */

import { ALGORITHM_IDS, ALGORITHM_META, createLimiter, normalizeLimiterConfig } from './algorithms.js';
import { computeSimulationMetrics, rankAlgorithmComparisons } from '../metrics/index.js';

/**
 * Simple deterministic PRNG (Mulberry32) used for retry jitter.
 */
function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Executes a single algorithm simulation against a pre-generated request trace.
 *
 * @param {object} params
 * @param {string} params.algorithm
 * @param {Array<{ t: number, key: string, cost?: number, retryAttempt?: number }>} params.trace
 * @param {object} params.config - Rate limiter config (ratePerSec, windowMs, burst, queueCapacity)
 * @param {number} [params.durationMs=10000]
 * @param {number} [params.bucketMs=250]
 * @param {'none'|'immediate'|'exponential'} [params.retryMode='none']
 * @param {number} [params.maxRetries=2]
 * @param {number} [params.seed=42]
 * @returns {object} Simulation result with events sample, time series, per-tenant stats, and metrics
 */
export function runSimulation({
  algorithm,
  trace,
  config,
  durationMs = 10000,
  bucketMs = 250,
  retryMode = 'none',
  maxRetries = 2,
  seed = 42,
}) {
  const normConfig = normalizeLimiterConfig(config);
  const limiter = createLimiter(algorithm, normConfig);
  const rng = createSeededRng(seed + 7919);

  // Clone and optionally schedule retries in chronological order
  const queue = trace
    .map((req) => ({
      t: req.t,
      key: req.key ?? 'default',
      cost: req.cost ?? 1,
      retryAttempt: req.retryAttempt ?? 0,
      isRetry: false,
    }))
    .sort((a, b) => a.t - b.t);

  const numBuckets = Math.max(1, Math.ceil(durationMs / bucketMs));
  const series = Array.from({ length: numBuckets }, (_, i) => ({
    index: i,
    startMs: i * bucketMs,
    endMs: (i + 1) * bucketMs,
    total: 0,
    allowed: 0,
    rejected: 0,
    delayed: 0,
    retries: 0,
    avgDelayMs: 0,
    delaySum: 0,
    fillRatio: 0,
    memoryBytes: 0,
  }));

  const tenantStats = new Map();
  const delays = [];
  const decisions = [];
  let maxMemoryBytes = 0;
  let totalOriginal = trace.length;
  let totalRetries = 0;
  let processed = 0;

  // Use a dynamic sorted buffer for retries to keep processing O(N log R)
  const retryBuffer = [];
  let baseIdx = 0;
  const maxEvents = Math.max(trace.length * 4, 25000);

  const popNextEvent = () => {
    const hasBase = baseIdx < queue.length;
    const hasRetry = retryBuffer.length > 0;
    if (!hasBase && !hasRetry) return null;
    if (!hasRetry) return queue[baseIdx++];
    if (!hasBase) return retryBuffer.shift();
    if (queue[baseIdx].t <= retryBuffer[0].t) return queue[baseIdx++];
    return retryBuffer.shift();
  };

  const pushRetry = (evt) => {
    let idx = retryBuffer.length;
    while (idx > 0 && retryBuffer[idx - 1].t > evt.t) idx--;
    retryBuffer.splice(idx, 0, evt);
  };

  let event;
  while ((event = popNextEvent()) !== null && processed < maxEvents) {
    if (event.t > durationMs) continue;
    processed++;

    const res = limiter.allow(event.key, event.t, event.cost);
    const bIdx = Math.min(numBuckets - 1, Math.max(0, Math.floor(event.t / bucketMs)));
    const bucket = series[bIdx];

    bucket.total += 1;
    if (event.isRetry) bucket.retries += 1;

    let tenant = tenantStats.get(event.key);
    if (!tenant) {
      tenant = { key: event.key, total: 0, allowed: 0, rejected: 0, delayed: 0, retries: 0 };
      tenantStats.set(event.key, tenant);
    }
    tenant.total += 1;
    if (event.isRetry) tenant.retries += 1;

    if (res.allowed) {
      bucket.allowed += 1;
      tenant.allowed += 1;
      if (res.delayed) {
        bucket.delayed += 1;
        tenant.delayed += 1;
        bucket.delaySum += res.delayMs;
        delays.push(res.delayMs);
      }
    } else {
      bucket.rejected += 1;
      tenant.rejected += 1;

      if (retryMode !== 'none' && event.retryAttempt < maxRetries) {
        const delayMs =
          retryMode === 'immediate'
            ? 15 + rng() * 25
            : Math.min(2000, Math.pow(2, event.retryAttempt) * 120 * (0.7 + rng() * 0.6));
        const retryAt = event.t + Math.max(delayMs, res.retryAfterMs * (retryMode === 'immediate' ? 0.2 : 1));
        if (retryAt <= durationMs) {
          totalRetries++;
          pushRetry({
            t: retryAt,
            key: event.key,
            cost: event.cost,
            retryAttempt: event.retryAttempt + 1,
            isRetry: true,
          });
        }
      }
    }

    const mem = limiter.totalMemoryBytes();
    if (mem > maxMemoryBytes) maxMemoryBytes = mem;
    bucket.memoryBytes = Math.max(bucket.memoryBytes, mem);
    bucket.fillRatio = res.internal?.fillRatio ?? 0;

    if (decisions.length < 400) {
      decisions.push({
        t: Number(event.t.toFixed(1)),
        key: event.key,
        cost: event.cost,
        allowed: res.allowed,
        delayed: res.delayed,
        delayMs: Number(res.delayMs.toFixed(1)),
        isRetry: event.isRetry,
        fillRatio: Number((res.internal?.fillRatio ?? 0).toFixed(3)),
      });
    }
  }

  for (const b of series) {
    b.avgDelayMs = b.delayed > 0 ? Number((b.delaySum / b.delayed).toFixed(2)) : 0;
    b.fillRatio = Number(b.fillRatio.toFixed(3));
    delete b.delaySum;
  }

  const perTenant = Array.from(tenantStats.values()).map((t) => ({
    ...t,
    allowRate: t.total > 0 ? Number(((t.allowed / t.total) * 100).toFixed(1)) : 0,
  }));

  const metrics = computeSimulationMetrics({
    algorithm,
    series,
    delays,
    perTenant,
    config: normConfig,
    durationMs,
    bucketMs,
    maxMemoryBytes,
    totalOriginal,
    totalRetries,
  });

  return {
    algorithm,
    meta: ALGORITHM_META[algorithm],
    config: normConfig,
    durationMs,
    bucketMs,
    retryMode,
    metrics,
    series,
    perTenant,
    decisions,
  };
}

/**
 * Benchmarks multiple algorithms side-by-side on the exact same seeded trace.
 */
export function compareAlgorithms({
  algorithms = ALGORITHM_IDS,
  trace,
  config,
  durationMs = 10000,
  bucketMs = 250,
  retryMode = 'none',
  maxRetries = 2,
  seed = 42,
}) {
  const results = algorithms.map((algorithm) =>
    runSimulation({
      algorithm,
      trace,
      config,
      durationMs,
      bucketMs,
      retryMode,
      maxRetries,
      seed,
    })
  );

  const ranking = rankAlgorithmComparisons(results);
  const recommendations = buildRecommendations(results, config);

  return {
    durationMs,
    bucketMs,
    retryMode,
    totalRequests: trace.length,
    config: normalizeLimiterConfig(config),
    results,
    ranking,
    recommendations,
  };
}

function buildRecommendations(results, config) {
  const notes = [];
  const fixed = results.find((r) => r.algorithm === 'fixed-window');
  const gcra = results.find((r) => r.algorithm === 'gcra');
  const slideLog = results.find((r) => r.algorithm === 'sliding-log');
  const leaky = results.find((r) => r.algorithm === 'leaky-bucket');

  if (fixed && fixed.metrics.boundaryExploitRatio > 1.25) {
    notes.push({
      severity: 'warn',
      title: 'Fixed-window boundary burst detected',
      detail: `Fixed Window allowed ${fixed.metrics.boundaryExploitRatio.toFixed(2)}x the configured per-window quota across a boundary cliff. Switch to GCRA or Sliding Window Counter for O(1) protection.`,
    });
  }

  if (gcra && slideLog && slideLog.metrics.maxMemoryBytes > gcra.metrics.maxMemoryBytes * 2) {
    notes.push({
      severity: 'info',
      title: 'Memory efficiency win with GCRA',
      detail: `GCRA peaked at ${gcra.metrics.maxMemoryBytes} B vs ${slideLog.metrics.maxMemoryBytes} B for Sliding Log (${(
        slideLog.metrics.maxMemoryBytes / Math.max(1, gcra.metrics.maxMemoryBytes)
      ).toFixed(1)}x smaller) with O(1) state per key.`,
    });
  }

  if (leaky && leaky.metrics.p95DelayMs > 0) {
    notes.push({
      severity: 'info',
      title: 'Traffic shaping latency trade-off',
      detail: `Leaky Bucket absorbed bursts via queuing with P95 delay of ${leaky.metrics.p95DelayMs.toFixed(1)} ms and max queue burst ratio of ${leaky.metrics.maxBurstRatio.toFixed(2)}x.`,
    });
  }

  const bestFairness = [...results].sort((a, b) => b.metrics.fairnessIndex - a.metrics.fairnessIndex)[0];
  if (bestFairness && bestFairness.perTenant.length > 1) {
    notes.push({
      severity: 'success',
      title: `Top multi-tenant fairness: ${bestFairness.meta.name}`,
      detail: `Achieved Jain's Fairness Index of ${bestFairness.metrics.fairnessIndex.toFixed(3)} across ${bestFairness.perTenant.length} tenants (rate ${config.ratePerSec ?? 20} req/s).`,
    });
  }

  return notes;
}
