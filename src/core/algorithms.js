/**
 * @fileoverview Production-grade implementations of 6 classic and modern
 * rate-limiting algorithms, each supporting multi-tenant keys, cost-weighted
 * requests, internal state inspection, and per-key memory footprint accounting.
 *
 * All algorithms operate on monotonic millisecond timestamps and are completely
 * deterministic (no calls to Date.now() or Math.random()).
 */

export const ALGORITHM_IDS = Object.freeze([
  'fixed-window',
  'sliding-log',
  'sliding-counter',
  'token-bucket',
  'leaky-bucket',
  'gcra',
]);

/**
 * Rich metadata describing each algorithm's properties and trade-offs.
 */
export const ALGORITHM_META = Object.freeze({
  'fixed-window': {
    id: 'fixed-window',
    name: 'Fixed Window Counter',
    shortName: 'Fixed Win',
    color: '#f97316',
    memoryComplexity: 'O(1)',
    timeComplexity: 'O(1)',
    burstProtection: 'Poor (up to 2x at boundary)',
    smoothing: 'None',
    summary:
      'Divides time into fixed buckets and resets counters abruptly at each boundary. Simple and tiny in memory, but vulnerable to double-burst spikes straddling a boundary.',
    bestFor: 'Coarse quotas, non-critical internal endpoints, minimal Redis state.',
  },
  'sliding-log': {
    id: 'sliding-log',
    name: 'Sliding Window Log',
    shortName: 'Slide Log',
    color: '#3b82f6',
    memoryComplexity: 'O(N)',
    timeComplexity: 'O(N) amortized',
    burstProtection: 'Exact',
    smoothing: 'None',
    summary:
      'Stores the exact timestamp of every admitted request in the active window. Perfectly eliminates boundary bursts at the cost of linear memory per active key.',
    bestFor: 'Low-RPS strict compliance endpoints (auth, billing mutations, OTP).',
  },
  'sliding-counter': {
    id: 'sliding-counter',
    name: 'Sliding Window Counter',
    shortName: 'Slide Ctr',
    color: '#8b5cf6',
    memoryComplexity: 'O(1)',
    timeComplexity: 'O(1)',
    burstProtection: 'Good (approximate)',
    smoothing: 'Low',
    summary:
      'Weights the previous fixed window counter by its remaining overlap with the current rolling window. Near-exact behavior in constant O(1) memory per key.',
    bestFor: 'High-scale edge gateways (Cloudflare-style) balancing precision and RAM.',
  },
  'token-bucket': {
    id: 'token-bucket',
    name: 'Token Bucket',
    shortName: 'Token Bkt',
    color: '#10b981',
    memoryComplexity: 'O(1)',
    timeComplexity: 'O(1)',
    burstProtection: 'Bounded (burst capacity)',
    smoothing: 'Low',
    summary:
      'Continuously refills tokens at rate r up to burst capacity b. Naturally accommodates healthy bursts while enforcing the long-term average rate.',
    bestFor: 'General-purpose REST/GraphQL APIs, AWS API Gateway, Stripe-like bursty traffic.',
  },
  'leaky-bucket': {
    id: 'leaky-bucket',
    name: 'Leaky Bucket (Metered Queue)',
    shortName: 'Leaky Bkt',
    color: '#06b6d4',
    memoryComplexity: 'O(1) meter / O(Q) queue',
    timeComplexity: 'O(1)',
    burstProtection: 'Excellent (paced output)',
    smoothing: 'High (constant drain)',
    summary:
      'Buffers arriving bursts in a bounded FIFO queue and drains them at a steady rate. Smooths downstream load at the expense of added queuing latency.',
    bestFor: 'Protecting fragile databases, webhook dispatchers, traffic shaping.',
  },
  gcra: {
    id: 'gcra',
    name: 'GCRA (Virtual Scheduling)',
    shortName: 'GCRA',
    color: '#eab308',
    memoryComplexity: 'O(1)',
    timeComplexity: 'O(1)',
    burstProtection: 'Exact (emission + τ)',
    smoothing: 'Configurable',
    summary:
      'Generic Cell Rate Algorithm tracks a single Theoretical Arrival Time (TAT) per key. Mathematically equivalent to a leaky bucket as a meter with a single 64-bit integer.',
    bestFor: 'Modern distributed API gateways (Envoy, Kong, Redis Cell, Stripe).',
  },
});

