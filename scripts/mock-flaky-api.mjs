#!/usr/bin/env node
/**
 * Deterministic flaky target for API Sentinel demonstrations.
 *
 * The /flaky endpoint follows a fixed cycle so incidents open and resolve
 * predictably against a monitor configured with failureThreshold=2 and
 * recoveryThreshold=2:
 *
 *   request 1 -> 200 (healthy)
 *   request 2 -> 500 (failure)
 *   request 3 -> hangs past the monitor timeout (failure)
 *   request 4 -> 200 (recovery)
 *   request 5 -> 200 (recovery)
 *   request 6 -> 500 (next incident)
 *   ...repeat...
 *
 * Usage: node scripts/mock-flaky-api.mjs [port]
 */
import http from 'node:http';

const port = Number(process.argv[2] || process.env.FLAKY_API_PORT || 8081);
const requestCounts = new Map();

const CYCLE = ['ok', 'error', 'timeout', 'ok', 'ok', 'error'];

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;
  const startedAt = Date.now();

  res.on('finish', () => {
    console.log(
      `${new Date().toISOString()} ${req.method} ${path} -> ${res.statusCode} (${Date.now() - startedAt}ms)`
    );
  });

  if (path === '/health' || path === '/status/200' || path === '/') {
    writeJson(res, 200, { status: 'ok', service: 'deterministic-flaky-api' });
    return;
  }

  if (path.startsWith('/status/')) {
    const code = Number(path.split('/')[2]);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      writeJson(res, 400, { error: 'Invalid status code' });
      return;
    }
    writeJson(res, code, { status: code });
    return;
  }

  const delayMatch = path.match(/^\/delay\/(\d+(?:\.\d+)?)$/);
  if (delayMatch) {
    const delayMs = Math.min(Number(delayMatch[1]) * 1000, 60_000);
    setTimeout(() => writeJson(res, 200, { delayedMs: delayMs }), delayMs);
    return;
  }

  if (path === '/flaky') {
    const next = (requestCounts.get(path) || 0) + 1;
    requestCounts.set(path, next);
    const action = CYCLE[(next - 1) % CYCLE.length];

    if (action === 'ok') {
      writeJson(res, 200, { cycle: next, action });
      return;
    }

    if (action === 'error') {
      writeJson(res, 500, { cycle: next, action, error: 'synthetic failure' });
      return;
    }

    // Exceed a 2s monitor timeout so the check is classified as `timeout`.
    setTimeout(() => {
      if (!res.writableEnded) {
        writeJson(res, 200, { cycle: next, action });
      }
    }, 8_000);
    return;
  }

  writeJson(res, 404, { error: 'Not found', path });
});

server.listen(port, () => {
  console.log(`Deterministic flaky API listening on http://localhost:${port}`);
  console.log('  GET /flaky     -> cyclic 200/500/timeout outcomes');
  console.log('  GET /status/N  -> fixed status code');
  console.log('  GET /delay/N   -> delayed success (N seconds)');
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down flaky API`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
