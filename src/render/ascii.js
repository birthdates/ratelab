/**
 * @fileoverview Terminal ASCII/Unicode visualization renderer for rate-limiting
 * simulations, side-by-side benchmarks, and distributed drift reports.
 */

const BLOCKS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

function padRight(str, len) {
  const s = String(str);
  return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

function padLeft(str, len) {
  const s = String(str);
  return s.length >= len ? s : ' '.repeat(len - s.length) + s;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function createStyler(useColor = process.stdout.isTTY) {
  const wrap = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    bold: (t) => wrap('1', t),
    dim: (t) => wrap('2', t),
    green: (t) => wrap('32', t),
    red: (t) => wrap('31', t),
    yellow: (t) => wrap('33', t),
    cyan: (t) => wrap('36', t),
    magenta: (t) => wrap('35', t),
    blue: (t) => wrap('34', t),
  };
}

/**
 * Renders a sparkline string from an array of numbers.
 */
export function renderSparkline(values, maxValue) {
  if (!values || values.length === 0) return '';
  const max = maxValue ?? Math.max(1, ...values);
  return values
    .map((v) => {
      const ratio = Math.max(0, Math.min(1, v / Math.max(1e-6, max)));
      return BLOCKS[Math.round(ratio * (BLOCKS.length - 1))];
    })
    .join('');
}

/**
 * Renders a horizontal bar chart line.
 */
export function renderBar(value, max, width = 24, fill = '█', empty = '░') {
  const ratio = Math.max(0, Math.min(1, value / Math.max(1e-6, max)));
  const filled = Math.round(ratio * width);
  return fill.repeat(filled) + empty.repeat(Math.max(0, width - filled));
}

/**
 * Formats a single simulation result with stacked Unicode timeline and KPIs.
 */
export function renderSimulationReport(result, { useColor = false, chartWidth = 60 } = {}) {
  const s = createStyler(useColor);
  const { meta, config, metrics, series, retryMode } = result;
  const lines = [];

  lines.push(s.bold(`ratelab — ${meta.name}`));
  lines.push(
    s.dim(
      `rate=${config.ratePerSec}/s  burst=${config.burst}  window=${config.windowMs}ms  duration=${result.durationMs}ms  retries=${retryMode}`
    )
  );
  lines.push('─'.repeat(Math.max(66, chartWidth + 12)));

  // Downsample series to fit chartWidth
  const step = Math.max(1, Math.ceil(series.length / chartWidth));
  const sampled = [];
  for (let i = 0; i < series.length; i += step) {
    const slice = series.slice(i, i + step);
    sampled.push({
      allowed: slice.reduce((a, b) => a + b.allowed, 0),
      rejected: slice.reduce((a, b) => a + b.rejected, 0),
      delayed: slice.reduce((a, b) => a + b.delayed, 0),
      total: slice.reduce((a, b) => a + b.total, 0),
    });
  }
  const maxBucket = Math.max(1, ...sampled.map((b) => b.total));

  const height = 8;
  for (let row = height; row >= 1; row--) {
    const threshold = (row / height) * maxBucket;
    const label = row === height ? padLeft(maxBucket, 4) : row === 1 ? padLeft(0, 4) : '    ';
    let rowStr = '';
    for (const b of sampled) {
      if (b.allowed >= threshold) {
        rowStr += s.green('█');
      } else if (b.allowed + b.rejected >= threshold) {
        rowStr += s.red('▓');
      } else {
        rowStr += ' ';
      }
    }
    lines.push(`${label} │${rowStr}`);
  }
  lines.push(`     └${'─'.repeat(sampled.length)}`);
  lines.push(
    `      ${s.green('█')} allowed (${metrics.allowed})   ${s.red('▓')} rejected (${metrics.rejected})${
      metrics.delayed > 0 ? `   ${s.yellow('●')} shaped/delayed (${metrics.delayed})` : ''
    }`
  );
  lines.push('');

  lines.push(
    [
      `Allow Rate: ${padRight(metrics.allowRatePct + '%', 8)}`,
      `Goodput: ${padRight(metrics.goodputRps + ' rps', 12)}`,
      `Max Win Ratio: ${padRight(metrics.boundaryExploitRatio.toFixed(2) + 'x', 8)}`,
      `Peak RAM: ${formatBytes(metrics.maxMemoryBytes)}`,
    ].join('  ')
  );
  lines.push(
    [
      `Fairness:   ${padRight(metrics.fairnessIndex.toFixed(3), 8)}`,
      `P95 Delay: ${padRight(metrics.p95DelayMs + ' ms', 10)}`,
      `Retry Amp: ${padRight(metrics.retryAmplification.toFixed(2) + 'x', 8)}`,
      `Total Reqs: ${metrics.totalProcessed}`,
    ].join('  ')
  );

  return lines.join('\n');
}

/**
 * Formats a ranked side-by-side comparison table across all algorithms.
 */
export function renderComparisonReport(comparison, { useColor = false } = {}) {
  const s = createStyler(useColor);
  const { ranking, results, config, durationMs, retryMode, recommendations } = comparison;
  const byId = new Map(results.map((r) => [r.algorithm, r]));
  const lines = [];

  lines.push(s.bold('ratelab — Algorithm Benchmark Comparison'));
  lines.push(
    s.dim(
      `requests=${comparison.totalRequests}  rate=${config.ratePerSec}/s  burst=${config.burst}  window=${config.windowMs}ms  duration=${durationMs}ms  retries=${retryMode}`
    )
  );
  lines.push('');

  const header =
    `${padRight('#', 3)} ${padRight('Algorithm', 29)} ${padLeft('Score', 6)} ` +
    `${padLeft('Allow%', 7)} ${padLeft('WinRatio', 9)} ${padLeft('P95ms', 7)} ` +
    `${padLeft('Fair', 6)} ${padLeft('PeakRAM', 9)}  Timeline`;
  lines.push(s.bold(header));
  lines.push('─'.repeat(header.length + 10));

  for (const row of ranking) {
    const res = byId.get(row.algorithm);
    const spark = renderSparkline(res.series.map((b) => b.allowed));
    const ratioStr = `${row.boundaryExploitRatio.toFixed(2)}x`;
    const coloredRatio =
      row.boundaryExploitRatio > 1.3 ? s.red(padLeft(ratioStr, 9)) : padLeft(ratioStr, 9);

    lines.push(
      `${padRight(row.rank, 3)} ${padRight(row.name, 29)} ${padLeft(row.score.toFixed(1), 6)} ` +
        `${padLeft(row.allowRatePct.toFixed(1) + '%', 7)} ${coloredRatio} ` +
        `${padLeft(row.p95DelayMs.toFixed(1), 7)} ${padLeft(row.fairnessIndex.toFixed(3), 6)} ` +
        `${padLeft(formatBytes(row.maxMemoryBytes), 9)}  ${s.cyan(spark.slice(0, 24))}`
    );
  }

  if (recommendations.length > 0) {
    lines.push('');
    lines.push(s.bold('Engineering Recommendations:'));
    for (const rec of recommendations) {
      const tag =
        rec.severity === 'warn' ? s.yellow('[WARN]') : rec.severity === 'success' ? s.green('[BEST]') : s.cyan('[INFO]');
      lines.push(`  ${tag} ${s.bold(rec.title)} — ${rec.detail}`);
    }
  }

  return lines.join('\n');
}

/**
 * Formats a distributed multi-node cluster simulation report.
 */
export function renderClusterReport(report, { useColor = false } = {}) {
  const s = createStyler(useColor);
  const lines = [];
  lines.push(s.bold('ratelab — Distributed Cluster Consistency Report'));
  lines.push(
    s.dim(
      `algorithm=${report.algorithm}  sync=${report.syncMode}  nodes=${report.nodes}  lag=${report.replicationLagMs}ms  skew=±${report.clockSkewMs}ms`
    )
  );
  lines.push('─'.repeat(70));

  const maxAllowed = Math.max(1, report.actualAllowed, report.idealAllowed);
  lines.push(
    `Ideal Atomic Allowed : ${padLeft(report.idealAllowed, 6)}  ${s.green(renderBar(report.idealAllowed, maxAllowed, 28))}`
  );
  lines.push(
    `Actual Cluster Allow : ${padLeft(report.actualAllowed, 6)}  ${
      report.overAdmissionPct > 5
        ? s.red(renderBar(report.actualAllowed, maxAllowed, 28))
        : s.cyan(renderBar(report.actualAllowed, maxAllowed, 28))
    }`
  );
  lines.push(
    `Over-Admission Drift : ${
      report.overAdmissionPct > 5 ? s.red(`+${report.overAdmissionCount} reqs (+${report.overAdmissionPct}%)`) : s.green(`+${report.overAdmissionCount} reqs (+${report.overAdmissionPct}%)`)
    }  (${report.effectiveMultiplier.toFixed(3)}x quota)`
  );
  lines.push('');
  lines.push(s.bold('Per-Node Breakdown:'));
  const maxNode = Math.max(1, ...report.nodeStats.map((n) => n.total));
  for (const n of report.nodeStats) {
    lines.push(
      `  ${padRight(n.nodeId, 8)} skew=${padLeft((n.skewMs >= 0 ? '+' : '') + n.skewMs + 'ms', 7)}  ` +
        `allow=${padLeft(n.allowed, 4)}/${padRight(n.total, 4)}  ` +
        `${s.green(renderBar(n.allowed, maxNode, 20))}`
    );
  }

  return lines.join('\n');
}