/**
 * Normalizes rate limiter configuration with sensible defaults.
 * @param {object} config
 */
export function normalizeLimiterConfig(config = {}) {
  const ratePerSec = Number(config.ratePerSec ?? 20);
  const windowMs = Number(config.windowMs ?? 1000);
  const burst = Number(
    config.burst ?? Math.max(1, Math.round(ratePerSec * (windowMs / 1000)))
  );
  const queueCapacity = Number(config.queueCapacity ?? burst);

  if (!Number.isFinite(ratePerSec) || ratePerSec < 0) {
    throw new RangeError(`ratePerSec must be a non-negative finite number, got ${ratePerSec}`);
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError(`windowMs must be a positive finite number, got ${windowMs}`);
  }
  if (!Number.isFinite(burst) || burst < 0) {
    throw new RangeError(`burst must be a non-negative finite number, got ${burst}`);
  }
  if (!Number.isFinite(queueCapacity) || queueCapacity < 0) {
    throw new RangeError(`queueCapacity must be a non-negative finite number, got ${queueCapacity}`);
  }

  return {
    ratePerSec,
    windowMs,
    burst,
    queueCapacity,
    /** Derived max requests per window for window-based limiters */
    limitPerWindow: Math.max(0, config.limitPerWindow ?? ratePerSec * (windowMs / 1000)),
  };
}

/**
 * Base contract for rate limiters.
 */
class BaseRateLimiter {
  constructor(id, config) {
    this.id = id;
    this.meta = ALGORITHM_META[id];
    this.config = normalizeLimiterConfig(config);
    this.states = new Map();
  }

  /**
   * Decide whether a request at `timestampMs` for `key` with `cost` is allowed.
   * @param {string} key
   * @param {number} timestampMs
   * @param {number} [cost=1]
   * @returns {{ allowed: boolean, delayed: boolean, delayMs: number, retryAfterMs: number, remaining: number, stateBytes: number, internal: object }}
   */
  allow(key, timestampMs, cost = 1) {
    throw new Error('Not implemented');
  }

  /**
   * Returns total estimated memory bytes used across all tracked keys.
   */
  totalMemoryBytes() {
    let bytes = 0;
    for (const key of this.states.keys()) {
      bytes += this.keyMemoryBytes(key);
    }
    return bytes;
  }

  /**
   * Estimated memory bytes for one key entry (payload + map overhead approximation).
   */
  keyMemoryBytes(_key) {
    return 64;
  }

  /**
   * Returns snapshot of internal state for visualization.
   */
  inspectKey(key, timestampMs) {
    return { key, algorithm: this.id, timestampMs };
  }

  reset() {
    this.states.clear();
  }
}

/**
 * 1. Fixed Window Counter
 * Classic counter reset on floor(t / windowMs) * windowMs.
 */
export class FixedWindowLimiter extends BaseRateLimiter {
  constructor(config) {
    super('fixed-window', config);
  }

  allow(key, timestampMs, cost = 1) {
    const { windowMs, limitPerWindow } = this.config;
    const windowStart = Math.floor(timestampMs / windowMs) * windowMs;
    let state = this.states.get(key);

    if (!state || state.windowStart !== windowStart) {
      state = { windowStart, count: 0 };
      this.states.set(key, state);
    }

    const effectiveLimit = Math.max(0, limitPerWindow);
    if (state.count + cost <= effectiveLimit + 1e-9) {
      state.count += cost;
      return {
        allowed: true,
        delayed: false,
        delayMs: 0,
        retryAfterMs: 0,
        remaining: Math.max(0, effectiveLimit - state.count),
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          windowStart: state.windowStart,
          windowEnd: state.windowStart + windowMs,
          count: state.count,
          limit: effectiveLimit,
          fillRatio: effectiveLimit > 0 ? Math.min(1, state.count / effectiveLimit) : 1,
        },
      };
    }

