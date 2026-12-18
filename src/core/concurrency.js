/**
 * @fileoverview Adaptive concurrency / load-shedding controllers modeled on
 * TCP AIMD and Netflix Vegas RTT-gradient limiters.
 */

/**
 * Additive Increase, Multiplicative Decrease (AIMD) concurrency limiter.
 */
export class AIMDLimiter {
  constructor(options = {}) {
    this.minLimit = options.minLimit ?? 2;
    this.maxLimit = options.maxLimit ?? 128;
    this.initialLimit = options.initialLimit ?? 16;
    this.timeoutMs = options.timeoutMs ?? 120;
    this.backoffRatio = options.backoffRatio ?? 0.85;
    this.limit = this.initialLimit;
    this.inFlight = 0;
  }

  tryAcquire() {
    if (this.inFlight >= Math.floor(this.limit)) {
      return false;
    }
    this.inFlight++;
    return true;
  }

  onSample(rttMs, dropped = false) {
    if (this.inFlight > 0) this.inFlight--;
    if (dropped || rttMs > this.timeoutMs) {
      this.limit = Math.max(this.minLimit, this.limit * this.backoffRatio);
    } else if (this.inFlight >= this.limit * 0.5 || rttMs < this.timeoutMs * 0.6) {
      this.limit = Math.min(this.maxLimit, this.limit + 1);
    }
    return this.limit;
  }

  snapshot() {
    return {
      algorithm: 'aimd',
      limit: Number(this.limit.toFixed(2)),
      inFlight: this.inFlight,
      minLimit: this.minLimit,
      maxLimit: this.maxLimit,
    };
  }
}

/**
 * Vegas-style RTT-gradient adaptive concurrency limiter.
 * Estimates queueing delay from `rttNoLoad` and adjusts concurrency smoothly
 * before timeouts occur.
 */
export class VegasLimiter {
  constructor(options = {}) {
    this.minLimit = options.minLimit ?? 2;
    this.maxLimit = options.maxLimit ?? 128;
    this.limit = options.initialLimit ?? 16;
    this.rttNoLoad = Infinity;
    this.alphaBase = options.alpha ?? 3;
    this.betaBase = options.beta ?? 6;
    this.inFlight = 0;
  }

  tryAcquire() {
    if (this.inFlight >= Math.floor(this.limit)) {
      return false;
    }
    this.inFlight++;
    return true;
  }

  onSample(rttMs, dropped = false) {
    if (this.inFlight > 0) this.inFlight--;
    if (dropped) {
      this.limit = Math.max(this.minLimit, this.limit * 0.8);
      return this.limit;
    }

    if (rttMs < this.rttNoLoad) {
      this.rttNoLoad = rttMs;
    }

    const queueSize = this.limit * (1 - this.rttNoLoad / Math.max(rttMs, 0.001));
    const logFactor = Math.max(1, Math.log10(Math.max(10, this.limit)));
    const alpha = this.alphaBase * logFactor;
    const beta = this.betaBase * logFactor;

    if (queueSize < alpha) {
      this.limit = Math.min(this.maxLimit, this.limit + 1);
    } else if (queueSize > beta) {
      this.limit = Math.max(this.minLimit, this.limit - 1);
    }

    // Slowly decay rttNoLoad upward to track real baseline shifts
    this.rttNoLoad = this.rttNoLoad * 0.999 + rttMs * 0.001;
    return this.limit;
  }

  snapshot() {
    return {
      algorithm: 'vegas',
      limit: Number(this.limit.toFixed(2)),
      rttNoLoad: Number((Number.isFinite(this.rttNoLoad) ? this.rttNoLoad : 0).toFixed(2)),
      inFlight: this.inFlight,
      minLimit: this.minLimit,
      maxLimit: this.maxLimit,
    };
  }
}

/**
 * Simulate adaptive concurrency under a step-change overload event.
 */
export function simulateAdaptiveConcurrency(options = {}) {
  const durationSec = options.durationSec ?? 20;
  const serviceCapacity = options.serviceCapacity ?? 25;
  const baseRttMs = options.baseRttMs ?? 15;
  const stepMs = 200;

  const aimd = new AIMDLimiter({ initialLimit: 12, minLimit: 2, maxLimit: 80, timeoutMs: 110 });
  const vegas = new VegasLimiter({ initialLimit: 12, minLimit: 2, maxLimit: 80 });

  const timeline = [];
  for (let t = 0; t <= durationSec * 1000; t += stepMs) {
    const sec = t / 1000;
    // Traffic surges between 5s and 13s
    const incoming = sec >= 5 && sec <= 13 ? 65 : 18;

    const runStep = (ctrl) => {
      let admitted = 0;
      let shed = 0;
      for (let i = 0; i < Math.round(incoming * (stepMs / 1000) * 2); i++) {
        if (ctrl.tryAcquire()) admitted++;
        else shed++;
      }
      // Little's Law congestion model for observed RTT
      const loadRatio = Math.max(0, ctrl.limit - serviceCapacity) / serviceCapacity;
      const rtt = baseRttMs * (1 + loadRatio * loadRatio * 8);
      const dropped = rtt > 180;
      for (let i = 0; i < admitted; i++) {
        ctrl.onSample(rtt, dropped);
      }
      return { limit: Number(ctrl.limit.toFixed(2)), rttMs: Number(rtt.toFixed(1)), admitted, shed };
    };

    timeline.push({
      t,
      sec: Number(sec.toFixed(1)),
      incoming,
      serviceCapacity,
      aimd: runStep(aimd),
      vegas: runStep(vegas),
    });
  }

  return {
    options: { durationSec, serviceCapacity, baseRttMs },
    timeline,
  };
}
