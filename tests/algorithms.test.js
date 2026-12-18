import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALGORITHM_IDS,
  createLimiter,
  FixedWindowLimiter,
  SlidingLogLimiter,
  SlidingCounterLimiter,
  TokenBucketLimiter,
  LeakyBucketLimiter,
  GCRALimiter,
  AIMDLimiter,
  VegasLimiter,
  simulateAdaptiveConcurrency,
} from '../src/core/index.js';

test('FixedWindowLimiter enforces quota within window and resets on boundary', () => {
  const rl = new FixedWindowLimiter({ ratePerSec: 5, windowMs: 1000 });
  for (let i = 0; i < 5; i++) {
    assert.equal(rl.allow('k', i * 100).allowed, true);
  }
  const blocked = rl.allow('k', 550);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  // Boundary cliff allows immediate full burst at 1000ms
  for (let i = 0; i < 5; i++) {
    assert.equal(rl.allow('k', 1000 + i).allowed, true);
  }
});

test('SlidingLogLimiter eliminates fixed-window 2x boundary exploit', () => {
  const rl = new SlidingLogLimiter({ ratePerSec: 5, windowMs: 1000 });
  for (let i = 0; i < 5; i++) {
    assert.equal(rl.allow('k', 900 + i * 10).allowed, true);
  }
  // Right after boundary, all 5 are still inside rolling 1s window
  assert.equal(rl.allow('k', 1005).allowed, false);
  // After oldest expires (>1900ms), 1 slot opens
  assert.equal(rl.allow('k', 1901).allowed, true);
});

test('SlidingCounterLimiter uses O(1) memory and weights previous window', () => {
  const rl = new SlidingCounterLimiter({ ratePerSec: 10, windowMs: 1000 });
  for (let i = 0; i < 10; i++) {
    assert.equal(rl.allow('k', 900 + i).allowed, true);
  }
  const memBefore = rl.totalMemoryBytes();
  // At t=1100ms, prevWeight=0.9 => est count=9 => only 1 more allowed
  assert.equal(rl.allow('k', 1100).allowed, true);
  assert.equal(rl.allow('k', 1101).allowed, false);
  assert.equal(rl.totalMemoryBytes(), memBefore);
});

test('TokenBucketLimiter supports burst, cost-weighted requests, and refill capping', () => {
  const rl = new TokenBucketLimiter({ ratePerSec: 10, burst: 5 });
  assert.equal(rl.allow('k', 0, 3).allowed, true);
  assert.equal(rl.allow('k', 0, 3).allowed, false);
  assert.equal(rl.allow('k', 0, 2).allowed, true);
  assert.equal(rl.allow('k', 100, 1).allowed, true);
  // Idle for 10 seconds must cap at burst=5
  rl.allow('k', 10000, 0);
  const state = rl.inspectKey('k', 10000);
  assert.equal(state.tokens, 5);
});

test('LeakyBucketLimiter queues bursts with non-zero delay and drops overflow', () => {
  const rl = new LeakyBucketLimiter({ ratePerSec: 10, queueCapacity: 3 });
  const r1 = rl.allow('k', 0);
  const r2 = rl.allow('k', 0);
  const r3 = rl.allow('k', 0);
  const r4 = rl.allow('k', 0);

  assert.equal(r1.allowed, true);
  assert.equal(r1.delayed, false);
  assert.equal(r2.allowed, true);
  assert.equal(r2.delayed, true);
  assert.equal(r2.delayMs, 100);
  assert.equal(r3.allowed, true);
  assert.equal(r3.delayMs, 200);
  assert.equal(r4.allowed, false);
});

test('GCRALimiter enforces exact emission interval with single TAT state', () => {
  const rl = new GCRALimiter({ ratePerSec: 5, burst: 2 }); // T=200ms
  assert.equal(rl.allow('k', 0).allowed, true);
  assert.equal(rl.allow('k', 0).allowed, true);
  const blocked = rl.allow('k', 0);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs >= 199 && blocked.retryAfterMs <= 201);
  assert.equal(rl.allow('k', 200).allowed, true);
  assert.equal(rl.keyMemoryBytes('k'), 56);
});

test('All algorithms isolate state across distinct tenant keys', () => {
  for (const id of ALGORITHM_IDS) {
    const rl = createLimiter(id, { ratePerSec: 2, burst: 2, windowMs: 1000 });
    assert.equal(rl.allow('tenant-a', 0).allowed, true);
    assert.equal(rl.allow('tenant-a', 1).allowed, true);
    assert.equal(rl.allow('tenant-a', 2).allowed, false);
    assert.equal(rl.allow('tenant-b', 2).allowed, true);
  }
});

test('Invalid configs and unknown algorithms throw descriptive errors', () => {
  assert.throws(() => createLimiter('bogus', {}), /Unknown algorithm/);
  assert.throws(() => createLimiter('gcra', { ratePerSec: -5 }), RangeError);
  assert.throws(() => createLimiter('fixed-window', { windowMs: 0 }), RangeError);
});

test('Zero rate safely denies all requests', () => {
  for (const id of ALGORITHM_IDS) {
    const rl = createLimiter(id, { ratePerSec: 0, burst: 0, windowMs: 1000 });
    assert.equal(rl.allow('k', 100).allowed, false);
  }
});

test('AIMD and Vegas adaptive concurrency controllers respond to congestion', () => {
  const aimd = new AIMDLimiter({ initialLimit: 10, minLimit: 2, maxLimit: 50, timeoutMs: 100 });
  assert.equal(aimd.tryAcquire(), true);
  aimd.onSample(20, false);
  assert.ok(aimd.limit > 10);
  aimd.tryAcquire();
  aimd.onSample(200, true);
  assert.ok(aimd.limit < 11);

  const vegas = new VegasLimiter({ initialLimit: 10, minLimit: 2, maxLimit: 50 });
  vegas.tryAcquire();
  vegas.onSample(15, false);
  assert.ok(vegas.limit >= 10);

  const sim = simulateAdaptiveConcurrency({ durationSec: 10, serviceCapacity: 20 });
  assert.ok(sim.timeline.length > 20);
});
