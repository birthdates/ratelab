/**
 * @fileoverview Quantitative evaluation metrics for rate-limiting simulations:
 * percentiles, boundary burst exploit ratio, Jain's fairness index, goodput,
 * memory footprint, and composite algorithm ranking.
 */

export function percentile(values, p) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Jain's Fairness Index: (sum x_i)^2 / (n * sum x_i^2).
 * Returns value in [1/n, 1.0], where 1.0 means perfectly equal throughput shares.
 */
export function jainsFairnessIndex(values) {
  if (!values || values.length === 0) return 1;
  const n = values.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const sumSq = values.reduce((a, b) => a + b * b, 0);
  if (sumSq === 0) return 1;
  return (sum * sum) / (n * sumSq);
}

/**
 * Computes comprehensive metrics for one simulation run.
 */
export function computeSimulationMetrics({
  algorithm,
  series,
  delays,
  perTenant,
  config,
  durationMs,
  bucketMs,
  maxMemoryBytes,
  totalOriginal,
  totalRetries,
}) {
  const totalProcessed = series.reduce((s, b) => s + b.total, 0);
  const allowed = series.reduce((s, b) => s + b.allowed, 0);
  const rejected = series.reduce((s, b) => s + b.rejected, 0);
  const delayed = series.reduce((s, b) => s + b.delayed, 0);

  const allowRatePct = totalProcessed > 0 ? (allowed / totalProcessed) * 100 : 0;
  const rejectRatePct = totalProcessed > 0 ? (rejected / totalProcessed) * 100 : 0;
  const goodputRps = durationMs > 0 ? allowed / (durationMs / 1000) : 0;

  // Expected max requests per bucket at steady quota
  const bucketQuota = Math.max(1e-6, config.ratePerSec * (bucketMs / 1000));
  const peakBucketAllowed = series.reduce((m, b) => Math.max(m, b.allowed), 0);
  const maxBurstRatio = peakBucketAllowed / bucketQuota;

  // Rolling per-window max admission to expose fixed-window 2x boundary cliffs
  const bucketsPerWindow = Math.max(1, Math.round(config.windowMs / bucketMs));
  let maxWindowAllowed = 0;
  for (let i = 0; i < series.length; i++) {
    let winSum = 0;
    for (let j = i; j < Math.min(series.length, i + bucketsPerWindow); j++) {
      winSum += series[j].allowed;
    }
    if (winSum > maxWindowAllowed) maxWindowAllowed = winSum;
  }
  const configuredWinLimit = Math.max(1, config.limitPerWindow);
  const boundaryExploitRatio = maxWindowAllowed / configuredWinLimit;

  const tenantShares = perTenant.map((t) =>
    t.total > 0 ? t.allowed / t.total : 0
  );
  const fairnessIndex = jainsFairnessIndex(tenantShares);

  return {
    algorithm,
    totalOriginal,
    totalRetries,
    totalProcessed,
    allowed,
    rejected,
    delayed,
    allowRatePct: Number(allowRatePct.toFixed(1)),
    rejectRatePct: Number(rejectRatePct.toFixed(1)),
    goodputRps: Number(goodputRps.toFixed(2)),
    maxBurstRatio: Number(maxBurstRatio.toFixed(2)),
    boundaryExploitRatio: Number(boundaryExploitRatio.toFixed(2)),
    maxWindowAllowed,
    configuredWinLimit: Number(configuredWinLimit.toFixed(1)),
    p50DelayMs: Number(percentile(delays, 50).toFixed(1)),
    p95DelayMs: Number(percentile(delays, 95).toFixed(1)),
    p99DelayMs: Number(percentile(delays, 99).toFixed(1)),
    maxMemoryBytes,
    fairnessIndex: Number(fairnessIndex.toFixed(3)),
    retryAmplification:
      totalOriginal > 0 ? Number((totalProcessed / totalOriginal).toFixed(2)) : 1,
  };
}

/**
 * Ranks algorithms using a balanced composite score emphasizing:
 * - quota precision (penalizing boundary overshoot > 1.1x)
 * - memory efficiency
 * - fairness
 * - low queuing latency
 */
export function rankAlgorithmComparisons(results) {
  const maxMem = Math.max(1, ...results.map((r) => r.metrics.maxMemoryBytes));
  const maxDelay = Math.max(1, ...results.map((r) => r.metrics.p95DelayMs));

  return results
    .map((r) => {
      const m = r.metrics;
      const overshootPenalty = Math.max(0, m.boundaryExploitRatio - 1.15) * 40;
      const memScore = (1 - m.maxMemoryBytes / (maxMem * 1.1)) * 25;
      const fairnessScore = m.fairnessIndex * 25;
      const latencyScore = m.p95DelayMs > 0 ? (1 - m.p95DelayMs / (maxDelay * 1.2)) * 10 : 10;
      const precisionScore = Math.max(0, 40 - overshootPenalty);
      const score = Number((precisionScore + memScore + fairnessScore + latencyScore).toFixed(1));
      return {
        algorithm: r.algorithm,
        name: r.meta.name,
        score,
        allowRatePct: m.allowRatePct,
        boundaryExploitRatio: m.boundaryExploitRatio,
        maxMemoryBytes: m.maxMemoryBytes,
        p95DelayMs: m.p95DelayMs,
        fairnessIndex: m.fairnessIndex,
      };
    })
    .sort((a, b) => b.score - a.score)
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));
}
