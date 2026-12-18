#!/usr/bin/env node
/**
 * @fileoverview Command-line interface for ratelab.
 */

import {
  ALGORITHM_IDS,
  runSimulation,
  compareAlgorithms,
  simulateAdaptiveConcurrency,
} from '../core/index.js';
import { TRAFFIC_PATTERNS, generateTraffic } from '../traffic/index.js';
import { SYNC_MODES, simulateCluster } from '../distributed/index.js';
import { EXPORT_FORMATS, exportConfig } from '../exporters/index.js';
import {
  renderSimulationReport,
  renderComparisonReport,
  renderClusterReport,
} from '../render/ascii.js';
import { startServer } from '../server/index.js';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        args[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function getHelp() {
  return `ratelab — Interactive Rate Limiter, Traffic Shaper & Load-Shedding Workbench

Usage:
  ratelab <command> [options]

Commands:
  sim       Run a single rate-limiting simulation with Unicode timeline chart
  compare   Benchmark all 6 algorithms side-by-side on the same seeded trace
  cluster   Simulate distributed multi-node drift under replication lag & skew
  adaptive  Compare AIMD vs Vegas adaptive concurrency controllers
  export    Generate production NGINX / Envoy / Redis Lua / TypeScript configs
  demo      Run a curated 3-scenario engineering showcase
  serve     Launch the interactive local Web Studio (default http://127.0.0.1:4173)
  help      Show this help message

Options:
  --algorithm <id>    ${ALGORITHM_IDS.join(' | ')} (default: gcra)
  --traffic <id>      ${TRAFFIC_PATTERNS.join(' | ')} (default: flash-crowd)
  --rate <rps>        Allowed requests per second (default: 20)
  --burst <n>         Burst capacity / queue size (default: matches rate)
  --window <ms>       Window duration in ms (default: 1000)
  --duration <ms>     Total simulation length in ms (default: 10000)
  --retries <mode>    none | immediate | exponential (default: none)
  --seed <n>          Deterministic PRNG seed (default: 42)
  --nodes <n>         Cluster node count for 'cluster' (default: 4)
  --sync <mode>       ${SYNC_MODES.join(' | ')} (default: async-gossip)
  --lag <ms>          Replication lag in ms (default: 60)
  --skew <ms>         Max clock skew ±ms (default: 15)
  --format <fmt>      ${EXPORT_FORMATS.join(' | ')} (default: redis-lua)
  --port <port>       Port for 'serve' (default: 4173)
  --json              Emit machine-readable JSON output
  --no-color          Disable ANSI color escapes
`;
}

function buildOptions(args) {
  const ratePerSec = Number(args.rate ?? 20);
  const windowMs = Number(args.window ?? 1000);
  const burst = Number(args.burst ?? Math.max(1, Math.round(ratePerSec * (windowMs / 1000))));
  const durationMs = Number(args.duration ?? 10000);
  const seed = Number(args.seed ?? 42);
  const pattern = String(args.traffic ?? 'flash-crowd');
  const retryMode = String(args.retries ?? 'none');
  const algorithm = String(args.algorithm ?? 'gcra');

  return {
    algorithm,
    pattern,
    retryMode,
    seed,
    durationMs,
    config: { ratePerSec, windowMs, burst, queueCapacity: burst },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] ?? 'help';
  const useColor = args['no-color'] ? false : Boolean(process.stdout.isTTY);
  const asJson = Boolean(args.json);

  try {
    if (cmd === 'help' || args.help || args.h) {
      process.stdout.write(getHelp());
      return;
    }

    if (cmd === 'sim') {
      const opts = buildOptions(args);
      const trace = generateTraffic({
        pattern: opts.pattern,
        durationMs: opts.durationMs,
        ratePerSec: opts.config.ratePerSec,
        windowMs: opts.config.windowMs,
        seed: opts.seed,
      });
      const result = runSimulation({
        algorithm: opts.algorithm,
        trace,
        config: opts.config,
        durationMs: opts.durationMs,
        retryMode: opts.retryMode,
        seed: opts.seed,
      });
      if (asJson) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      } else {
        process.stdout.write(renderSimulationReport(result, { useColor }) + '\n');
      }
      return;
    }

    if (cmd === 'compare') {
      const opts = buildOptions(args);
      const trace = generateTraffic({
        pattern: opts.pattern,
        durationMs: opts.durationMs,
        ratePerSec: opts.config.ratePerSec,
        windowMs: opts.config.windowMs,
        seed: opts.seed,
      });
      const result = compareAlgorithms({
        trace,
        config: opts.config,
        durationMs: opts.durationMs,
        retryMode: opts.retryMode,
        seed: opts.seed,
      });
      if (asJson) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      } else {
        process.stdout.write(renderComparisonReport(result, { useColor }) + '\n');
      }
      return;
    }

    if (cmd === 'cluster') {
      const opts = buildOptions(args);
      const trace = generateTraffic({
        pattern: opts.pattern,
        durationMs: opts.durationMs,
        ratePerSec: opts.config.ratePerSec,
        windowMs: opts.config.windowMs,
        seed: opts.seed,
      });
      const report = simulateCluster({
        algorithm: opts.algorithm,
        trace,
        config: opts.config,
        nodes: Number(args.nodes ?? 4),
        syncMode: String(args.sync ?? 'async-gossip'),
        replicationLagMs: Number(args.lag ?? 60),
        clockSkewMs: Number(args.skew ?? 15),
        durationMs: opts.durationMs,
      });
      if (asJson) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        process.stdout.write(renderClusterReport(report, { useColor }) + '\n');
      }
      return;
    }

    if (cmd === 'adaptive') {
      const result = simulateAdaptiveConcurrency({
        durationSec: Number(args.duration ? Number(args.duration) / 1000 : 20),
        serviceCapacity: Number(args.capacity ?? 25),
      });
      if (asJson) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      } else {
        process.stdout.write('ratelab — Adaptive Concurrency (AIMD vs Vegas)\n');
        process.stdout.write('sec  | incoming | cap | AIMD lim (rtt) | Vegas lim (rtt)\n');
        process.stdout.write('-----+----------+-----+----------------+----------------\n');
        for (const row of result.timeline.filter((_, i) => i % 5 === 0)) {
          process.stdout.write(
            `${String(row.sec.toFixed(1)).padStart(4)} | ${String(row.incoming).padStart(8)} | ${String(
              row.serviceCapacity
            ).padStart(3)} | ${String(row.aimd.limit.toFixed(1)).padStart(6)} (${String(
              row.aimd.rttMs.toFixed(0)
            ).padStart(3)}ms) | ${String(row.vegas.limit.toFixed(1)).padStart(6)} (${String(
              row.vegas.rttMs.toFixed(0)
            ).padStart(3)}ms)\n`
          );
        }
      }
      return;
    }

    if (cmd === 'export') {
      const opts = buildOptions(args);
      const format = String(args.format ?? 'redis-lua');
      process.stdout.write(exportConfig(format, opts.config, opts.algorithm));
      return;
    }

    if (cmd === 'demo') {
      const boundaryTrace = generateTraffic({
        pattern: 'boundary-attack',
        durationMs: 8000,
        ratePerSec: 20,
        windowMs: 1000,
        seed: 42,
      });
      const cmp = compareAlgorithms({
        trace: boundaryTrace,
        config: { ratePerSec: 20, windowMs: 1000, burst: 20, queueCapacity: 20 },
        durationMs: 8000,
        seed: 42,
      });
      process.stdout.write('\n[1/3] BOUNDARY CLIFF ATTACK — Fixed Window 2x Exploit\n');
      process.stdout.write(renderComparisonReport(cmp, { useColor }) + '\n\n');

      const clusterTrace = generateTraffic({
        pattern: 'flash-crowd',
        durationMs: 8000,
        ratePerSec: 30,
        windowMs: 1000,
        seed: 7,
      });
      const cluster = simulateCluster({
        algorithm: 'gcra',
        trace: clusterTrace,
        config: { ratePerSec: 30, windowMs: 1000, burst: 30, queueCapacity: 30 },
        nodes: 4,
        syncMode: 'async-gossip',
        replicationLagMs: 120,
        clockSkewMs: 20,
        durationMs: 8000,
      });
      process.stdout.write('[2/3] DISTRIBUTED DRIFT — 4 Edge Nodes with 120ms Gossip Lag\n');
      process.stdout.write(renderClusterReport(cluster, { useColor }) + '\n\n');

      const noisyTrace = generateTraffic({
        pattern: 'noisy-neighbor',
        durationMs: 8000,
        ratePerSec: 20,
        windowMs: 1000,
        seed: 99,
      });
      const shaped = runSimulation({
        algorithm: 'leaky-bucket',
        trace: noisyTrace,
        config: { ratePerSec: 20, windowMs: 1000, burst: 20, queueCapacity: 20 },
        durationMs: 8000,
        seed: 99,
      });
      process.stdout.write('[3/3] MULTI-TENANT SHAPING — Leaky Bucket vs Noisy Neighbor\n');
      process.stdout.write(renderSimulationReport(shaped, { useColor }) + '\n');
      return;
    }

    if (cmd === 'serve') {
      const port = Number(args.port ?? 4173);
      const { url } = await startServer({ port });
      process.stdout.write(`\n  ratelab Web Studio running at ${url}\n`);
      process.stdout.write(`  Press Ctrl+C to stop.\n\n`);
      return;
    }

    throw new Error(`Unknown command "${cmd}". Run "ratelab help" for usage.`);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  }
}

main();
