/**
 * @fileoverview Deterministic request trace generators modeling real-world
 * API traffic patterns and adversarial abuse scenarios.
 */

export const TRAFFIC_PATTERNS = Object.freeze([
  'steady',
  'flash-crowd',
  'boundary-attack',
  'diurnal',
  'noisy-neighbor',
  'weighted-api',
]);

export const TRAFFIC_META = Object.freeze({
  steady: {
    id: 'steady',
    name: 'Steady Poisson',
    description: 'Smooth baseline Poisson arrivals hovering around the configured quota.',
  },
  'flash-crowd': {
    id: 'flash-crowd',
    name: 'Flash Crowd Spike',
    description: 'Baseline load punctuated by intense sudden surges (e.g. push notification blast).',
  },
  'boundary-attack': {
    id: 'boundary-attack',
    name: 'Boundary Cliff Attack',
    description: 'Adversarial burst clustered right before and after fixed window boundaries (2x exploit).',
  },
  diurnal: {
    id: 'diurnal',
    name: 'Diurnal Wave',
    description: 'Compressed sinusoidal peak/trough traffic cycle with realistic jitter.',
  },
  'noisy-neighbor': {
    id: 'noisy-neighbor',
    name: 'Noisy Neighbor (Multi-Tenant)',
    description: 'One abusive scraper tenant competing with four well-behaved API tenants.',
  },
  'weighted-api': {
    id: 'weighted-api',
    name: 'Cost-Weighted API',
    description: 'Mix of cheap reads (cost 1) and expensive writes/LLM queries (cost 3-5).',
  },
});

function createRng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleExp(rng, meanMs) {
  const u = Math.max(1e-9, rng());
  return -Math.log(u) * meanMs;
}

/**
 * Generates a deterministic chronological array of request events.
 * @param {object} options
 * @param {string} [options.pattern='flash-crowd']
 * @param {number} [options.durationMs=10000]
 * @param {number} [options.ratePerSec=20] - Reference quota rate used to scale traffic intensity
 * @param {number} [options.windowMs=1000]
 * @param {number} [options.seed=42]
 * @returns {Array<{ t: number, key: string, cost: number }>}
 */
export function generateTraffic({
  pattern = 'flash-crowd',
  durationMs = 10000,
  ratePerSec = 20,
  windowMs = 1000,
  seed = 42,
} = {}) {
  const rng = createRng(seed);
  const events = [];
  const baseRps = Math.max(1, ratePerSec);

  switch (pattern) {
    case 'steady': {
      let t = 0;
      const targetRps = baseRps * 1.1;
      while (t < durationMs) {
        t += sampleExp(rng, 1000 / targetRps);
        if (t <= durationMs) {
          events.push({ t, key: 'client-a', cost: 1 });
        }
      }
      break;
    }

    case 'flash-crowd': {
      let t = 0;
      while (t < durationMs) {
        const progress = t / durationMs;
        const inSpike1 = progress >= 0.22 && progress <= 0.36;
        const inSpike2 = progress >= 0.62 && progress <= 0.78;
        const localRps = inSpike1 ? baseRps * 3.2 : inSpike2 ? baseRps * 2.6 : baseRps * 0.7;
        t += sampleExp(rng, 1000 / localRps);
        if (t <= durationMs) {
          events.push({ t, key: 'client-a', cost: 1 });
        }
      }
      break;
    }

    case 'boundary-attack': {
      const limitPerWin = Math.max(2, Math.round(baseRps * (windowMs / 1000)));
      const numWindows = Math.max(1, Math.floor(durationMs / windowMs));
      for (let w = 0; w < numWindows; w++) {
        const boundary = (w + 1) * windowMs;
        if (boundary > durationMs) break;
        // Fire pairs of bursts straddling every odd window boundary
        if (w % 2 === 0) {
          // Pack quota right BEFORE boundary
          for (let i = 0; i < limitPerWin; i++) {
            const offset = windowMs * 0.08 * (i / limitPerWin);
            const t = Math.max(0, boundary - windowMs * 0.09 + offset);
            if (t <= durationMs) events.push({ t, key: 'attacker', cost: 1 });
          }
          // Pack another full quota right AFTER boundary
          for (let i = 0; i < limitPerWin; i++) {
            const offset = windowMs * 0.08 * (i / limitPerWin);
            const t = boundary + 1 + offset;
            if (t <= durationMs) events.push({ t, key: 'attacker', cost: 1 });
          }
        }
      }
      // Small trickle of normal requests between attacks
      let t = 0;
      while (t < durationMs) {
        t += sampleExp(rng, 1000 / Math.max(1, baseRps * 0.2));
        if (t <= durationMs) events.push({ t, key: 'attacker', cost: 1 });
      }
      break;
    }

    case 'diurnal': {
      let t = 0;
      while (t < durationMs) {
        const phase = (t / durationMs) * Math.PI * 4;
        const wave = 0.5 + 0.5 * Math.sin(phase - Math.PI / 2);
        const localRps = baseRps * (0.35 + wave * 1.65);
        t += sampleExp(rng, 1000 / localRps);
        if (t <= durationMs) {
          events.push({ t, key: 'client-a', cost: 1 });
        }
      }
      break;
    }

    case 'noisy-neighbor': {
      const tenants = [
        { key: 'tenant-scraper', rps: baseRps * 1.6 },
        { key: 'tenant-alpha', rps: baseRps * 0.28 },
        { key: 'tenant-beta', rps: baseRps * 0.24 },
        { key: 'tenant-gamma', rps: baseRps * 0.22 },
        { key: 'tenant-delta', rps: baseRps * 0.18 },
      ];
      for (const tenant of tenants) {
        let t = rng() * 40;
        while (t < durationMs) {
          t += sampleExp(rng, 1000 / Math.max(1, tenant.rps));
          if (t <= durationMs) {
            events.push({ t, key: tenant.key, cost: 1 });
          }
        }
      }
      break;
    }

    case 'weighted-api': {
      let t = 0;
      const targetRps = baseRps * 0.85;
      while (t < durationMs) {
        t += sampleExp(rng, 1000 / targetRps);
        if (t <= durationMs) {
          const r = rng();
          const cost = r < 0.65 ? 1 : r < 0.88 ? 3 : 5;
          events.push({ t, key: 'api-consumer', cost });
        }
      }
      break;
    }

    default:
      throw new Error(
        `Unknown traffic pattern "${pattern}". Expected one of: ${TRAFFIC_PATTERNS.join(', ')}`
      );
  }

  events.sort((a, b) => a.t - b.t);
  return events;
}