    const retryAfterMs = Math.max(0, state.windowStart + windowMs - timestampMs);
    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining: Math.max(0, effectiveLimit - state.count),
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        windowStart: state.windowStart,
        windowEnd: state.windowStart + windowMs,
        count: state.count,
        limit: effectiveLimit,
        fillRatio: 1,
      },
    };
  }

  keyMemoryBytes() {
    // windowStart (8B) + count (8B) + key/object header overhead (48B)
    return 64;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { windowMs, limitPerWindow } = this.config;
    if (!state) return { key, algorithm: this.id, count: 0, limit: limitPerWindow, fillRatio: 0, timestampMs };
    const active = Math.floor(timestampMs / windowMs) * windowMs === state.windowStart;
    const count = active ? state.count : 0;
    return {
      key,
      algorithm: this.id,
      count,
      limit: limitPerWindow,
      fillRatio: limitPerWindow > 0 ? Math.min(1, count / limitPerWindow) : 1,
      windowProgress: (timestampMs % windowMs) / windowMs,
    };
  }
}

/**
 * 2. Sliding Window Log
 * Keeps exact request timestamps inside (t - windowMs, t].
 */
export class SlidingLogLimiter extends BaseRateLimiter {
  constructor(config) {
    super('sliding-log', config);
  }

  _prune(entries, cutoff) {
    let i = 0;
    while (i < entries.length && entries[i].t <= cutoff) {
      i++;
    }
    if (i > 0) entries.splice(0, i);
  }

  allow(key, timestampMs, cost = 1) {
    const { windowMs, limitPerWindow } = this.config;
    let state = this.states.get(key);
    if (!state) {
      state = { entries: [], weight: 0 };
      this.states.set(key, state);
    }

    const cutoff = timestampMs - windowMs;
    while (state.entries.length > 0 && state.entries[0].t <= cutoff) {
      state.weight -= state.entries.shift().cost;
    }
    if (state.weight < 0) state.weight = 0;

    const effectiveLimit = Math.max(0, limitPerWindow);
    if (state.weight + cost <= effectiveLimit + 1e-9) {
      state.entries.push({ t: timestampMs, cost });
      state.weight += cost;
      return {
        allowed: true,
        delayed: false,
        delayMs: 0,
        retryAfterMs: 0,
        remaining: Math.max(0, effectiveLimit - state.weight),
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          logSize: state.entries.length,
          weight: state.weight,
          limit: effectiveLimit,
          fillRatio: effectiveLimit > 0 ? Math.min(1, state.weight / effectiveLimit) : 1,
        },
      };
    }

    const oldest = state.entries[0];
    const retryAfterMs = oldest ? Math.max(0, oldest.t + windowMs - timestampMs) : windowMs;
    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining: Math.max(0, effectiveLimit - state.weight),
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        logSize: state.entries.length,
        weight: state.weight,
        limit: effectiveLimit,
        fillRatio: 1,
      },
    };
  }

  keyMemoryBytes(key) {
    const state = this.states.get(key);
    const entries = state ? state.entries.length : 0;
    // Base overhead (64B) + each { t, cost } record (~16B timestamp/weight + ref overhead = 24B)
    return 64 + entries * 24;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { windowMs, limitPerWindow } = this.config;
    if (!state) return { key, algorithm: this.id, logSize: 0, weight: 0, limit: limitPerWindow, fillRatio: 0 };
    const cutoff = timestampMs - windowMs;
    const weight = state.entries.reduce((sum, e) => (e.t > cutoff ? sum + e.cost : sum), 0);
    return {
      key,
      algorithm: this.id,
      logSize: state.entries.filter((e) => e.t > cutoff).length,
      weight,
      limit: limitPerWindow,
      fillRatio: limitPerWindow > 0 ? Math.min(1, weight / limitPerWindow) : 1,
    };
  }
}

/**
 * 3. Sliding Window Counter
 * Approximates rolling count using weighted overlap of previous & current window.
 */
export class SlidingCounterLimiter extends BaseRateLimiter {
  constructor(config) {
    super('sliding-counter', config);
  }

