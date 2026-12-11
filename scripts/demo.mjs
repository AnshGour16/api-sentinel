#!/usr/bin/env node
/**
 * Live demonstration driver for API Sentinel.
 *
 * Prerequisites:
 *   1. PostgreSQL and Redis reachable via .env
 *   2. Backend running on API_URL (default http://localhost:4000)
 *   3. Deterministic target running: node scripts/mock-flaky-api.mjs
 *
 * The script registers a disposable demo account, creates three monitors, and
 * polls the public API for check/incident/analytics state so you can watch the
 * incident state machine open and resolve in real time.
 *
 * Usage:
 *   node scripts/demo.mjs                 # 4 snapshots, 15s apart
 *   node scripts/demo.mjs --watch         # poll until Ctrl+C
 *   node scripts/demo.mjs --cleanup       # delete demo monitors at the end
 */
const API_URL = process.env.API_URL || 'http://localhost:4000';
const FLAKY_URL = process.env.FLAKY_API_URL || 'http://localhost:8081';
const PASSWORD = 'SentinelDemo2026';
const DEMO_PREFIX = 'Demo ·';

const watch = process.argv.includes('--watch');
const cleanup = process.argv.includes('--cleanup');
const iterationsArg = process.argv.find((arg) => arg.startsWith('--iterations='));
const iterations = watch ? Infinity : Number(iterationsArg?.split('=')[1] || 4);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }

  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && payload.error
        ? `${payload.error.code}: ${payload.error.message}`
        : `HTTP ${response.status}`;
    throw new Error(`${method} ${path} failed -> ${message}`);
  }

  return payload;
}

async function ensureDemoUser() {
  const email = `demo-${Date.now()}@api-sentinel.local`;
  try {
    const created = await api('/api/v1/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, name: 'Demo Operator' },
    });
    return { ...created, email };
  } catch (error) {
    if (!/CONFLICT/.test(error.message)) throw error;
    const loggedIn = await api('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password: PASSWORD },
    });
    return { ...loggedIn, email };
  }
}

async function createMonitor(token, input) {
  const { monitor } = await api('/api/v1/monitors', {
    method: 'POST',
    token,
    body: input,
  });
  console.log(`  + ${monitor.name} (${monitor.id})`);
  return monitor;
}

function formatPercent(value) {
  return value === null || value === undefined ? 'n/a' : `${value.toFixed(2)}%`;
}

function printMonitor(monitor) {
  const state = !monitor.isActive
    ? 'paused'
    : monitor.consecutiveFailures > 0
      ? `failing (${monitor.consecutiveFailures})`
      : 'healthy';
  console.log(
    `  - ${monitor.name}: ${state}, checks=${monitor.consecutiveSuccesses + monitor.consecutiveFailures}, ` +
      `lastCheckedAt=${monitor.lastCheckedAt || 'never'}`
  );
}

async function snapshot(token, demoMonitors) {
  const [{ monitors }, analytics] = await Promise.all([
    api('/api/v1/monitors', { token }),
    api(`/api/v1/monitors/${demoMonitors.flaky.id}/analytics?window=1h`, { token }),
  ]);

  const demoIds = new Set(demoMonitors.all.map((monitor) => monitor.id));
  const relevant = monitors.filter((monitor) => demoIds.has(monitor.id));

  console.log('\n=== Snapshot ===');
  console.log('Monitors:');
  relevant.forEach(printMonitor);

  console.log(
    `Flaky analytics: checks=${analytics.totalChecks}, uptime=${formatPercent(
      analytics.uptimePercentage
    )}, errorRate=${formatPercent(analytics.errorRate)}, p95=${analytics.p95LatencyMs ?? 'n/a'}ms`
  );

  const { incidents } = await api(`/api/v1/monitors/${demoMonitors.flaky.id}/incidents`, {
    token,
  });
  if (incidents.length === 0) {
    console.log('Flaky incidents: none yet');
  } else {
    console.log('Flaky incidents:');
    incidents.slice(0, 3).forEach((incident) => {
      console.log(
        `  - ${incident.status.toUpperCase()} started=${incident.startedAt} ` +
          `resolved=${incident.resolvedAt || 'open'} failures=${incident.failureCount}`
      );
    });
  }
}

async function main() {
  console.log(`API Sentinel demo against ${API_URL}`);
  console.log(`Deterministic target: ${FLAKY_URL}`);

  const health = await fetch(`${API_URL}/health/ready`).then((res) => res.json());
  console.log(`Readiness: ${health.status} (postgres=${health.checks?.postgres?.status}, redis=${health.checks?.redis?.status})`);

  const { token, user } = await ensureDemoUser();
  console.log(`Authenticated as ${user.email}`);

  console.log('\nCreating demo monitors:');
  const healthy = await createMonitor(token, {
    name: `${DEMO_PREFIX} Healthy target`,
    targetUrl: `${FLAKY_URL}/status/200`,
    method: 'GET',
    intervalSeconds: 10,
    timeoutMs: 2000,
    expectedStatusMin: 200,
    expectedStatusMax: 299,
    failureThreshold: 2,
    recoveryThreshold: 2,
  });

  const failing = await createMonitor(token, {
    name: `${DEMO_PREFIX} Always failing target`,
    targetUrl: `${FLAKY_URL}/status/500`,
    method: 'GET',
    intervalSeconds: 10,
    timeoutMs: 2000,
    expectedStatusMin: 200,
    expectedStatusMax: 299,
    failureThreshold: 2,
    recoveryThreshold: 2,
  });

  const flaky = await createMonitor(token, {
    name: `${DEMO_PREFIX} Flaky target (200/500/timeout cycle)`,
    targetUrl: `${FLAKY_URL}/flaky`,
    method: 'GET',
    intervalSeconds: 10,
    timeoutMs: 2000,
    expectedStatusMin: 200,
    expectedStatusMax: 299,
    failureThreshold: 2,
    recoveryThreshold: 2,
  });

  const demoMonitors = { all: [healthy, failing, flaky], flaky };

  try {
    for (let round = 1; round <= iterations; round += 1) {
      await sleep(round === 1 ? 12_000 : 15_000);
      await snapshot(token, demoMonitors);
    }
  } finally {
    if (cleanup) {
      console.log('\nDeleting demo monitors...');
      for (const monitor of demoMonitors.all) {
        await api(`/api/v1/monitors/${monitor.id}`, { method: 'DELETE', token }).catch(
          () => undefined
        );
      }
      console.log('Demo monitors deleted.');
    } else {
      console.log('\nDemo monitors left in place (use --cleanup to remove them).');
    }
  }
}

main().catch((error) => {
  console.error(`\nDemo failed: ${error.message}`);
  console.error(
    'Ensure PostgreSQL, Redis, the backend, and `node scripts/mock-flaky-api.mjs` are running.'
  );
  process.exit(1);
});
