import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAFFIC_PATTERNS,
  generateTraffic,
  runSimulation,
  compareAlgorithms,
  simulateCluster,
  jainsFairnessIndex,
  percentile,
} from '../src/index.js';

test('generateTraffic is strictly deterministic for identical seeds', () => {
  for (const pattern of TRAFFIC_PATTERNS) {
    const a = generateTraffic({ pattern, durationMs: 5000, ratePerSec: 20, seed: 123 });
    const b = generateTraffic({ pattern, durationMs: 5000, ratePerSec: 20, seed: 123 });
    assert.deepEqual(a, b, `Pattern ${pattern} must be deterministic`);
    assert.ok(a.length > 0);
  }
});

test('boundary-attack exposes fixed-window overshoot vs sliding-log', () => {
  const trace = generateTraffic({
    pattern: 'boundary-attack',
    durationMs: 8000,
    ratePerSec: 20,
    windowMs: 1000,
    seed: 42,
  });
  const cmp = compareAlgorithms({
    trace,
    config: { ratePerSec: 20, windowMs: 1000, burst: 20, queueCapacity: 20 },
    durationMs: 8000,
    seed: 42,
  });
  const fixed = cmp.results.find((r) => r.algorithm === 'fixed-window');
  const slideLog = cmp.results.find((r) => r.algorithm === 'sliding-log');

  assert.ok(fixed.metrics.boundaryExploitRatio > 1.5, 'Fixed window must exhibit boundary burst');
  assert.ok(slideLog.metrics.boundaryExploitRatio < fixed.metrics.boundaryExploitRatio);
  assert.equal(cmp.ranking.length, 6);
  assert.equal(cmp.ranking[0].rank, 1);
});

test('Retry storm amplifies total processed traffic compared to fail-fast', () => {
  const trace = generateTraffic({
    pattern: 'flash-crowd',
    durationMs: 6000,
    ratePerSec: 15,
    seed: 9,
  });
  const noRetry = runSimulation({
    algorithm: 'token-bucket',
    trace,
    config: { ratePerSec: 15, burst: 15, windowMs: 1000 },
    durationMs: 6000,
    retryMode: 'none',
  });
  const storm = runSimulation({
    algorithm: 'token-bucket',
    trace,
    config: { ratePerSec: 15, burst: 15, windowMs: 1000 },
    durationMs: 6000,
    retryMode: 'immediate',
    maxRetries: 2,
  });
  assert.ok(storm.metrics.totalRetries > 0);
  assert.ok(storm.metrics.totalProcessed > noRetry.metrics.totalProcessed);
  assert.ok(storm.metrics.retryAmplification > 1);
});

test('simulateCluster shows 0% drift for atomic and positive drift for local-only', () => {
  const trace = generateTraffic({
    pattern: 'flash-crowd',
    durationMs: 8000,
    ratePerSec: 25,
    seed: 7,
  });
  const cfg = { ratePerSec: 25, burst: 25, windowMs: 1000 };

  const atomic = simulateCluster({
    algorithm: 'gcra',
    trace,
    config: cfg,
    nodes: 4,
    syncMode: 'atomic',
  });
  assert.equal(atomic.overAdmissionCount, 0);
  assert.equal(atomic.overAdmissionPct, 0);

  const localOnly = simulateCluster({
    algorithm: 'gcra',
    trace,
    config: cfg,
    nodes: 4,
    syncMode: 'local-only',
  });
  assert.ok(localOnly.overAdmissionPct > 10);
  assert.equal(localOnly.nodeStats.length, 4);
});

test('Metrics helpers compute exact percentiles and Jain fairness index', () => {
  assert.equal(percentile([], 95), 0);
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 100), 50);
  assert.equal(Number(jainsFairnessIndex([1, 1, 1, 1]).toFixed(4)), 1);
  assert.equal(Number(jainsFairnessIndex([1, 0, 0, 0]).toFixed(4)), 0.25);
});
