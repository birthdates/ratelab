/**
 * Generates crisp, data-driven SVG visual previews directly from real ratelab
 * simulation runs for embedding in README.md and docs/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareAlgorithms,
  generateTraffic,
  simulateCluster,
  simulateAdaptiveConcurrency,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../docs/images');
fs.mkdirSync(OUT_DIR, { recursive: true });

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildComparisonSvg(comparison, title, subtitle) {
  const w = 960;
  const h = 390;
  const pad = { top: 68, right: 32, bottom: 72, left: 56 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const maxAllowed = Math.max(
    1,
    ...comparison.results.flatMap((r) => r.series.map((b) => b.allowed))
  );

  const gridLines = [];
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (plotH * i) / 4;
    const val = Math.round(maxAllowed * (1 - i / 4));
    gridLines.push(
      `<line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="#243044" stroke-dasharray="3,4"/>` +
        `<text x="${pad.left - 10}" y="${y + 4}" text-anchor="end" fill="#8ea0ba" font-size="11" font-family="ui-monospace, Menlo, monospace">${val}</text>`
    );
  }

  for (let i = 0; i <= 5; i++) {
    const x = pad.left + (plotW * i) / 5;
    const sec = ((comparison.durationMs / 1000) * (i / 5)).toFixed(1);
    gridLines.push(
      `<text x="${x}" y="${h - pad.bottom + 20}" text-anchor="middle" fill="#8ea0ba" font-size="11" font-family="ui-monospace, Menlo, monospace">${sec}s</text>`
    );
  }

  const quotaPerBucket = comparison.config.ratePerSec * (comparison.bucketMs / 1000);
  const qY = pad.top + plotH * (1 - Math.min(1, quotaPerBucket / maxAllowed));

  const paths = comparison.results.map((r) => {
    const d = r.series
      .map((b, i) => {
        const x = (pad.left + (i / Math.max(1, r.series.length - 1)) * plotW).toFixed(1);
        const y = (pad.top + plotH * (1 - b.allowed / maxAllowed)).toFixed(1);
        return `${i === 0 ? 'M' : 'L'}${x},${y}`;
      })
      .join(' ');
    return `<path d="${d}" fill="none" stroke="${r.meta.color}" stroke-width="2.4" stroke-linejoin="round" opacity="0.92"/>`;
  });

  const legendItems = comparison.results.map((r, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const lx = pad.left + col * 290;
    const ly = h - 32 + row * 18;
    return `<rect x="${lx}" y="${ly - 9}" width="12" height="12" rx="3" fill="${r.meta.color}"/>` +
      `<text x="${lx + 18}" y="${ly + 1}" fill="#dbe6f5" font-size="11.5" font-family="-apple-system, Segoe UI, sans-serif">${esc(r.meta.name)} · ${r.metrics.allowRatePct}% · ${r.metrics.boundaryExploitRatio.toFixed(2)}x</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <rect width="${w}" height="${h}" rx="12" fill="#0b0f17"/>
  <rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="11" fill="none" stroke="#243044"/>
  <text x="${pad.left}" y="32" fill="#f1f5f9" font-size="17" font-weight="700" font-family="-apple-system, Segoe UI, sans-serif">${esc(title)}</text>
  <text x="${pad.left}" y="52" fill="#8ea0ba" font-size="12" font-family="ui-monospace, Menlo, monospace">${esc(subtitle)}</text>
  ${gridLines.join('\n  ')}
  <line x1="${pad.left}" y1="${qY.toFixed(1)}" x2="${w - pad.right}" y2="${qY.toFixed(1)}" stroke="#e2e8f0" stroke-width="1.2" stroke-dasharray="6,5" opacity="0.55"/>
  <text x="${w - pad.right - 4}" y="${(qY - 6).toFixed(1)}" text-anchor="end" fill="#cbd5e1" font-size="10.5" font-family="ui-monospace, Menlo, monospace">steady quota (${quotaPerBucket.toFixed(1)} req/bucket)</text>
  ${paths.join('\n  ')}
  ${legendItems.join('\n  ')}
</svg>`;
}

function buildClusterAndAdaptiveSvg(clusterRows, adaptive) {
  const w = 960;
  const h = 340;
  const panelW = 430;

  // Left: Distributed over-admission drift vs replication lag
  const lPad = { left: 54, top: 68, right: 20, bottom: 52 };
  const lPlotW = panelW - lPad.left - lPad.right;
  const lPlotH = h - lPad.top - lPad.bottom;
  const maxPct = Math.max(25, ...clusterRows.map((r) => r.overAdmissionPct));

  const bars = clusterRows.map((r, i) => {
    const bw = lPlotW / clusterRows.length - 16;
    const x = lPad.left + i * (lPlotW / clusterRows.length) + 8;
    const bh = (r.overAdmissionPct / maxPct) * lPlotH;
    const y = lPad.top + lPlotH - bh;
    const color = r.overAdmissionPct > 15 ? '#f43f5e' : r.overAdmissionPct > 5 ? '#eab308' : '#10b981';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${color}"/>` +
      `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="#e5edf8" font-size="11" font-family="ui-monospace, Menlo, monospace">+${r.overAdmissionPct}%</text>` +
      `<text x="${(x + bw / 2).toFixed(1)}" y="${h - 30}" text-anchor="middle" fill="#8ea0ba" font-size="11" font-family="ui-monospace, Menlo, monospace">${esc(r.label)}</text>`;
  });

  // Right: Adaptive concurrency AIMD vs Vegas
  const rOffset = 500;
  const rPad = { left: 48, top: 68, right: 26, bottom: 52 };
  const rPlotW = panelW - rPad.left - rPad.right;
  const rPlotH = h - rPad.top - rPad.bottom;
  const maxLim = Math.max(40, ...adaptive.timeline.map((p) => Math.max(p.aimd.limit, p.vegas.limit, p.serviceCapacity)));

  const line = (getter, color, dash = '') => {
    const d = adaptive.timeline
      .map((pt, i) => {
        const x = (rOffset + rPad.left + (i / Math.max(1, adaptive.timeline.length - 1)) * rPlotW).toFixed(1);
        const y = (rPad.top + rPlotH * (1 - getter(pt) / maxLim)).toFixed(1);
        return `${i === 0 ? 'M' : 'L'}${x},${y}`;
      })
      .join(' ');
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.3" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <rect width="${w}" height="${h}" rx="12" fill="#0b0f17"/>
  <rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="11" fill="none" stroke="#243044"/>
  <text x="54" y="32" fill="#f1f5f9" font-size="15.5" font-weight="700" font-family="-apple-system, Segoe UI, sans-serif">Distributed Over-Admission Drift</text>
  <text x="54" y="50" fill="#8ea0ba" font-size="11.5" font-family="ui-monospace, Menlo, monospace">4 edge nodes · GCRA · lag &amp; sync mode comparison</text>
  <line x1="${lPad.left}" y1="${lPad.top + lPlotH}" x2="${panelW - lPad.right}" y2="${lPad.top + lPlotH}" stroke="#334155"/>
  ${bars.join('\n  ')}

  <line x1="478" y1="24" x2="478" y2="${h - 24}" stroke="#1f2937"/>
  <text x="${rOffset + rPad.left}" y="32" fill="#f1f5f9" font-size="15.5" font-weight="700" font-family="-apple-system, Segoe UI, sans-serif">Adaptive Concurrency: AIMD vs Vegas</text>
  <text x="${rOffset + rPad.left}" y="50" fill="#8ea0ba" font-size="11.5" font-family="ui-monospace, Menlo, monospace">surge 5s–13s · backend capacity = 25 inflight</text>
  ${line((p) => p.serviceCapacity, '#64748b', '5,5')}
  ${line((p) => p.aimd.limit, '#3b82f6')}
  ${line((p) => p.vegas.limit, '#10b981')}
  <rect x="${rOffset + rPad.left}" y="${h - 32}" width="11" height="11" rx="2" fill="#3b82f6"/>
  <text x="${rOffset + rPad.left + 16}" y="${h - 22}" fill="#dbe6f5" font-size="11" font-family="-apple-system, Segoe UI, sans-serif">AIMD Limit</text>
  <rect x="${rOffset + rPad.left + 100}" y="${h - 32}" width="11" height="11" rx="2" fill="#10b981"/>
  <text x="${rOffset + rPad.left + 116}" y="${h - 22}" fill="#dbe6f5" font-size="11" font-family="-apple-system, Segoe UI, sans-serif">Vegas RTT-Gradient</text>
  <line x1="${rOffset + rPad.left + 250}" y1="${h - 26}" x2="${rOffset + rPad.left + 272}" y2="${h - 26}" stroke="#64748b" stroke-width="2" stroke-dasharray="4,3"/>
  <text x="${rOffset + rPad.left + 278}" y="${h - 22}" fill="#dbe6f5" font-size="11" font-family="-apple-system, Segoe UI, sans-serif">Capacity</text>
</svg>`;
}

// 1. Boundary Cliff Attack SVG
const boundaryTrace = generateTraffic({
  pattern: 'boundary-attack',
  durationMs: 8000,
  ratePerSec: 20,
  windowMs: 1000,
  seed: 42,
});
const boundaryCmp = compareAlgorithms({
  trace: boundaryTrace,
  config: { ratePerSec: 20, windowMs: 1000, burst: 20, queueCapacity: 20 },
  durationMs: 8000,
  seed: 42,
});
fs.writeFileSync(
  path.join(OUT_DIR, 'boundary-attack.svg'),
  buildComparisonSvg(
    boundaryCmp,
    'Adversarial Boundary Cliff Attack — All 6 Rate Limiters',
    'rate=20 req/s · window=1000ms · burst=20 · seed=42 · Fixed Window exposes ~2x boundary burst'
  )
);

// 2. Flash Crowd Comparison SVG
const flashTrace = generateTraffic({
  pattern: 'flash-crowd',
  durationMs: 10000,
  ratePerSec: 25,
  windowMs: 1000,
  seed: 42,
});
const flashCmp = compareAlgorithms({
  trace: flashTrace,
  config: { ratePerSec: 25, windowMs: 1000, burst: 25, queueCapacity: 25 },
  durationMs: 10000,
  seed: 42,
});
fs.writeFileSync(
  path.join(OUT_DIR, 'benchmark-comparison.svg'),
  buildComparisonSvg(
    flashCmp,
    'Flash Crowd Spike — Allowed Throughput Across All 6 Algorithms',
    'rate=25 req/s · burst=25 · dual traffic surges · deterministic Poisson arrivals'
  )
);

// 3. Distributed Drift & Adaptive Concurrency SVG
const driftTrace = generateTraffic({
  pattern: 'flash-crowd',
  durationMs: 10000,
  ratePerSec: 30,
  windowMs: 1000,
  seed: 7,
});
const clusterRows = [
  { label: 'atomic', ...simulateCluster({ algorithm: 'gcra', trace: driftTrace, config: { ratePerSec: 30, burst: 30, windowMs: 1000 }, nodes: 4, syncMode: 'atomic', replicationLagMs: 0, clockSkewMs: 0 }) },
  { label: '40ms', ...simulateCluster({ algorithm: 'gcra', trace: driftTrace, config: { ratePerSec: 30, burst: 30, windowMs: 1000 }, nodes: 4, syncMode: 'async-gossip', replicationLagMs: 40, clockSkewMs: 10 }) },
  { label: '120ms', ...simulateCluster({ algorithm: 'gcra', trace: driftTrace, config: { ratePerSec: 30, burst: 30, windowMs: 1000 }, nodes: 4, syncMode: 'async-gossip', replicationLagMs: 120, clockSkewMs: 20 }) },
  { label: 'local', ...simulateCluster({ algorithm: 'gcra', trace: driftTrace, config: { ratePerSec: 30, burst: 30, windowMs: 1000 }, nodes: 4, syncMode: 'local-only', replicationLagMs: 0, clockSkewMs: 20 }) },
];
const adaptive = simulateAdaptiveConcurrency({ durationSec: 20, serviceCapacity: 25 });

fs.writeFileSync(
  path.join(OUT_DIR, 'cluster-drift.svg'),
  buildClusterAndAdaptiveSvg(clusterRows, adaptive)
);

console.log('Generated 3 SVG preview assets in docs/images/.');
