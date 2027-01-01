import crypto from 'node:crypto';
import { getDb } from './db.js';
import { logger } from './logger.js';
import { metrics } from './metrics.js';
import { signWebhookPayload } from './security.js';

export type JobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'DLQ';

export interface JobRecord {
  id: string;
  type: string;
  payload_json: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

export type JobHandler = (payload: Record<string, unknown>, job: JobRecord) => Promise<void> | void;

export function computeBackoffMs(attempt: number, baseMs = 500): number {
  return Math.min(30_000, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
}

class DurableJobQueue {
  private handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  public register(type: string, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  public recordAudit(
    eventType: string,
    actor: string,
    aggregateType: string,
    aggregateId: string,
    payload: Record<string, unknown>
  ): string {
    const id = `aud-${crypto.randomUUID().slice(0, 12)}`;
    getDb()
      .prepare(
        `INSERT INTO audit_events (id, event_type, actor, aggregate_type, aggregate_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, eventType, actor, aggregateType, aggregateId, JSON.stringify(payload), new Date().toISOString());
    return id;
  }

  public enqueue(
    type: string,
    payload: Record<string, unknown>,
    options?: { maxAttempts?: number; delayMs?: number }
  ): string {
    const id = `job-${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const nextRunAt = new Date(now + (options?.delayMs || 0)).toISOString();
    const maxAttempts = options?.maxAttempts ?? 3;

    getDb()
      .prepare(
        `INSERT INTO job_queue (id, type, payload_json, status, attempts, max_attempts, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, 'PENDING', 0, ?, ?, ?, ?)`
      )
      .run(id, type, JSON.stringify(payload), maxAttempts, nextRunAt, createdAt, createdAt);
    logger.info('job.enqueued', { jobId: id, type, maxAttempts });
    return id;
  }

  public dispatchWebhooks(eventType: string, payload: Record<string, unknown>): number {
    const db = getDb();
    const subs = db
      .prepare(
        `SELECT * FROM webhook_subscriptions WHERE is_active = 1 AND (event_filter = '*' OR event_filter = ?)`
      )
      .all(eventType) as unknown as Array<{ id: string; name: string; target_url: string }>;

    for (const sub of subs) {
      this.enqueue('webhook.deliver', {
        subscriptionId: sub.id,
        subscriptionName: sub.name,
        targetUrl: sub.target_url,
        eventType,
        data: payload,
      });
    }
    return subs.length;
  }

  public async processDueJobs(limit = 10): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let count = 0;

    try {
      const db = getDb();
      const nowIso = new Date().toISOString();
      const due = db
        .prepare(
          `SELECT * FROM job_queue
           WHERE status IN ('PENDING', 'FAILED') AND next_run_at <= ?
           ORDER BY created_at ASC LIMIT ?`
        )
        .all(nowIso, limit) as unknown as JobRecord[];

      for (const job of due) {
        const attempts = job.attempts + 1;
        db.prepare(`UPDATE job_queue SET status = 'RUNNING', attempts = ?, updated_at = ? WHERE id = ?`).run(
          attempts,
          new Date().toISOString(),
          job.id
        );

        try {
          const handler = this.handlers.get(job.type);
          if (!handler) throw new Error(`No handler registered for "${job.type}"`);
          const payload = JSON.parse(job.payload_json) as Record<string, unknown>;
          await handler(payload, job);
          db.prepare(`UPDATE job_queue SET status = 'COMPLETED', last_error = NULL, updated_at = ? WHERE id = ?`).run(
            new Date().toISOString(),
            job.id
          );
          metrics.jobsProcessed++;
          count++;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const exhausted = attempts >= job.max_attempts;
          const nextStatus: JobStatus = exhausted ? 'DLQ' : 'FAILED';
          const nextRunAt = new Date(Date.now() + computeBackoffMs(attempts)).toISOString();
          db.prepare(
            `UPDATE job_queue SET status = ?, last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?`
          ).run(nextStatus, message, nextRunAt, new Date().toISOString(), job.id);

          if (exhausted) {
            metrics.jobsDlq++;
            logger.error('job.dlq', { jobId: job.id, type: job.type, error: message });
          } else {
            metrics.jobsFailed++;
            logger.warn('job.retry_scheduled', { jobId: job.id, type: job.type, attempts, nextRunAt });
          }
          count++;
        }
      }
    } finally {
      this.busy = false;
    }
    return count;
  }

  public replayDlqJob(jobId: string): boolean {
    const res = getDb()
      .prepare(
        `UPDATE job_queue
         SET status = 'PENDING', attempts = 0, last_error = NULL, next_run_at = ?, updated_at = ?
         WHERE id = ? AND status = 'DLQ'`
      )
      .run(new Date().toISOString(), new Date().toISOString(), jobId);
    return Number(res.changes) > 0;
  }

  public registerDefaultWebhookHandler(): void {
    this.register('webhook.deliver', async (payload) => {
      const subscriptionId = String(payload.subscriptionId);
      const targetUrl = String(payload.targetUrl);
      const eventType = String(payload.eventType);
      const bodyStr = JSON.stringify({ eventType, data: payload.data, ts: new Date().toISOString() });
      const signature = signWebhookPayload(bodyStr);

      let status: 'DELIVERED' | 'FAILED' = 'DELIVERED';
      let httpStatus = 200;

      if (!targetUrl.startsWith('simulated://')) {
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-trustfill-signature': signature },
          body: bodyStr,
        });
        httpStatus = res.status;
        if (!res.ok) {
          status = 'FAILED';
          throw new Error(`Webhook HTTP ${res.status}`);
        }
      }

      getDb()
        .prepare(
          `INSERT INTO webhook_deliveries (id, subscription_id, event_type, signature, payload_json, status, http_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(`whd-${crypto.randomUUID().slice(0, 10)}`, subscriptionId, eventType, signature, bodyStr, status, httpStatus, new Date().toISOString());
      metrics.webhooksSent++;
    });

    this.register('webhook.failing_demo', () => {
      throw new Error('Partner CRM returned HTTP 503 Service Unavailable (simulated)');
    });
  }

  public startWorker(intervalMs = 600): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processDueJobs(8);
    }, intervalMs);
    this.timer.unref?.();
    logger.info('queue.worker_started', { intervalMs });
  }

  public stopWorker(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public getStats() {
    const rows = getDb()
      .prepare('SELECT status, COUNT(*) AS count FROM job_queue GROUP BY status')
      .all() as unknown as Array<{ status: JobStatus; count: number }>;
    const counts: Record<JobStatus, number> = { PENDING: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0, DLQ: 0 };
    for (const r of rows) counts[r.status] = Number(r.count);
    return counts;
  }

  public listJobs(limit = 30) {
    return getDb().prepare('SELECT * FROM job_queue ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as JobRecord[];
  }

  public listAuditEvents(limit = 35) {
    return getDb()
      .prepare('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as Array<{
      id: string;
      event_type: string;
      actor: string;
      aggregate_type: string;
      aggregate_id: string;
      payload_json: string;
      created_at: string;
    }>;
  }

  public listDeliveries(limit = 20) {
    return getDb()
      .prepare(
        `SELECT d.*, s.name AS subscription_name
         FROM webhook_deliveries d
         JOIN webhook_subscriptions s ON s.id = d.subscription_id
         ORDER BY d.created_at DESC LIMIT ?`
      )
      .all(limit);
  }
}

export const jobQueue = new DurableJobQueue();
