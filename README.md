# ratelab

**Interactive Rate Limiter, Traffic Shaper & Distributed Load-Shedding Workbench**

[![CI](https://github.com/birthdates/ratelab/actions/workflows/ci.yml/badge.svg)](https://github.com/birthdates/ratelab/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](./LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20deps-0-10b981.svg)](#architecture)

`ratelab` is a zero-dependency engineering workbench for simulating, comparing, debugging, and exporting production rate-limiting policies. It models **6 rate-limiting algorithms**, **2 adaptive concurrency controllers (AIMD & Vegas)**, **multi-node distributed consistency drift**, **retry storms**, and **multi-tenant fairness** — all driven by a single deterministic discrete-event engine powering both an interactive **terminal CLI** and a local **Web Studio**.

---

## Why `ratelab`?

Subtle rate-limiting bugs cause real production outages:
- **Boundary cliff exploits**: Fixed Window counters allow up to **2×** the configured quota straddling a bucket boundary.
- **Hidden RAM blowups**: Sliding Window Logs store O(N) timestamps per active key, exhausting Redis/gateway memory during attacks.
- **Distributed over-admission**: Multi-node edge gateways syncing asynchronously admit far above the global quota under replication lag and clock skew.
- **Retry storms**: Naive client retries amplify rejected traffic and pin overloaded APIs at saturation.

`ratelab` lets you reproduce every one of these failure modes deterministically, inspect the exact numbers, and export production-ready configs for **NGINX**, **Envoy**, **Redis Lua**, or **TypeScript**.

---

## Visual Previews

> All charts below are generated directly from real `ratelab` simulations via `npm run previews`.

### Adversarial Boundary Cliff Attack (All 6 Algorithms)
![Boundary Cliff Attack Comparison](docs/images/boundary-attack.svg)

### Flash Crowd Spike — Allowed Throughput
![Flash Crowd Benchmark Comparison](docs/images/benchmark-comparison.svg)

### Distributed Over-Admission Drift & Adaptive Concurrency (AIMD vs Vegas)
![Distributed Drift and Adaptive Concurrency](docs/images/cluster-drift.svg)

---

## Real Terminal Output

### Side-by-Side Algorithm Benchmark (`boundary-attack`)

```text
$ node src/cli/index.js compare --traffic boundary-attack --rate 20 --burst 20 --duration 8000 --no-color
ratelab — Algorithm Benchmark Comparison
requests=186  rate=20/s  burst=20  window=1000ms  duration=8000ms  retries=none

#   Algorithm                      Score  Allow%  WinRatio   P95ms   Fair   PeakRAM  Timeline
───────────────────────────────────────────────────────────────────────────────────────────────────────
1   Sliding Window Counter          96.7   50.0%     1.05x     0.0  1.000      80 B   ▁ ▇  ▁ ▁  ▇▁      █▁
2   GCRA (Virtual Scheduling)       89.7   60.2%     1.35x     0.0  1.000      56 B   ▁ █▁ ▁ ▁  █▁      █▁
3   Token Bucket                    89.3   60.2%     1.35x     0.0  1.000      64 B   ▁ █▁ ▁ ▁  █▁      █▁
4   Leaky Bucket (Metered Queue)    81.0   60.2%     1.35x   947.0  1.000      64 B   ▁ █▁ ▁ ▁  █▁      █▁
5   Sliding Window Log              77.3   47.8%     1.00x     0.0  1.000     544 B   ▁ ▇  ▁ ▁  ▇▁      █
6   Fixed Window Counter            63.3   86.0%     2.00x     0.0  1.000      64 B   ▁ ▆█   ▁  ▆█      ██

Engineering Recommendations:
  [WARN] Fixed-window boundary burst detected — Fixed Window allowed 2.00x the configured per-window quota across a boundary cliff. Switch to GCRA or Sliding Window Counter for O(1) protection.
  [INFO] Memory efficiency win with GCRA — GCRA peaked at 56 B vs 544 B for Sliding Log (9.7x smaller) with O(1) state per key.
  [INFO] Traffic shaping latency trade-off — Leaky Bucket absorbed bursts via queuing with P95 delay of 947.0 ms and max queue burst ratio of 4.40x.
```

### Distributed Multi-Node Consistency Report

```text
$ node src/cli/index.js cluster --traffic flash-crowd --rate 30 --burst 30 --nodes 4 --lag 120 --skew 20 --no-color
ratelab — Distributed Cluster Consistency Report
algorithm=gcra  sync=async-gossip  nodes=4  lag=120ms  skew=±20ms
──────────────────────────────────────────────────────────────────────
Ideal Atomic Allowed :    277  ███████████████████░░░░░░░░░
Actual Cluster Allow :    414  ████████████████████████████
Over-Admission Drift : +137 reqs (+49.46%)  (1.495x quota)

Per-Node Breakdown:
  edge-1   skew=  -20ms  allow= 104/104   ████████████████████
  edge-2   skew= -6.7ms  allow= 104/104   ████████████████████
  edge-3   skew= +6.7ms  allow= 103/103   ████████████████████
  edge-4   skew=  +20ms  allow= 103/103   ████████████████████
```

---

## Features

| Capability | Details |
| :--- | :--- |
| **6 Rate-Limiting Algorithms** | Fixed Window Counter, Sliding Window Log, Sliding Window Counter, Token Bucket, Leaky Bucket (metered queue), and **GCRA** (virtual scheduling `TAT`). |
| **Adaptive Concurrency** | **AIMD** and **Vegas RTT-gradient** load-shedding controllers tested under step-change overload surges. |
| **6 Seeded Traffic Generators** | `steady`, `flash-crowd`, `boundary-attack`, `diurnal`, `noisy-neighbor` (multi-tenant), and `weighted-api` (cost 1–5). |
| **Retry Storm Modeling** | Compare fail-fast (`none`), naive `immediate` retries, and jittered `exponential` backoff with amplification factors. |
| **Distributed Cluster Simulator** | Compare `atomic`, `async-gossip`, and `local-only` across 1–32 edge nodes with configurable replication lag & clock skew. |
| **Quantitative Metrics** | Allow/reject rates, goodput, boundary exploit ratio, P50/P95/P99 queuing delay, peak RAM per key, **Jain's Fairness Index**, and composite ranking. |
| **Production Exporters** | Generate ready-to-deploy **NGINX `limit_req`**, **Envoy Local Rate Limit YAML**, **Redis Lua** (GCRA & Token Bucket), and **TypeScript middleware**. |
| **Interactive Web Studio** | Local zero-dependency dashboard (`npm start`) with live HTML5 Canvas charts, preset scenarios, deep decision inspector, cluster drift view, and config exporter. |

---

## Architecture

```mermaid
flowchart LR
    T["Traffic Generators (src/traffic)"] --> S["Simulation Engine (src/core/simulator.js)"]
    A["6 Algorithms + AIMD/Vegas (src/core)"] --> S
    S --> M["Metrics & Ranking (src/metrics)"]
    S --> D["Cluster Drift Sim (src/distributed)"]
    M --> R["ASCII & Unicode Renderer (src/render)"]
    M --> H["HTTP API Server (src/server)"]
    D --> H
    E["Config Exporters (src/exporters)"] --> CLI["CLI (src/cli)"]
    E --> H
    R --> CLI
    H --> W["Interactive Web Studio (web/)"]
```

- See [docs/architecture.md](docs/architecture.md) for module boundaries, determinism guarantees, and extension points.
- See [docs/algorithms.md](docs/algorithms.md) for mathematical formulations and complexity trade-offs.

---

## Quick Start

Requires **Node.js >= 20** (zero `npm install` needed — zero runtime or dev dependencies).

```bash
git clone https://github.com/birthdates/ratelab.git
cd ratelab

# Launch the interactive Web Studio at http://127.0.0.1:4173
npm start

# Run the curated 3-scenario CLI showcase
npm run demo

# Compare all 6 algorithms on a boundary cliff attack
node src/cli/index.js compare --traffic boundary-attack --rate 20 --burst 20

# Simulate distributed edge drift
node src/cli/index.js cluster --nodes 4 --sync async-gossip --lag 120 --skew 20

# Export an atomic Redis Lua GCRA script
node src/cli/index.js export --format redis-lua --algorithm gcra --rate 50 --burst 75

# Run syntax checks & test suite
npm run check
npm test
```

---

## License

`ratelab` is free software licensed under the **GNU General Public License v3.0 (GPL-3.0)**. See the full text in [LICENSE](./LICENSE).
