/**
 * @fileoverview Zero-dependency Node.js HTTP server for the ratelab interactive
 * Web Studio and REST simulation API.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALGORITHM_IDS,
  ALGORITHM_META,
  runSimulation,
  compareAlgorithms,
  simulateAdaptiveConcurrency,
} from '../core/index.js';
import { TRAFFIC_PATTERNS, TRAFFIC_META, generateTraffic } from '../traffic/index.js';
import { SYNC_MODES, simulateCluster } from '../distributed/index.js';
import { EXPORT_FORMATS, exportConfig } from '../exporters/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const WEB_DIR = path.join(ROOT_DIR, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function parseSimParams(body) {
  const ratePerSec = Math.max(1, Math.min(1000, Number(body.ratePerSec ?? 20)));
  const windowMs = Math.max(100, Math.min(60000, Number(body.windowMs ?? 1000)));
  const burst = Math.max(1, Math.min(2000, Number(body.burst ?? Math.round(ratePerSec))));
  const queueCapacity = Math.max(1, Math.min(2000, Number(body.queueCapacity ?? burst)));
  const durationMs = Math.max(1000, Math.min(60000, Number(body.durationMs ?? 10000)));
  const bucketMs = Math.max(50, Math.min(2000, Number(body.bucketMs ?? 250)));
  const seed = Number(body.seed ?? 42);
  const pattern = TRAFFIC_PATTERNS.includes(body.pattern) ? body.pattern : 'flash-crowd';
  const retryMode = ['none', 'immediate', 'exponential'].includes(body.retryMode)
    ? body.retryMode
    : 'none';
  const maxRetries = Math.max(0, Math.min(5, Number(body.maxRetries ?? 2)));

  return {
    config: { ratePerSec, windowMs, burst, queueCapacity },
    durationMs,
    bucketMs,
    seed,
    pattern,
    retryMode,
    maxRetries,
  };
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'ratelab', version: '1.0.0' });
      }

      if (pathname === '/api/meta' && req.method === 'GET') {
        return sendJson(res, 200, {
          algorithms: ALGORITHM_IDS.map((id) => ALGORITHM_META[id]),
          trafficPatterns: TRAFFIC_PATTERNS.map((id) => TRAFFIC_META[id]),
          syncModes: SYNC_MODES,
          exportFormats: EXPORT_FORMATS,
        });
      }

      if (pathname === '/api/simulate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const params = parseSimParams(body);
        const algorithm = ALGORITHM_IDS.includes(body.algorithm) ? body.algorithm : 'gcra';
        const trace = generateTraffic({
          pattern: params.pattern,
          durationMs: params.durationMs,
          ratePerSec: params.config.ratePerSec,
          windowMs: params.config.windowMs,
          seed: params.seed,
        });
        const result = runSimulation({
          algorithm,
          trace,
          config: params.config,
          durationMs: params.durationMs,
          bucketMs: params.bucketMs,
          retryMode: params.retryMode,
          maxRetries: params.maxRetries,
          seed: params.seed,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/compare' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const params = parseSimParams(body);
        const algorithms =
          Array.isArray(body.algorithms) && body.algorithms.length > 0
            ? body.algorithms.filter((id) => ALGORITHM_IDS.includes(id))
            : ALGORITHM_IDS;
        const trace = generateTraffic({
          pattern: params.pattern,
          durationMs: params.durationMs,
          ratePerSec: params.config.ratePerSec,
          windowMs: params.config.windowMs,
          seed: params.seed,
        });
        const result = compareAlgorithms({
          algorithms,
          trace,
          config: params.config,
          durationMs: params.durationMs,
          bucketMs: params.bucketMs,
          retryMode: params.retryMode,
          maxRetries: params.maxRetries,
          seed: params.seed,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/cluster' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const params = parseSimParams(body);
        const algorithm = ALGORITHM_IDS.includes(body.algorithm) ? body.algorithm : 'gcra';
        const syncMode = SYNC_MODES.includes(body.syncMode) ? body.syncMode : 'async-gossip';
        const nodes = Math.max(1, Math.min(16, Number(body.nodes ?? 4)));
        const replicationLagMs = Math.max(0, Math.min(1000, Number(body.replicationLagMs ?? 60)));
        const clockSkewMs = Math.max(0, Math.min(500, Number(body.clockSkewMs ?? 15)));

        const trace = generateTraffic({
          pattern: params.pattern,
          durationMs: params.durationMs,
          ratePerSec: params.config.ratePerSec,
          windowMs: params.config.windowMs,
          seed: params.seed,
        });
        const result = simulateCluster({
          algorithm,
          trace,
          config: params.config,
          nodes,
          syncMode,
          replicationLagMs,
          clockSkewMs,
          durationMs: params.durationMs,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/adaptive' && req.method === 'GET') {
        const result = simulateAdaptiveConcurrency({
          durationSec: Number(url.searchParams.get('durationSec') ?? 20),
          serviceCapacity: Number(url.searchParams.get('serviceCapacity') ?? 25),
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/export' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const format = EXPORT_FORMATS.includes(body.format) ? body.format : 'redis-lua';
        const algorithm = ALGORITHM_IDS.includes(body.algorithm) ? body.algorithm : 'gcra';
        const params = parseSimParams(body);
        const code = exportConfig(format, params.config, algorithm);
        return sendJson(res, 200, { format, algorithm, code });
      }

      // Static web assets with strict path traversal prevention
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, safeRel);
      if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== path.join(WEB_DIR, 'index.html')) {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
        return fs.createReadStream(fullPath).pipe(res);
      }

      return sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  });
}

export function startServer({ port = 4173, host = '127.0.0.1' } = {}) {
  const server = createServer();
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({ server, port: addr.port, host, url: `http://${host}:${addr.port}` });
    });
  });
}
