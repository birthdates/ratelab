/**
 * @fileoverview Multi-node distributed rate-limiting simulator.
 * Demonstrates over-admission drift under eventual consistency, replication lag,
 * and clock skew compared to a centralized atomic store.
 */

import { createLimiter, normalizeLimiterConfig } from '../core/algorithms.js';

export const SYNC_MODES = Object.freeze(['atomic', 'async-gossip', 'local-only']);

/**
 * Simulates N API gateway nodes enforcing a shared quota.
 *
 * @param {object} options
 * @param {string} [options.algorithm='gcra']
 * @param {Array<{ t: number, key: string, cost?: number }>} options.trace
 * @param {object} options.config
 * @param {number} [options.nodes=4]
 * @param {'atomic'|'async-gossip'|'local-only'} [options.syncMode='async-gossip']
 * @param {number} [options.replicationLagMs=60]
 * @param {number} [options.clockSkewMs=15]
 * @param {number} [options.durationMs=10000]
 */
export function simulateCluster({
  algorithm = 'gcra',
  trace,
  config,
  nodes = 4,
  syncMode = 'async-gossip',
  replicationLagMs = 60,
  clockSkewMs = 15,
  durationMs = 10000,
}) {
  if (!SYNC_MODES.includes(syncMode)) {
    throw new Error(`Unknown syncMode "${syncMode}". Expected one of: ${SYNC_MODES.join(', ')}`);
  }
  const nodeCount = Math.max(1, Math.min(32, Math.floor(nodes)));
  const normConfig = normalizeLimiterConfig(config);

  // Ideal single atomic reference limiter to compute exact over-admission
  const reference = createLimiter(algorithm, normConfig);

  // For local-only, naive operators divide quota or mistakenly replicate full quota
  // Here we model realistic misconfigured local-only OR partitioned quota if desired.
  const perNodeLimiters = Array.from({ length: nodeCount }, () =>
    createLimiter(algorithm, normConfig)
  );
  const atomicLimiter = createLimiter(algorithm, normConfig);

  // Deterministic clock skew offsets per node in [-clockSkewMs, +clockSkewMs]
  const skews = Array.from({ length: nodeCount }, (_, i) =>
    nodeCount === 1 ? 0 : ((i / (nodeCount - 1)) * 2 - 1) * clockSkewMs
  );

  // Pending gossip updates waiting for replicationLagMs before applying to peer nodes
  const pendingGossip = [];

  const nodeStats = Array.from({ length: nodeCount }, (_, i) => ({
    nodeId: `edge-${i + 1}`,
    skewMs: Number(skews[i].toFixed(1)),
    total: 0,
    allowed: 0,
    rejected: 0,
  }));

  let idealAllowed = 0;
  let actualAllowed = 0;
  let actualRejected = 0;
  let rrIdx = 0;

  const sorted = [...trace].sort((a, b) => a.t - b.t);

  for (const req of sorted) {
    if (req.t > durationMs) continue;
    const cost = req.cost ?? 1;
    const key = req.key ?? 'default';

    // Reference atomic oracle
    if (reference.allow(key, req.t, cost).allowed) {
      idealAllowed++;
    }

    // Flush matured async gossip updates
    if (syncMode === 'async-gossip' && pendingGossip.length > 0) {
      let k = 0;
      while (k < pendingGossip.length) {
        const msg = pendingGossip[k];
        if (msg.deliverAt <= req.t) {
          perNodeLimiters[msg.targetNode].allow(msg.key, msg.eventTs, msg.cost);
          pendingGossip.splice(k, 1);
        } else {
          k++;
        }
      }
    }

    const nodeIdx = rrIdx % nodeCount;
    rrIdx++;
    const localTime = Math.max(0, req.t + skews[nodeIdx]);
    const stats = nodeStats[nodeIdx];
    stats.total++;

    let decision;
    if (syncMode === 'atomic') {
      decision = atomicLimiter.allow(key, req.t, cost);
    } else {
      decision = perNodeLimiters[nodeIdx].allow(key, localTime, cost);
      if (decision.allowed && syncMode === 'async-gossip') {
        for (let peer = 0; peer < nodeCount; peer++) {
          if (peer === nodeIdx) continue;
          pendingGossip.push({
            targetNode: peer,
            deliverAt: req.t + replicationLagMs,
            eventTs: Math.max(0, req.t + skews[peer]),
            key,
            cost,
          });
        }
      }
    }

    if (decision.allowed) {
      actualAllowed++;
      stats.allowed++;
    } else {
      actualRejected++;
      stats.rejected++;
    }
  }

  const overAdmissionCount = Math.max(0, actualAllowed - idealAllowed);
  const overAdmissionPct =
    idealAllowed > 0 ? Number(((overAdmissionCount / idealAllowed) * 100).toFixed(2)) : 0;

  return {
    algorithm,
    syncMode,
    nodes: nodeCount,
    replicationLagMs,
    clockSkewMs,
    totalRequests: actualAllowed + actualRejected,
    idealAllowed,
    actualAllowed,
    actualRejected,
    overAdmissionCount,
    overAdmissionPct,
    effectiveMultiplier:
      idealAllowed > 0 ? Number((actualAllowed / idealAllowed).toFixed(3)) : 1,
    nodeStats,
  };
}
