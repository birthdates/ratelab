# Architecture Guide

`ratelab` follows a clean, layered, zero-dependency ES module architecture. Every layer is deterministic, side-effect-free (except CLI stdout and the HTTP server), and independently testable.

## Module Layout

- `src/core/algorithms.js` — All 6 rate-limiting algorithms sharing the `BaseRateLimiter` contract (`allow`, `totalMemoryBytes`, `keyMemoryBytes`, `inspectKey`, `reset`).
- `src/core/concurrency.js` — Adaptive concurrency controllers (`AIMDLimiter`, `VegasLimiter`) and the congestion-model simulator.
- `src/core/simulator.js` — Discrete-event simulation engine combining deterministic traces, optional retry scheduling (immediate / exponential backoff), time-series bucketing, and per-tenant tracking.
- `src/traffic/index.js` — Seeded Mulberry32 PRNG traffic generators modeling Poisson, burst, adversarial boundary, diurnal, multi-tenant, and cost-weighted workloads.
- `src/distributed/index.js` — Multi-node edge cluster simulator comparing a centralized atomic oracle against `async-gossip` (with delayed message queue and per-node clock skew) and `local-only` configurations.
- `src/metrics/index.js` — Statistical metrics (percentiles, rolling window overshoot ratio, Jain's fairness index, goodput, retry amplification, and weighted composite ranking).
- `src/exporters/index.js` — Template emitters for NGINX, Envoy YAML, Redis Lua (atomic GCRA and Token Bucket), and TypeScript middleware.
- `src/render/ascii.js` — ANSI-aware terminal chart renderer (Unicode sparklines, stacked timelines, horizontal bar charts, tables).
- `src/server/index.js` — Built-in `node:http` server serving the `web/` SPA and REST JSON endpoints (`/api/meta`, `/api/simulate`, `/api/compare`, `/api/cluster`, `/api/adaptive`, `/api/export`).
- `src/cli/index.js` — Argument-parsing CLI dispatching `sim`, `compare`, `cluster`, `adaptive`, `export`, `demo`, `serve`, and `help`.
- `web/` — Zero-build dark observability dashboard rendered with HTML5 Canvas.

## Determinism Guarantee

No simulation module calls `Date.now()` or `Math.random()`. All timestamps are passed explicitly in monotonic milliseconds, and all stochastic arrivals/retries are driven by a seeded Mulberry32 PRNG. Re-running with the same `--seed` guarantees bit-for-bit identical traces, metrics, and charts across machines and Node.js versions.