  allow(key, timestampMs, cost = 1) {
    const { windowMs, limitPerWindow } = this.config;
    const currentWindowStart = Math.floor(timestampMs / windowMs) * windowMs;
    let state = this.states.get(key);

    if (!state) {
      state = { windowStart: currentWindowStart, prevCount: 0, currCount: 0 };
      this.states.set(key, state);
    } else if (currentWindowStart > state.windowStart) {
      const windowsElapsed = Math.floor((currentWindowStart - state.windowStart) / windowMs);
      state.prevCount = windowsElapsed === 1 ? state.currCount : 0;
      state.currCount = 0;
      state.windowStart = currentWindowStart;
    }

    const elapsedInWindow = Math.max(0, Math.min(windowMs, timestampMs - state.windowStart));
    const prevWeight = 1 - elapsedInWindow / windowMs;
    const estimatedCount = state.prevCount * prevWeight + state.currCount;
    const effectiveLimit = Math.max(0, limitPerWindow);

    if (estimatedCount + cost <= effectiveLimit + 1e-9) {
      state.currCount += cost;
      const updated = state.prevCount * prevWeight + state.currCount;
      return {
        allowed: true,
        delayed: false,
        delayMs: 0,
        retryAfterMs: 0,
        remaining: Math.max(0, effectiveLimit - updated),
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          prevCount: state.prevCount,
          currCount: state.currCount,
          prevWeight,
          estimatedCount: updated,
          limit: effectiveLimit,
          fillRatio: effectiveLimit > 0 ? Math.min(1, updated / effectiveLimit) : 1,
        },
      };
    }

    // Approximate time until weighted count decays enough
    const deficit = estimatedCount + cost - effectiveLimit;
    const retryAfterMs =
      state.prevCount > 0
        ? Math.min(windowMs, Math.max(1, (deficit / state.prevCount) * windowMs))
        : Math.max(0, state.windowStart + windowMs - timestampMs);

    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining: Math.max(0, effectiveLimit - estimatedCount),
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        prevCount: state.prevCount,
        currCount: state.currCount,
        prevWeight,
        estimatedCount,
        limit: effectiveLimit,
        fillRatio: 1,
      },
    };
  }

  keyMemoryBytes() {
    // windowStart (8B) + prevCount (8B) + currCount (8B) + overhead (56B)
    return 80;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { windowMs, limitPerWindow } = this.config;
    if (!state) return { key, algorithm: this.id, estimatedCount: 0, limit: limitPerWindow, fillRatio: 0 };
    const elapsedInWindow = Math.max(0, Math.min(windowMs, timestampMs - state.windowStart));
    const prevWeight = Math.max(0, 1 - elapsedInWindow / windowMs);
    const estimatedCount = state.prevCount * prevWeight + state.currCount;
    return {
      key,
      algorithm: this.id,
      estimatedCount,
      prevCount: state.prevCount,
      currCount: state.currCount,
      prevWeight,
      limit: limitPerWindow,
      fillRatio: limitPerWindow > 0 ? Math.min(1, estimatedCount / limitPerWindow) : 1,
    };
  }
}

/**
 * 4. Token Bucket
 * Refills continuously at `ratePerSec` up to `burst` capacity.
 */
export class TokenBucketLimiter extends BaseRateLimiter {
  constructor(config) {
    super('token-bucket', config);
  }

  allow(key, timestampMs, cost = 1) {
    const { ratePerSec, burst } = this.config;
    const capacity = Math.max(0, burst);
    const refillPerMs = ratePerSec / 1000;
    let state = this.states.get(key);

    if (!state) {
      state = { tokens: capacity, lastRefillMs: timestampMs };
      this.states.set(key, state);
    } else if (timestampMs > state.lastRefillMs) {
      const elapsedMs = timestampMs - state.lastRefillMs;
      state.tokens = Math.min(capacity, state.tokens + elapsedMs * refillPerMs);
      state.lastRefillMs = timestampMs;
    }

    if (state.tokens + 1e-9 >= cost) {
      state.tokens = Math.max(0, state.tokens - cost);
      return {
        allowed: true,
        delayed: false,
        delayMs: 0,
        retryAfterMs: 0,
        remaining: state.tokens,
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          tokens: state.tokens,
          capacity,
          fillRatio: capacity > 0 ? state.tokens / capacity : 0,
        },
      };
    }

