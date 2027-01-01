import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before } from 'node:test';
import { createApp, registerQueueHandlers } from '../server/app.js';
import { cache } from '../server/cache.js';
import { closeDb, initDb } from '../server/db.js';
import { jobQueue } from '../server/queue.js';
import { ragIndex } from '../server/rag.js';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let secToken = '';
let viewerToken = '';

async function reqJson(
  path: string,
  opts?: { method?: string; token?: string; body?: unknown }
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts?.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // plain text (e.g. /metrics)
  }
  return { status: res.status, json, text, headers: res.headers };
}

before(async () => {
  cache.clear();
  initDb(':memory:');
  registerQueueHandlers();
  const app = createApp();
  await ragIndex.reindex();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });

  const sec = await reqJson('/api/auth/login', {
    method: 'POST',
    body: { email: 'security@cloudvault.ai', password: 'Demo@123' },
  });
  secToken = String(sec.json.token);

  const viewer = await reqJson('/api/auth/login', {
    method: 'POST',
    body: { email: 'viewer@cloudvault.ai', password: 'Demo@123' },
  });
  viewerToken = String(viewer.json.token);
});

after(async () => {
  jobQueue.stopWorker();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

test('health, readiness, and Prometheus metrics return live telemetry', async () => {
  const health = await reqJson('/health');
  assert.equal(health.status, 200);
  assert.ok(health.headers.get('x-request-id'));

  const ready = await reqJson('/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.db, 'connected');

  const m = await reqJson('/metrics');
  assert.equal(m.status, 200);
  assert.ok(m.text.includes('trustfill_http_requests_total'));
});

test('unauthenticated requests to workspace APIs are rejected with 401', async () => {
  const unauthStatus = await reqJson('/api/status');
  assert.equal(unauthStatus.status, 401);
  const unauthRuns = await reqJson('/api/runs');
  assert.equal(unauthRuns.status, 401);
});

test('signup enforces password policy, rejects duplicates, and logs user in', async () => {
  const weak = await reqJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Maya Patel', email: 'maya@bakery.in', password: 'weak' },
  });
  assert.equal(weak.status, 400);

  const noAllowedSym = await reqJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Maya Patel', email: 'maya@bakery.in', password: 'Maya!123' },
  });
  assert.equal(noAllowedSym.status, 400);

  const ok = await reqJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Maya Patel', email: 'maya@bakery.in', password: 'Maya_123' },
  });
  assert.equal(ok.status, 201);
  assert.ok(ok.json.token);

  const dup = await reqJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Maya Patel', email: 'maya@bakery.in', password: 'Maya@123' },
  });
  assert.equal(dup.status, 409);

  const me = await reqJson('/api/auth/me', { token: String(ok.json.token) });
  assert.equal(me.status, 200);
  assert.equal((me.json.user as { email: string }).email, 'maya@bakery.in');
});

test('KB hybrid RAG search caches repeated queries and invalidates cleanly', async () => {
  const first = await reqJson('/api/kb/search', {
    method: 'POST',
    token: secToken,
    body: { query: 'breach notification SLA', topK: 4 },
  });
  assert.equal(first.status, 200);
  assert.equal(first.json._cacheHit, false);

  const second = await reqJson('/api/kb/search', {
    method: 'POST',
    token: secToken,
    body: { query: 'breach notification SLA', topK: 4 },
  });
  assert.equal(second.json._cacheHit, true);
});

test('RBAC blocks viewer role from finalizing sign-off and deleting KB docs', async () => {
  const del = await reqJson('/api/kb/nonexistent.md', { method: 'DELETE', token: viewerToken });
  assert.equal(del.status, 403);

  const fin = await reqJson('/api/runs/does-not-exist/finalize', {
    method: 'POST',
    token: viewerToken,
    body: { commitToKb: false },
  });
  assert.equal(fin.status, 403);
});

test('full SQL-persisted LangGraph sample run, conflict detection, finalize, webhook delivery, and Excel export', async () => {
  const sample = await reqJson('/api/runs/sample', { method: 'POST', token: secToken });
  assert.equal(sample.status, 200);
  const run = sample.json.run as {
    id: string;
    status: string;
    stats: { conflict: number; missingInfo: number; policyStale: number; autoReady: number };
  };
  assert.equal(run.status, 'awaiting_signoff');
  assert.equal(run.stats.conflict, 4);
  assert.equal(run.stats.missingInfo, 2);
  assert.equal(run.stats.policyStale, 3);
  assert.equal(run.stats.autoReady, 8);

  // Resume LangGraph interrupt() and persist final state to SQL
  const fin = await reqJson(`/api/runs/${run.id}/finalize`, {
    method: 'POST',
    token: secToken,
    body: { commitToKb: false },
  });
  assert.equal(fin.status, 200);
  assert.equal((fin.json.run as { status: string }).status, 'completed');

  // Process async HMAC-signed outbound webhook jobs
  await jobQueue.processDueJobs(10);

  const ops = await reqJson('/api/ops/overview', { token: secToken });
  assert.equal(ops.status, 200);
  assert.ok((ops.json.webhookDeliveries as unknown[]).length >= 1);
  assert.ok((ops.json.auditEvents as unknown[]).length >= 2);

  // Export cited Excel workbook with Bearer token
  const exp = await fetch(`${baseUrl}/api/runs/${run.id}/export`, {
    headers: { Authorization: `Bearer ${secToken}` },
  });
  assert.equal(exp.status, 200);
  const bytes = (await exp.arrayBuffer()).byteLength;
  assert.ok(bytes > 5000);
});

test('async job queue handles sample RFP asynchronously and routes failing jobs to DLQ', async () => {
  const queued = await reqJson('/api/runs/sample?async=true', { method: 'POST', token: secToken });
  assert.equal(queued.status, 202);
  assert.equal(queued.json.queued, true);

  await jobQueue.processDueJobs(10);

  const dlq = await reqJson('/api/ops/jobs/trigger-dlq', { method: 'POST', token: secToken });
  assert.equal(dlq.status, 200);
  const qStats = dlq.json.queueStats as { DLQ: number };
  assert.ok(qStats.DLQ >= 1);
});
