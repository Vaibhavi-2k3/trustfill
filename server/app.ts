import cors from 'cors';
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import multer from 'multer';
import path from 'node:path';
import {
  extractDocumentSections,
  isSupportedKbFile,
  isSupportedSpreadsheetFile,
  parseQuestionsFromDocument,
  SUPPORTED_KB_EXTENSIONS,
} from './docParser.js';
import { cache } from './cache.js';
import { getDb } from './db.js';
import { getConfig, KB_DIR, ROOT_DIR, SAMPLE_DIR, updateConfig } from './env.js';
import { AppError, AuthError, ConflictError, NotFoundError, ValidationError } from './errors.js';
import { buildExportWorkbook, parseQuestionnaireBuffer } from './excel.js';
import { buildStats, resumeSignoffRun, startQuestionnaireRun } from './graph.js';
import { detectEngineStatus } from './llm.js';
import { logger } from './logger.js';
import { metrics } from './metrics.js';
import { jobQueue } from './queue.js';
import { ragIndex } from './rag.js';
import {
  hashPassword,
  optionalAuth,
  requireAuth,
  requireRoles,
  signJwt,
  validateEmail,
  validatePasswordPolicy,
  verifyPassword,
  type UserRole,
} from './security.js';
import { runStore } from './store.js';
import type { SignoffDecision } from './types.js';

