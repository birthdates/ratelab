import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPORT_FORMATS, exportConfig } from '../src/exporters/index.js';
import { startServer } from '../src/server/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, '../src/cli/index.js');

test('exportConfig produces valid snippets for all 4 production targets', () => {
  const cfg = { ratePerSec: 30, burst: 45, windowMs: 1000 };
  for (const fmt of EXPORT_FORMATS) {
    const out = exportConfig(fmt, cfg, 'gcra');
    assert.ok(out.length > 80, `Format ${fmt} should emit substantive config`);
  }
  assert.match(exportConfig('nginx', cfg), /limit_req_zone/);
  assert.match(exportConfig('envoy', cfg), /envoy\.filters\.http\.local_ratelimit/);
  assert.match(exportConfig('redis-lua', cfg, 'gcra'), /new_tat/);
  assert.match(exportConfig('redis-lua', cfg, 'token-bucket'), /HMSET/);
  assert.match(exportConfig('typescript', cfg), /export function checkRateLimit/);
  assert.throws(() => exportConfig('unknown', cfg), /Unknown export format/);
});

test('CLI commands execute cleanly with text and --json modes', () => {
  const help = execFileSync(process.execPath, [CLI, 'help'], { encoding: 'utf8' });
  assert.match(help, /ratelab — Interactive Rate Limiter/);

  const simJson = execFileSync(
    process.execPath,
    [CLI, 'sim', '--algorithm', 'gcra', '--traffic', 'steady', '--duration', '2000', '--json'],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(simJson);
  assert.equal(parsed.algorithm, 'gcra');
  assert.ok(parsed.metrics.allowed > 0);

  const cmpText = execFileSync(
    process.execPath,
    [CLI, 'compare', '--traffic', 'boundary-attack', '--duration', '3000', '--no-color'],
    { encoding: 'utf8' }
  );
  assert.match(cmpText, /Algorithm Benchmark Comparison/);
  assert.match(cmpText, /GCRA/);

  const exported = execFileSync(
    process.execPath,
    [CLI, 'export', '--format', 'nginx', '--rate', '50', '--burst', '100'],
    { encoding: 'utf8' }
  );
  assert.match(exported, /rate=50r\/s/);
});

test('HTTP server serves Web Studio UI and simulation APIs', async () => {
  const { server, url } = await startServer({ port: 0 });
  try {
    const health = await fetch(`${url}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const html = await fetch(`${url}/`).then((r) => r.text());
    assert.match(html, /ratelab/);

    const cmp = await fetch(`${url}/api/compare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pattern: 'flash-crowd', ratePerSec: 20, burst: 20, durationMs: 4000 }),
    }).then((r) => r.json());
    assert.equal(cmp.results.length, 6);

    const cluster = await fetch(`${url}/api/cluster`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes: 3, syncMode: 'atomic', ratePerSec: 20, durationMs: 4000 }),
    }).then((r) => r.json());
    assert.equal(cluster.overAdmissionCount, 0);

    const exported = await fetch(`${url}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'redis-lua', algorithm: 'gcra', ratePerSec: 20, burst: 20 }),
    }).then((r) => r.json());
    assert.match(exported.code, /emission_interval/);

    const missing = await fetch(`${url}/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