    const needed = cost - state.tokens;
    const retryAfterMs = refillPerMs > 0 ? needed / refillPerMs : Infinity;
    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining: state.tokens,
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        tokens: state.tokens,
        capacity,
        fillRatio: capacity > 0 ? state.tokens / capacity : 0,
      },
    };
  }

  keyMemoryBytes() {
    // tokens (8B) + lastRefillMs (8B) + overhead (48B)
    return 64;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { ratePerSec, burst } = this.config;
    const capacity = Math.max(0, burst);
    if (!state) return { key, algorithm: this.id, tokens: capacity, capacity, fillRatio: 1 };
    const elapsed = Math.max(0, timestampMs - state.lastRefillMs);
    const tokens = Math.min(capacity, state.tokens + elapsed * (ratePerSec / 1000));
    return {
      key,
      algorithm: this.id,
      tokens,
      capacity,
      fillRatio: capacity > 0 ? tokens / capacity : 0,
    };
  }
}

/**
 * 5. Leaky Bucket (Metered Queue / Traffic Shaper)
 * Accepts bursts into a bounded queue and drains smoothly at `ratePerSec`.
 * Requests entering a non-empty queue are marked `allowed: true, delayed: true`
 * with their exact queuing latency `delayMs`.
 */
export class LeakyBucketLimiter extends BaseRateLimiter {
  constructor(config) {
    super('leaky-bucket', config);
  }

  allow(key, timestampMs, cost = 1) {
    const { ratePerSec, queueCapacity } = this.config;
    const drainPerMs = ratePerSec / 1000;
    const capacity = Math.max(0, queueCapacity);
    let state = this.states.get(key);

    if (!state) {
      state = { level: 0, lastLeakMs: timestampMs };
      this.states.set(key, state);
    } else if (timestampMs > state.lastLeakMs) {
      const elapsedMs = timestampMs - state.lastLeakMs;
      state.level = Math.max(0, state.level - elapsedMs * drainPerMs);
      state.lastLeakMs = timestampMs;
    }

    if (drainPerMs <= 0) {
      return {
        allowed: false,
        delayed: false,
        delayMs: 0,
        retryAfterMs: Infinity,
        remaining: 0,
        stateBytes: this.keyMemoryBytes(key),
        internal: { level: state.level, capacity, fillRatio: 1 },
      };
    }

    if (state.level + cost <= capacity + 1e-9) {
      const delayMs = state.level > 1e-6 ? state.level / drainPerMs : 0;
      state.level += cost;
      return {
        allowed: true,
        delayed: delayMs > 0.5,
        delayMs,
        retryAfterMs: 0,
        remaining: Math.max(0, capacity - state.level),
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          level: state.level,
          capacity,
          delayMs,
          fillRatio: capacity > 0 ? Math.min(1, state.level / capacity) : 1,
        },
      };
    }

    const overflow = state.level + cost - capacity;
    const retryAfterMs = overflow / drainPerMs;
    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining: Math.max(0, capacity - state.level),
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        level: state.level,
        capacity,
        fillRatio: 1,
      },
    };
  }

  keyMemoryBytes() {
    // level (8B) + lastLeakMs (8B) + overhead (48B)
    return 64;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { ratePerSec, queueCapacity } = this.config;
    if (!state) return { key, algorithm: this.id, level: 0, capacity: queueCapacity, fillRatio: 0 };
    const elapsed = Math.max(0, timestampMs - state.lastLeakMs);
    const level = Math.max(0, state.level - elapsed * (ratePerSec / 1000));
    return {
      key,
      algorithm: this.id,
      level,
      capacity: queueCapacity,
      fillRatio: queueCapacity > 0 ? Math.min(1, level / queueCapacity) : 1,
    };
  }
}

/**
 * 6. Generic Cell Rate Algorithm (GCRA)
 * Uses a single Theoretical Arrival Time (TAT) scalar per key.
 * emissionInterval (T) = 1000 / ratePerSec
 * delayVariationTolerance (tau) = T * max(0, burst - 1)
 */