export function registerQueueHandlers(): void {
  jobQueue.registerDefaultWebhookHandler();
  jobQueue.register('rfp.process_sample', async (payload) => {
    const samplePath = path.join(SAMPLE_DIR, 'enterprise_security_questionnaire.xlsx');
    const buffer = fs.readFileSync(samplePath);
    const parsed = parseQuestionnaireBuffer(buffer, 'enterprise_security_questionnaire.xlsx');
    const run = await startQuestionnaireRun({
      fileName: 'enterprise_security_questionnaire.xlsx',
      sheetName: parsed.sheetName,
      questionColumn: parsed.questionColumn,
      columns: parsed.columns,
      rawRows: parsed.rows,
    });
    runStore.save(run, { createdBy: String(payload.actor || 'system') });
    metrics.runsStarted++;
    jobQueue.recordAudit('run.completed_async', String(payload.actor || 'worker'), 'run', run.id, {
      totalQuestions: run.totalQuestions,
      conflicts: run.stats.conflict,
      missingInfo: run.stats.missingInfo,
    });
    jobQueue.dispatchWebhooks('run.awaiting_signoff', { runId: run.id, fileName: run.fileName, stats: run.stats });
  });
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  // Correlation ID + structured JSON logging + latency metrics
  app.use((req, res, next) => {
    const reqId = (req.headers['x-request-id'] as string) || `req-${crypto.randomUUID().slice(0, 8)}`;
    req.reqId = reqId;
    res.setHeader('x-request-id', reqId);
    const start = performance.now();
    res.on('finish', () => {
      const durationMs = Number((performance.now() - start).toFixed(2));
      const route = req.originalUrl.split('?')[0];
      metrics.recordHttp(res.statusCode, durationMs);
      if (!route.startsWith('/assets/')) {
        logger.info('http.request', { reqId, method: req.method, route, status: res.statusCode, durationMs });
      }
    });
    next();
  });

  // Sync KB index to SQL metadata table on startup (async for PDF/DOCX parsing)
  void ragIndex.reindex().then((initIdx) => {
    runStore.syncKbDocs(ragIndex.getDocs());
    logger.info('rag.indexed', initIdx);
  });

  // Liveness, Readiness & Prometheus Metrics
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'trustfill-api', ts: new Date().toISOString() });
  });

  app.get('/ready', (_req, res) => {
    try {
      getDb().prepare('SELECT 1').get();
      res.json({
        status: 'ready',
        db: 'connected',
        kbChunks: ragIndex.getChunks().length,
        queue: jobQueue.getStats(),
      });
    } catch {
      res.status(503).json({ status: 'not_ready', db: 'error' });
    }
  });

  app.get('/metrics', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; version=0.0.4');
    res.send(metrics.toPrometheus(cache.getStats()));
  });

  // --- Auth & RBAC ---
  app.get('/api/auth/demo-accounts', (_req, res) => {
    const users = getDb()
      .prepare(
        `SELECT id, email, name, role FROM users
         WHERE id IN ('usr-sec', 'usr-se', 'usr-view', 'usr-admin')
         ORDER BY role, name`
      )
      .all();
    res.json({ accounts: users });
  });

  app.post('/api/auth/register', (req, res, next) => {
    try {
      const { name, email, password } = req.body || {};
      const cleanName = String(name || '').trim();
      const cleanEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');

      if (cleanName.length < 2) {
        throw new ValidationError('Please enter your full name (at least 2 characters)');
      }
      if (!validateEmail(cleanEmail)) {
        throw new ValidationError('Please enter a valid email address');
      }
      const pwCheck = validatePasswordPolicy(rawPassword);
      if (!pwCheck.valid) {
        throw new ValidationError(pwCheck.errors[0], { errors: pwCheck.errors, checks: pwCheck.checks });
      }

      const db = getDb();
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
      if (existing) {
        throw new ConflictError('An account with this email already exists. Please sign in instead.');
      }

      const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      // Give newly signed-up business owners full workspace access to manage docs, questionnaires & approvals
      const role: UserRole = 'security_lead';

      db.prepare(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, cleanEmail, hashPassword(rawPassword), cleanName, role, now);

      jobQueue.recordAudit('auth.registered', cleanEmail, 'user', id, { name: cleanName, role });

      const user = { id, email: cleanEmail, name: cleanName, role };
      const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role });
      res.status(201).json({ user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');
      if (!cleanEmail || !rawPassword) {
        throw new ValidationError('Please enter both your email and password');
      }
      if (!validateEmail(cleanEmail)) {
        throw new ValidationError('Please enter a valid email address');
      }
      const row = getDb()
        .prepare('SELECT * FROM users WHERE email = ?')
        .get(cleanEmail) as unknown as Record<string, unknown> | undefined;
      if (!row || !verifyPassword(rawPassword, String(row.password_hash))) {
        throw new AuthError('Incorrect email or password. Please try again.');
      }
      const user = {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        role: row.role as UserRole,
      };
      const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role });
      jobQueue.recordAudit('auth.login', user.email, 'user', user.id, { role: user.role });
      res.json({ user, token });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', optionalAuth, (req, res) => {
    if (req.user) {
      jobQueue.recordAudit('auth.logout', req.user.email, 'user', req.user.sub, {});
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({
      user: {
        id: req.user!.sub,
        email: req.user!.email,
        name: req.user!.name,
        role: req.user!.role,
      },
    });
  });

  // Protect all workspace API endpoints below with JWT authentication
  app.use('/api', requireAuth);

  // --- Health & Engine Status ---
  app.get('/api/status', async (_req, res) => {
    const engine = await detectEngineStatus();
    const cfg = getConfig();
    res.json({
      ok: true,
      engine,
      kb: {
        docCount: ragIndex.getDocs().length,
        chunkCount: ragIndex.getChunks().length,
      },
      runsCount: runStore.list().length,
      sampleAvailable: fs.existsSync(path.join(SAMPLE_DIR, 'enterprise_security_questionnaire.xlsx')),
      cache: cache.getStats(),
      queue: jobQueue.getStats(),
      config: {
        preferredMode: cfg.preferredMode,
        geminiModel: cfg.geminiModel,
        openaiModel: cfg.openaiModel,
        ollamaBaseUrl: cfg.ollamaBaseUrl,
        ollamaModel: cfg.ollamaModel,
        hasGeminiKey: Boolean(cfg.geminiApiKey),
        hasOpenAiKey: Boolean(cfg.openaiApiKey),
      },
    });
  });

  app.post('/api/settings', optionalAuth, async (req, res) => {
    const { preferredMode, geminiApiKey, geminiModel, openaiApiKey, openaiModel, ollamaBaseUrl, ollamaModel } =
      req.body || {};
    updateConfig({
      ...(preferredMode ? { preferredMode } : {}),
      ...(geminiApiKey !== undefined ? { geminiApiKey } : {}),
      ...(geminiModel ? { geminiModel } : {}),
      ...(openaiApiKey !== undefined ? { openaiApiKey } : {}),
      ...(openaiModel ? { openaiModel } : {}),
      ...(ollamaBaseUrl ? { ollamaBaseUrl } : {}),
      ...(ollamaModel ? { ollamaModel } : {}),
    });
    const engine = await detectEngineStatus();
    res.json({ ok: true, engine });
  });

  // --- Knowledge Base (with TTL Cache + Invalidations + RBAC) ---
  app.get('/api/kb', (_req, res) => {
    res.json({ docs: ragIndex.getDocs(), totalChunks: ragIndex.getChunks().length });
  });

  app.get('/api/kb/:docId/chunks', (req, res) => {
    res.json({ chunks: ragIndex.getChunks(String(req.params.docId)) });
  });

  app.post('/api/kb/search', (req, res, next) => {
    try {
      const { query, topK } = req.body || {};
      if (!query || typeof query !== 'string') throw new ValidationError('query is required');
      const k = Number(topK) || 6;
      const key = `rag:${query.trim().toLowerCase()}:${k}`;
      const cached = cache.get<ReturnType<typeof ragIndex.search>>(key);
      if (cached) {
        res.json({ hits: cached, _cacheHit: true });
        return;
      }
      const hits = ragIndex.search(query, { topK: k });
      cache.set(key, hits, 60);
      res.json({ hits, _cacheHit: false });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/kb/upload',
    optionalAuth,
    (req, res, next) => {
      if (req.user) {
        requireRoles('security_lead', 'admin')(req, res, next);
        return;
      }
      next();
    },
    upload.single('file'),
    async (req, res, next) => {
      try {
        if (!req.file) throw new ValidationError('Please choose a file to upload.');
        const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        if (!isSupportedKbFile(safeName)) {
          throw new ValidationError(
            `Unsupported file type. Supported formats: ${SUPPORTED_KB_EXTENSIONS.join(', ')}`
          );
        }
        // Validate readability before saving non-spreadsheet binary files (catches image-only PDFs)
        if (!/\.(md|txt|csv|tsv|xlsx|xls)$/i.test(safeName)) {
          await extractDocumentSections(req.file.buffer, safeName);
        }
        fs.writeFileSync(path.join(KB_DIR, safeName), req.file.buffer);
        const stats = await ragIndex.reindex();
        runStore.syncKbDocs(ragIndex.getDocs());
        const invalidatedKeys = cache.invalidatePrefix('rag:');
        jobQueue.recordAudit('kb.uploaded', req.user?.email || 'local-user', 'kb', safeName, {
          ...stats,
          invalidatedKeys,
        });
        jobQueue.dispatchWebhooks('kb.updated', { fileName: safeName, action: 'upload', ...stats });
        res.json({ ok: true, fileName: safeName, ...stats, invalidatedKeys });
      } catch (err) {
        next(err instanceof Error && !('statusCode' in err) ? new ValidationError(err.message) : err);
      }
    }
  );

  app.post('/api/kb/reindex', async (_req, res) => {
    const stats = await ragIndex.reindex();
    runStore.syncKbDocs(ragIndex.getDocs());
    cache.invalidatePrefix('rag:');
    res.json({ ok: true, ...stats });
  });

  app.delete(
    '/api/kb/:fileName',
    optionalAuth,
    (req, res, next) => {
      if (req.user) {
        requireRoles('security_lead', 'admin')(req, res, next);
        return;
      }
      next();
    },
    async (req, res, next) => {
      try {
        const safeName = path.basename(String(req.params.fileName));
        const target = path.join(KB_DIR, safeName);
        if (!fs.existsSync(target)) throw new NotFoundError(`File "${safeName}"`);
        fs.unlinkSync(target);
        const stats = await ragIndex.reindex();
        runStore.syncKbDocs(ragIndex.getDocs());
        cache.invalidatePrefix('rag:');
        jobQueue.recordAudit('kb.deleted', req.user?.email || 'local-user', 'kb', safeName, stats);
        res.json({ ok: true, ...stats });
      } catch (err) {
        next(err);
      }
    }
  );

  // --- Workflow Runs ---
  app.get('/api/runs', (_req, res) => {
    const summaries = runStore.list().map((r) => ({
      id: r.id,
      fileName: r.fileName,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      status: r.status,
      engineMode: r.engineMode,
      totalQuestions: r.totalQuestions,
      stats: r.stats,
    }));
    res.json({ runs: summaries });
  });

  app.get('/api/runs/:id', (req, res, next) => {
    const run = runStore.get(String(req.params.id));
    if (!run) {
      next(new NotFoundError('Run'));
      return;
    }
    res.json({ run });
  });

  app.delete('/api/runs/:id', optionalAuth, (req, res) => {
    const ok = runStore.delete(String(req.params.id));
    res.json({ ok });
  });

  app.post('/api/questionnaires/preview', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) throw new ValidationError('No file uploaded');
      const parsed = isSupportedSpreadsheetFile(req.file.originalname)
        ? parseQuestionnaireBuffer(req.file.buffer, req.file.originalname)
        : await parseQuestionsFromDocument(req.file.buffer, req.file.originalname);
      res.json({
        fileName: req.file.originalname,
        sheetName: parsed.sheetName,
        columns: parsed.columns,
        detectedQuestionColumn: parsed.questionColumn,
        rowCount: parsed.rows.length,
        sampleRows: parsed.rows.slice(0, 5),
      });
    } catch (err) {
      next(new ValidationError(err instanceof Error ? err.message : 'Failed to parse file'));
    }
  });

  app.post('/api/runs/upload', optionalAuth, upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) throw new ValidationError('No questionnaire file uploaded');
      const preferredCol = typeof req.body?.questionColumn === 'string' ? req.body.questionColumn : undefined;
      const parsed = isSupportedSpreadsheetFile(req.file.originalname)
        ? parseQuestionnaireBuffer(req.file.buffer, req.file.originalname, preferredCol)
        : await parseQuestionsFromDocument(req.file.buffer, req.file.originalname);
      const run = await startQuestionnaireRun({
        fileName: req.file.originalname,
        sheetName: parsed.sheetName,
        questionColumn: parsed.questionColumn,
        columns: parsed.columns,
        rawRows: parsed.rows,
      });
      runStore.save(run, { createdBy: req.user?.email || 'local-user' });
      metrics.runsStarted++;
      jobQueue.recordAudit('run.created', req.user?.email || 'local-user', 'run', run.id, {
        fileName: run.fileName,
        totalQuestions: run.totalQuestions,
        conflicts: run.stats.conflict,
      });
      jobQueue.dispatchWebhooks('run.awaiting_signoff', { runId: run.id, fileName: run.fileName, stats: run.stats });
      res.status(201).json({ run });
    } catch (err) {
      next(err);
    }
  });

  // Supports both instant sync demo AND ?async=true background job queue demo!
  app.post('/api/runs/sample', optionalAuth, async (req, res, next) => {
    try {
      const samplePath = path.join(SAMPLE_DIR, 'enterprise_security_questionnaire.xlsx');
      if (!fs.existsSync(samplePath)) {
        throw new NotFoundError('Sample questionnaire');
      }
      if (req.query.async === 'true') {
        const jobId = jobQueue.enqueue('rfp.process_sample', {
          actor: req.user?.email || 'local-user',
        });
        jobQueue.recordAudit('run.queued', req.user?.email || 'local-user', 'job', jobId, {
          fileName: 'enterprise_security_questionnaire.xlsx',
        });
        res.status(202).json({ queued: true, jobId });
        return;
      }
      const buffer = fs.readFileSync(samplePath);
      const parsed = parseQuestionnaireBuffer(buffer, 'enterprise_security_questionnaire.xlsx');
      const run = await startQuestionnaireRun({
        fileName: 'enterprise_security_questionnaire.xlsx',
        sheetName: parsed.sheetName,
        questionColumn: parsed.questionColumn,
        columns: parsed.columns,
        rawRows: parsed.rows,
      });
      runStore.save(run, { createdBy: req.user?.email || 'local-user' });
      metrics.runsStarted++;
      jobQueue.recordAudit('run.created', req.user?.email || 'local-user', 'run', run.id, {
        fileName: run.fileName,
        totalQuestions: run.totalQuestions,
        conflicts: run.stats.conflict,
      });
      jobQueue.dispatchWebhooks('run.awaiting_signoff', { runId: run.id, fileName: run.fileName, stats: run.stats });
      res.json({ run });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/runs/:id/rows/:rowIndex', optionalAuth, (req, res, next) => {
    try {
      if (req.user && req.user.role === 'viewer') {
        requireRoles('sales_engineer', 'security_lead', 'admin')(req, res, next);
        return;
      }
      const run = runStore.get(String(req.params.id));
      if (!run) throw new NotFoundError('Run');
      const rowIndex = Number(req.params.rowIndex);
      const { finalAnswer, decision, reviewerName, reviewerNote } = req.body || {};

      const rows = run.rows.map((r) => {
        if (r.rowIndex !== rowIndex) return r;
        const nextAnswer = typeof finalAnswer === 'string' ? finalAnswer : r.finalAnswer;
        const nextDecision: SignoffDecision =
          decision || (nextAnswer !== r.draftAnswer ? 'edited_approved' : 'approved');
        return {
          ...r,
          finalAnswer: nextAnswer,
          decision: nextDecision,
          reviewerName: reviewerName || req.user?.name || r.reviewerName || 'Security Reviewer',
          reviewerNote: typeof reviewerNote === 'string' ? reviewerNote : r.reviewerNote,
          reviewedAt: new Date().toISOString(),
        };
      });

      const updated = { ...run, rows, stats: buildStats(rows), updatedAt: new Date().toISOString() };
      runStore.save(updated);
      jobQueue.recordAudit('row.reviewed', req.user?.email || 'local-user', 'run_row', `${run.id}:${rowIndex}`, {
        decision: decision || 'approved',
      });
      res.json({ run: updated });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/runs/:id/approve-auto-ready', optionalAuth, (req, res, next) => {
    const run = runStore.get(String(req.params.id));
    if (!run) {
      next(new NotFoundError('Run'));
      return;
    }
    const reviewerName = req.body?.reviewerName || req.user?.name || 'Security Reviewer';
    const now = new Date().toISOString();
    const rows = run.rows.map((r) => {
      if (r.flag !== 'AUTO_READY' || r.decision !== 'pending') return r;
      return {
        ...r,
        decision: 'approved' as SignoffDecision,
        finalAnswer: r.finalAnswer || r.draftAnswer,
        reviewerName,
        reviewedAt: now,
      };
    });
    const updated = { ...run, rows, stats: buildStats(rows), updatedAt: now };
    runStore.save(updated);
    jobQueue.recordAudit('run.bulk_approved_auto_ready', req.user?.email || 'local-user', 'run', run.id, {
      approved: updated.stats.approved,
    });
    res.json({ run: updated });
  });

  app.post(
    '/api/runs/:id/finalize',
    optionalAuth,
    (req, res, next) => {
      if (req.user) {
        requireRoles('security_lead', 'admin')(req, res, next);
        return;
      }
      next();
    },
    async (req, res, next) => {
      try {
        const run = runStore.get(String(req.params.id));
        if (!run) throw new NotFoundError('Run');
        const commitToKb = Boolean(req.body?.commitToKb);
        let finalized = await resumeSignoffRun(run);

        if (commitToKb) {
          const approvedRows = finalized.rows.filter(
            (r) =>
              (r.decision === 'approved' || r.decision === 'edited_approved') &&
              (r.finalAnswer || r.draftAnswer).trim().length > 0 &&
              !r.finalAnswer.includes('[INSUFFICIENT EVIDENCE]')
          );
          if (approvedRows.length > 0) {
            const csvEscape = (s: string) => `"${s.replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
            const today = new Date().toISOString().slice(0, 10);
            const header = 'question,answer,category,approved_date,source_policy,policy_version\n';
            const lines = approvedRows.map((r) => {
              const topActive = r.citations.find((c) => c.docType !== 'past_rfp');
              return [
                csvEscape(r.originalQuestion),
                csvEscape(r.finalAnswer || r.draftAnswer),
                csvEscape(r.category),
                csvEscape(today),
                csvEscape(topActive?.docId || 'approved-run'),
                csvEscape(topActive?.version || '1.0'),
              ].join(',');
            });
            const outName = `approved_${finalized.id}_${today}.csv`;
            fs.writeFileSync(path.join(KB_DIR, outName), header + lines.join('\n'), 'utf-8');
            await ragIndex.reindex();
            runStore.syncKbDocs(ragIndex.getDocs());
            cache.invalidatePrefix('rag:');
            finalized = { ...finalized, committedToKbCount: approvedRows.length };
          }
        }

        runStore.save(finalized);
        metrics.runsFinalized++;
        jobQueue.recordAudit('run.finalized', req.user?.email || 'local-user', 'run', finalized.id, {
          approved: finalized.stats.approved,
          committedToKbCount: finalized.committedToKbCount || 0,
        });
        jobQueue.dispatchWebhooks('run.finalized', {
          runId: finalized.id,
          fileName: finalized.fileName,
          approved: finalized.stats.approved,
        });
        res.json({ run: finalized });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get('/api/runs/:id/export', async (req, res, next) => {
    try {
      const run = runStore.get(String(req.params.id));
      if (!run) throw new NotFoundError('Run');
      const buffer = await buildExportWorkbook(run);
      runStore.save({ ...run, exportedAt: new Date().toISOString() });
      jobQueue.recordAudit('run.exported', 'user', 'run', run.id, { fileName: run.fileName });
      const safeBase = path.basename(run.fileName, path.extname(run.fileName)).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safeBase}_completed_cited.xlsx"`);
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  // --- Engineering Ops, Async Queue, Webhooks & Immutable Audit Log ---
  app.get('/api/ops/overview', (_req, res) => {
    res.json({
      metrics: metrics.snapshot(cache.getStats()),
      queueStats: jobQueue.getStats(),
      recentJobs: jobQueue.listJobs(30),
      auditEvents: jobQueue.listAuditEvents(35),
      webhookDeliveries: jobQueue.listDeliveries(20),
      webhookSubscriptions: getDb().prepare('SELECT * FROM webhook_subscriptions ORDER BY name').all(),
      recentLogs: logger.getRecent(30),
    });
  });

  app.post('/api/ops/jobs/:jobId/replay', optionalAuth, async (req, res) => {
    const ok = jobQueue.replayDlqJob(String(req.params.jobId));
    if (ok) await jobQueue.processDueJobs(5);
    res.json({ ok, queueStats: jobQueue.getStats() });
  });

  app.post('/api/ops/jobs/trigger-dlq', optionalAuth, async (req, res) => {
    const jobId = jobQueue.enqueue('webhook.failing_demo', { target: 'crm-partner' }, { maxAttempts: 1 });
    await jobQueue.processDueJobs(5);
    jobQueue.recordAudit('job.simulated_dlq', req.user?.email || 'local-user', 'job', jobId, {});
    res.json({ jobId, queueStats: jobQueue.getStats() });
  });

  app.post('/api/ops/cache/clear', optionalAuth, (_req, res) => {
    cache.clear();
    res.json({ ok: true, cache: cache.getStats() });
  });

  app.post('/api/ops/webhooks', optionalAuth, (req, res, next) => {
    try {
      const { name, targetUrl, eventFilter } = req.body || {};
      if (!name || !targetUrl) throw new ValidationError('name and targetUrl are required');
      const id = `wh-${crypto.randomUUID().slice(0, 8)}`;
      getDb()
        .prepare(
          `INSERT INTO webhook_subscriptions (id, name, target_url, event_filter, is_active, created_at)
           VALUES (?, ?, ?, ?, 1, ?)`
        )
        .run(id, String(name), String(targetUrl), String(eventFilter || '*'), new Date().toISOString());
      res.status(201).json({ id });
    } catch (err) {
      next(err);
    }
  });

  // Serve built frontend in production
  const distDir = path.join(ROOT_DIR, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global error handler
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        details: err.details,
        reqId: req.reqId,
      });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Internal server error';
    logger.error('http.unhandled_error', { reqId: req.reqId, error: msg });
    res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR', reqId: req.reqId });
  });

  return app;
}
