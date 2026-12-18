const state = {
  meta: null,
  comparison: null,
  cluster: null,
  adaptive: null,
};

const el = (id) => document.getElementById(id);

function readParams() {
  return {
    pattern: el('pattern').value || 'flash-crowd',
    ratePerSec: Number(el('rate').value),
    burst: Number(el('burst').value),
    windowMs: Number(el('windowMs').value),
    durationMs: Number(el('durationMs').value),
    retryMode: el('retryMode').value,
    seed: Number(el('seed').value) || 42,
    syncMode: el('syncMode').value,
    nodes: Number(el('nodes').value),
    replicationLagMs: Number(el('lag').value),
    clockSkewMs: Number(el('skew').value),
  };
}

function bindSliderLabels() {
  const pairs = [
    ['rate', 'rateVal'],
    ['burst', 'burstVal'],
    ['windowMs', 'windowVal'],
    ['durationMs', 'durationVal'],
    ['nodes', 'nodesVal'],
    ['lag', 'lagVal'],
    ['skew', 'skewVal'],
  ];
  for (const [inputId, labelId] of pairs) {
    const input = el(inputId);
    const label = el(labelId);
    const sync = () => { label.textContent = input.value; };
    input.addEventListener('input', sync);
    sync();
  }
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

function drawGrid(ctx, w, h, pad, maxVal, durationMs, unit = '') {
  ctx.strokeStyle = 'rgba(148,163,184,0.14)';
  ctx.lineWidth = 1;
  ctx.font = '11px ui-monospace, Menlo, monospace';
  ctx.fillStyle = '#8ea0ba';

  for (let i = 0; i <= 4; i++) {
    const y = pad.top + ((h - pad.top - pad.bottom) * i) / 4;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    const val = Math.round(maxVal * (1 - i / 4));
    ctx.textAlign = 'right';
    ctx.fillText(`${val}${unit}`, pad.left - 8, y + 4);
  }

  for (let i = 0; i <= 5; i++) {
    const x = pad.left + ((w - pad.left - pad.right) * i) / 5;
    ctx.textAlign = 'center';
    ctx.fillText(`${((durationMs / 1000) * (i / 5)).toFixed(1)}s`, x, h - 10);
  }
}

function renderCompareChart(comparison) {
  const canvas = el('compareCanvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const pad = { top: 20, right: 20, bottom: 30, left: 48 };
  ctx.clearRect(0, 0, w, h);

  const maxAllowed = Math.max(
    1,
    ...comparison.results.flatMap((r) => r.series.map((b) => b.allowed))
  );
  drawGrid(ctx, w, h, pad, maxAllowed, comparison.durationMs);

  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  // Quota ceiling reference line
  const quotaPerBucket = comparison.config.ratePerSec * (comparison.bucketMs / 1000);
  const qY = pad.top + plotH * (1 - Math.min(1, quotaPerBucket / maxAllowed));
  ctx.save();
  ctx.setLineDash([6, 5]);
  ctx.strokeStyle = 'rgba(226,232,240,0.45)';
  ctx.beginPath();
  ctx.moveTo(pad.left, qY);
  ctx.lineTo(w - pad.right, qY);
  ctx.stroke();
  ctx.restore();

  for (const res of comparison.results) {
    ctx.strokeStyle = res.meta.color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    res.series.forEach((b, i) => {
      const x = pad.left + (i / Math.max(1, res.series.length - 1)) * plotW;
      const y = pad.top + plotH * (1 - b.allowed / maxAllowed);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  el('compareLegend').innerHTML = comparison.results
    .map(
      (r) =>
        `<span><i class="dot" style="background:${r.meta.color}"></i>${r.meta.name} (${r.metrics.allowRatePct}%)</span>`
    )
    .join('');
}

function renderCompareView(comparison) {
  const top = comparison.ranking[0];
  const fixed = comparison.results.find((r) => r.algorithm === 'fixed-window');
  const gcra = comparison.results.find((r) => r.algorithm === 'gcra');

  el('compareKpis').innerHTML = [
    { label: 'Top Ranked', value: top.name.split(' ')[0], sub: `Score ${top.score}` },
    { label: 'Input Requests', value: comparison.totalRequests.toLocaleString(), sub: `${comparison.durationMs / 1000}s trace` },
    { label: 'Fixed Win Peak', value: `${fixed ? fixed.metrics.boundaryExploitRatio.toFixed(2) : '-'}x`, sub: 'vs configured window limit' },
    { label: 'GCRA Peak RAM', value: `${gcra ? gcra.metrics.maxMemoryBytes : '-'} B`, sub: 'O(1) constant state' },
  ]
    .map(
      (k) =>
        `<div class="kpi-card"><div class="kpi-label">${k.label}</div><div class="kpi-value">${k.value}</div><div class="kpi-sub">${k.sub}</div></div>`
    )
    .join('');

  renderCompareChart(comparison);

  const tbody = el('rankingTable').querySelector('tbody');
  tbody.innerHTML = comparison.ranking
    .map(
      (row) => `<tr>
        <td>#${row.rank}</td>
        <td><strong>${row.name}</strong></td>
        <td>${row.score.toFixed(1)}</td>
        <td>${row.allowRatePct.toFixed(1)}%</td>
        <td><span class="badge ${row.boundaryExploitRatio > 1.3 ? 'badge-err' : 'badge-ok'}">${row.boundaryExploitRatio.toFixed(2)}x</span></td>
        <td>${row.p95DelayMs.toFixed(1)}</td>
        <td>${row.fairnessIndex.toFixed(3)}</td>
        <td>${row.maxMemoryBytes} B</td>
      </tr>`
    )
    .join('');

  el('recommendations').innerHTML =
    comparison.recommendations.length > 0
      ? comparison.recommendations
          .map(
            (rec) =>
              `<div class="rec ${rec.severity}"><h4>${rec.title}</h4><p>${rec.detail}</p></div>`
          )
          .join('')
      : `<div class="rec info"><h4>Balanced profile</h4><p>All algorithms stayed close to the configured quota on this traffic trace. Try the <strong>Boundary 2x</strong> or <strong>Retry Storm</strong> preset to surface failure modes.</p></div>`;
}

function renderInspectorView() {
  if (!state.comparison) return;
  const algoId = el('inspectorAlgo').value || 'gcra';
  const result = state.comparison.results.find((r) => r.algorithm === algoId) ?? state.comparison.results[0];

  const canvas = el('inspectorCanvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const pad = { top: 20, right: 20, bottom: 30, left: 48 };
  ctx.clearRect(0, 0, w, h);

  const maxTotal = Math.max(1, ...result.series.map((b) => b.total));
  drawGrid(ctx, w, h, pad, maxTotal, result.durationMs);

  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;
  const barW = Math.max(3, plotW / result.series.length - 2);

  result.series.forEach((b, i) => {
    const x = pad.left + (i / result.series.length) * plotW;
    const allowH = (b.allowed / maxTotal) * plotH;
    const rejH = (b.rejected / maxTotal) * plotH;

    ctx.fillStyle = '#10b981';
    ctx.fillRect(x, pad.top + plotH - allowH, barW, allowH);
    ctx.fillStyle = '#f43f5e';
    ctx.fillRect(x, pad.top + plotH - allowH - rejH, barW, rejH);
  });

  // Fill ratio line
  ctx.strokeStyle = '#eab308';
  ctx.lineWidth = 2;
  ctx.beginPath();
  result.series.forEach((b, i) => {
    const x = pad.left + ((i + 0.5) / result.series.length) * plotW;
    const y = pad.top + plotH * (1 - b.fillRatio);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  el('tenantBars').innerHTML = result.perTenant
    .map((t) => {
      const allowPct = t.total > 0 ? (t.allowed / t.total) * 100 : 0;
      const rejPct = 100 - allowPct;
      return `<div class="bar-row">
        <div class="bar-meta"><strong>${t.key}</strong><span>${t.allowed} allowed / ${t.rejected} rejected (${allowPct.toFixed(1)}%)</span></div>
        <div class="bar-track">
          <div class="bar-allow" style="width:${allowPct}%"></div>
          <div class="bar-reject" style="width:${rejPct}%"></div>
        </div>
      </div>`;
    })
    .join('');

  el('decisionTable').querySelector('tbody').innerHTML = result.decisions
    .slice(0, 80)
    .map(
      (d) => `<tr>
        <td>${d.t.toFixed(0)}</td>
        <td>${d.key}</td>
        <td>${d.cost}</td>
        <td><span class="badge ${d.allowed ? (d.delayed ? 'badge-warn' : 'badge-ok') : 'badge-err'}">${d.allowed ? (d.delayed ? 'SHAPED' : 'ALLOW') : '429'}</span></td>
        <td>${d.delayMs > 0 ? d.delayMs.toFixed(0) + 'ms' : '-'}</td>
      </tr>`
    )
    .join('');
}

function renderClusterView(cluster, adaptive) {
  el('clusterKpis').innerHTML = [
    { label: 'Ideal Atomic Allowed', value: cluster.idealAllowed, sub: 'Single oracle baseline' },
    { label: 'Actual Cluster Allowed', value: cluster.actualAllowed, sub: `${cluster.nodes} edge nodes (${cluster.syncMode})` },
    { label: 'Over-Admission Drift', value: `+${cluster.overAdmissionPct}%`, sub: `+${cluster.overAdmissionCount} extra requests` },
    { label: 'Effective Multiplier', value: `${cluster.effectiveMultiplier.toFixed(2)}x`, sub: `${cluster.replicationLagMs}ms lag, ±${cluster.clockSkewMs}ms skew` },
  ]
    .map(
      (k) => `<div class="kpi-card"><div class="kpi-label">${k.label}</div><div class="kpi-value">${k.value}</div><div class="kpi-sub">${k.sub}</div></div>`
    )
    .join('');

  // Cluster bar chart
  const cCanvas = el('clusterCanvas');
  const cCtx = cCanvas.getContext('2d');
  const cw = cCanvas.width;
  const ch = cCanvas.height;
  const cPad = { top: 20, right: 20, bottom: 32, left: 48 };
  cCtx.clearRect(0, 0, cw, ch);
  const maxN = Math.max(1, ...cluster.nodeStats.map((n) => n.total));
  drawGrid(cCtx, cw, ch, cPad, maxN, 0);

  const plotW = cw - cPad.left - cPad.right;
  const plotH = ch - cPad.top - cPad.bottom;
  const slotW = plotW / cluster.nodeStats.length;
  cluster.nodeStats.forEach((n, i) => {
    const bx = cPad.left + i * slotW + 6;
    const bw = Math.max(8, slotW - 12);
    const aH = (n.allowed / maxN) * plotH;
    const rH = (n.rejected / maxN) * plotH;
    cCtx.fillStyle = '#10b981';
    cCtx.fillRect(bx, cPad.top + plotH - aH, bw, aH);
    cCtx.fillStyle = '#f43f5e';
    cCtx.fillRect(bx, cPad.top + plotH - aH - rH, bw, rH);
    cCtx.fillStyle = '#8ea0ba';
    cCtx.font = '10px ui-monospace, Menlo, monospace';
    cCtx.textAlign = 'center';
    cCtx.fillText(n.nodeId, bx + bw / 2, ch - 10);
  });

  // Adaptive chart
  const aCanvas = el('adaptiveCanvas');
  const aCtx = aCanvas.getContext('2d');
  const aw = aCanvas.width;
  const ah = aCanvas.height;
  const aPad = { top: 20, right: 20, bottom: 32, left: 48 };
  aCtx.clearRect(0, 0, aw, ah);
  const maxLim = Math.max(
    40,
    ...adaptive.timeline.map((r) => Math.max(r.aimd.limit, r.vegas.limit, r.serviceCapacity))
  );
  drawGrid(aCtx, aw, ah, aPad, maxLim, adaptive.options.durationSec * 1000);
  const aW = aw - aPad.left - aPad.right;
  const aH = ah - aPad.top - aPad.bottom;

  const drawLine = (getter, color, dash = []) => {
    aCtx.save();
    aCtx.setLineDash(dash);
    aCtx.strokeStyle = color;
    aCtx.lineWidth = 2;
    aCtx.beginPath();
    adaptive.timeline.forEach((pt, idx) => {
      const x = aPad.left + (idx / Math.max(1, adaptive.timeline.length - 1)) * aW;
      const y = aPad.top + aH * (1 - getter(pt) / maxLim);
      if (idx === 0) aCtx.moveTo(x, y);
      else aCtx.lineTo(x, y);
    });
    aCtx.stroke();
    aCtx.restore();
  };

  drawLine((p) => p.serviceCapacity, '#64748b', [5, 5]);
  drawLine((p) => p.aimd.limit, '#3b82f6');
  drawLine((p) => p.vegas.limit, '#10b981');
}

async function refreshExport() {
  const params = readParams();
  const payload = await api('/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: el('exportFormat').value,
      algorithm: el('exportAlgo').value,
      ratePerSec: params.ratePerSec,
      burst: params.burst,
      windowMs: params.windowMs,
    }),
  });
  el('exportCode').textContent = payload.code;
}

async function runAll() {
  el('statusBadge').textContent = 'Running...';
  const params = readParams();
  try {
    const [comparison, cluster, adaptive] = await Promise.all([
      api('/api/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      }),
      api('/api/cluster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, algorithm: el('inspectorAlgo').value || 'gcra' }),
      }),
      api('/api/adaptive'),
    ]);
    state.comparison = comparison;
    state.cluster = cluster;
    state.adaptive = adaptive;
    renderCompareView(comparison);
    renderInspectorView();
    renderClusterView(cluster, adaptive);
    await refreshExport();
    el('statusBadge').textContent = 'Synced';
  } catch (err) {
    el('statusBadge').textContent = `Error: ${err.message}`;
  }
}

function applyPreset(name) {
  if (name === 'boundary') {
    el('pattern').value = 'boundary-attack';
    el('rate').value = 20;
    el('burst').value = 20;
    el('windowMs').value = 1000;
    el('retryMode').value = 'none';
  } else if (name === 'flash') {
    el('pattern').value = 'flash-crowd';
    el('rate').value = 25;
    el('burst').value = 30;
    el('retryMode').value = 'none';
  } else if (name === 'retry') {
    el('pattern').value = 'flash-crowd';
    el('rate').value = 18;
    el('burst').value = 18;
    el('retryMode').value = 'immediate';
  } else if (name === 'noisy') {
    el('pattern').value = 'noisy-neighbor';
    el('rate').value = 20;
    el('burst').value = 20;
    el('retryMode').value = 'none';
  }
  bindSliderLabels();
  runAll();
}

async function init() {
  const meta = await api('/api/meta');
  state.meta = meta;

  el('pattern').innerHTML = meta.trafficPatterns
    .map((p) => `<option value="${p.id}">${p.name}</option>`)
    .join('');
  el('pattern').value = 'boundary-attack';

  const algoOptions = meta.algorithms
    .map((a) => `<option value="${a.id}">${a.name}</option>`)
    .join('');
  el('inspectorAlgo').innerHTML = algoOptions;
  el('inspectorAlgo').value = 'gcra';
  el('exportAlgo').innerHTML = algoOptions;
  el('exportAlgo').value = 'gcra';

  bindSliderLabels();

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
      btn.classList.add('active');
      el(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  el('runBtn').addEventListener('click', runAll);
  el('inspectorAlgo').addEventListener('change', renderInspectorView);
  el('exportAlgo').addEventListener('change', refreshExport);
  el('exportFormat').addEventListener('change', refreshExport);
  el('copyExportBtn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(el('exportCode').textContent);
    el('copyExportBtn').textContent = 'Copied!';
    setTimeout(() => (el('copyExportBtn').textContent = 'Copy'), 1200);
  });

  await runAll();
}

init();