export class GCRALimiter extends BaseRateLimiter {
  constructor(config) {
    super('gcra', config);
  }

  allow(key, timestampMs, cost = 1) {
    const { ratePerSec, burst } = this.config;
    if (ratePerSec <= 0) {
      return {
        allowed: false,
        delayed: false,
        delayMs: 0,
        retryAfterMs: Infinity,
        remaining: 0,
        stateBytes: this.keyMemoryBytes(key),
        internal: { tat: timestampMs, emissionInterval: Infinity, burstOffset: 0, fillRatio: 1 },
      };
    }

    const emissionInterval = 1000 / ratePerSec; // T (ms per unit)
    const effectiveBurst = Math.max(1, burst);
    const burstOffset = emissionInterval * effectiveBurst; // T + tau
    const increment = emissionInterval * cost;

    let state = this.states.get(key);
    if (!state) {
      state = { tat: timestampMs };
      this.states.set(key, state);
    }

    const tat = Math.max(state.tat, timestampMs);
    const newTat = tat + increment;
    const allowAt = newTat - burstOffset;

    if (timestampMs >= allowAt - 1e-9) {
      state.tat = newTat;
      const usedMs = Math.max(0, state.tat - timestampMs);
      const remaining = Math.max(0, (burstOffset - usedMs) / emissionInterval);
      return {
        allowed: true,
        delayed: false,
        delayMs: 0,
        retryAfterMs: 0,
        remaining,
        stateBytes: this.keyMemoryBytes(key),
        internal: {
          tat: state.tat,
          emissionInterval,
          burstOffset,
          backlogMs: usedMs,
          fillRatio: burstOffset > 0 ? Math.min(1, usedMs / burstOffset) : 1,
        },
      };
    }

    const retryAfterMs = Math.max(0, allowAt - timestampMs);
    const usedMs = Math.max(0, tat - timestampMs);
    const remaining = Math.max(0, (burstOffset - usedMs) / emissionInterval);
    return {
      allowed: false,
      delayed: false,
      delayMs: 0,
      retryAfterMs,
      remaining,
      stateBytes: this.keyMemoryBytes(key),
      internal: {
        tat,
        emissionInterval,
        burstOffset,
        backlogMs: usedMs,
        fillRatio: burstOffset > 0 ? Math.min(1, usedMs / burstOffset) : 1,
      },
    };
  }

  keyMemoryBytes() {
    // Single 64-bit TAT float (8B) + map overhead (48B) -> smallest footprint
    return 56;
  }

  inspectKey(key, timestampMs) {
    const state = this.states.get(key);
    const { ratePerSec, burst } = this.config;
    if (!state || ratePerSec <= 0) {
      return { key, algorithm: this.id, tat: timestampMs, backlogMs: 0, fillRatio: 0 };
    }
    const emissionInterval = 1000 / ratePerSec;
    const burstOffset = emissionInterval * Math.max(1, burst);
    const backlogMs = Math.max(0, state.tat - timestampMs);
    return {
      key,
      algorithm: this.id,
      tat: state.tat,
      backlogMs,
      burstOffset,
      fillRatio: burstOffset > 0 ? Math.min(1, backlogMs / burstOffset) : 1,
    };
  }
}

/**
 * Factory function creating a limiter instance by algorithm id.
 * @param {string} algorithmId
 * @param {object} config
 */
export function createLimiter(algorithmId, config = {}) {
  switch (algorithmId) {
    case 'fixed-window':
      return new FixedWindowLimiter(config);
    case 'sliding-log':
      return new SlidingLogLimiter(config);
    case 'sliding-counter':
      return new SlidingCounterLimiter(config);
    case 'token-bucket':
      return new TokenBucketLimiter(config);
    case 'leaky-bucket':
      return new LeakyBucketLimiter(config);
    case 'gcra':
      return new GCRALimiter(config);
    default:
      throw new Error(
        `Unknown algorithm "${algorithmId}". Expected one of: ${ALGORITHM_IDS.join(', ')}`
      );
  }
}
