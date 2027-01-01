import type {
  DocumentChunk,
  EngineStatus,
  KnowledgeDoc,
  RetrievalHit,
  RunSummary,
  SignoffDecision,
  StatusResponse,
  WorkflowRun,
} from './types';

let authToken: string | null = localStorage.getItem('tf_token');

export function setAuthToken(token: string | null) {
  authToken = token;
  if (token) localStorage.setItem('tf_token', token);
  else localStorage.removeItem('tf_token');
}

export function getAuthToken(): string | null {
  return authToken;
}

function authHeaders(): Record<string, string> {
  return authToken ? { Authorization: `Bearer ${authToken}` } : {};
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Something went wrong (${res.status}). Please try again.`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  demoAccounts: () =>
    fetch('/api/auth/demo-accounts').then((r) => handle<{ accounts: AuthUser[] }>(r)),

  register: (name: string, email: string, password: string) =>
    fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password }),
    }).then((r) => handle<{ user: AuthUser; token: string }>(r)),

  login: (email: string, password: string) =>
    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    }).then((r) => handle<{ user: AuthUser; token: string }>(r)),

  logout: () =>
    fetch('/api/auth/logout', {
      method: 'POST',
      headers: authHeaders(),
    }).then(() => ({ ok: true })),

  me: () =>
    fetch('/api/auth/me', { headers: authHeaders() }).then((r) =>
      handle<{ user: AuthUser }>(r)
    ),

  getStatus: () =>
    fetch('/api/status', { headers: authHeaders() }).then((r) => handle<StatusResponse>(r)),

  updateSettings: (payload: {
    preferredMode?: 'auto' | 'gemini' | 'openai' | 'ollama' | 'local';
    geminiApiKey?: string;
    geminiModel?: string;
    openaiApiKey?: string;
    openaiModel?: string;
    ollamaBaseUrl?: string;
    ollamaModel?: string;
  }) =>
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(payload),
    }).then((r) => handle<{ ok: boolean; engine: EngineStatus }>(r)),

  listKb: () =>
    fetch('/api/kb', { headers: authHeaders() }).then((r) =>
      handle<{ docs: KnowledgeDoc[]; totalChunks: number }>(r)
    ),

  getKbChunks: (docId: string) =>
    fetch(`/api/kb/${encodeURIComponent(docId)}/chunks`, { headers: authHeaders() }).then((r) =>
      handle<{ chunks: DocumentChunk[] }>(r)
    ),

  searchKb: (query: string, topK = 6) =>
    fetch('/api/kb/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ query, topK }),
    }).then((r) => handle<{ hits: RetrievalHit[]; _cacheHit?: boolean }>(r)),

  uploadKbFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return fetch('/api/kb/upload', { method: 'POST', headers: authHeaders(), body: fd }).then((r) =>
      handle<{ ok: boolean; fileName: string; docCount: number; chunkCount: number }>(r)
    );
  },

  deleteKbFile: (fileName: string) =>
    fetch(`/api/kb/${encodeURIComponent(fileName)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    }).then((r) => handle<{ ok: boolean; docCount: number; chunkCount: number }>(r)),

  listRuns: () =>
    fetch('/api/runs', { headers: authHeaders() }).then((r) =>
      handle<{ runs: RunSummary[] }>(r)
    ),

  getRun: (id: string) =>
    fetch(`/api/runs/${id}`, { headers: authHeaders() }).then((r) =>
      handle<{ run: WorkflowRun }>(r)
    ),

  deleteRun: (id: string) =>
    fetch(`/api/runs/${id}`, { method: 'DELETE', headers: authHeaders() }).then((r) =>
      handle<{ ok: boolean }>(r)
    ),

  runSample: () =>
    fetch('/api/runs/sample', { method: 'POST', headers: authHeaders() }).then((r) =>
      handle<{ run: WorkflowRun }>(r)
    ),

  runSampleAsync: () =>
    fetch('/api/runs/sample?async=true', { method: 'POST', headers: authHeaders() }).then((r) =>
      handle<{ queued: boolean; jobId: string }>(r)
    ),

  previewQuestionnaire: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return fetch('/api/questionnaires/preview', {
      method: 'POST',
      headers: authHeaders(),
      body: fd,
    }).then((r) =>
      handle<{
        fileName: string;
        sheetName: string;
        columns: string[];
        detectedQuestionColumn: string;
        rowCount: number;
        sampleRows: Array<{ externalId: string; category: string; question: string }>;
      }>(r)
    );
  },

  uploadAndRun: (file: File, questionColumn?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (questionColumn) fd.append('questionColumn', questionColumn);
    return fetch('/api/runs/upload', { method: 'POST', headers: authHeaders(), body: fd }).then((r) =>
      handle<{ run: WorkflowRun }>(r)
    );
  },

  updateRow: (
    runId: string,
    rowIndex: number,
    payload: {
      finalAnswer?: string;
      decision?: SignoffDecision;
      reviewerName?: string;
      reviewerNote?: string;
    }
  ) =>
    fetch(`/api/runs/${runId}/rows/${rowIndex}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(payload),
    }).then((r) => handle<{ run: WorkflowRun }>(r)),

  approveAutoReady: (runId: string, reviewerName: string) =>
    fetch(`/api/runs/${runId}/approve-auto-ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ reviewerName }),
    }).then((r) => handle<{ run: WorkflowRun }>(r)),

  finalizeRun: (runId: string, commitToKb: boolean) =>
    fetch(`/api/runs/${runId}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ commitToKb }),
    }).then((r) => handle<{ run: WorkflowRun }>(r)),

  opsOverview: () =>
    fetch('/api/ops/overview', { headers: authHeaders() }).then((r) =>
      handle<{
        metrics: {
          uptimeSeconds: number;
          http: { totalRequests: number; errorRequests: number; avgLatencyMs: number; p50LatencyMs: number; p95LatencyMs: number };
          cache: { keys: number; hits: number; misses: number; hitRate: number };
          runs: { started: number; finalized: number };
          jobs: { processed: number; failed: number; dlq: number };
          webhooksSent: number;
        };
        queueStats: Record<string, number>;
        recentJobs: Array<{ id: string; type: string; status: string; attempts: number; max_attempts: number; last_error: string | null }>;
        auditEvents: Array<{ id: string; event_type: string; actor: string; aggregate_type: string; aggregate_id: string; payload_json: string; created_at: string }>;
        webhookDeliveries: Array<{ id: string; subscription_name: string; event_type: string; signature: string; status: string; http_status: number }>;
        webhookSubscriptions: Array<{ id: string; name: string; target_url: string; event_filter: string }>;
        recentLogs: Array<{ ts: string; level: string; msg: string; [k: string]: unknown }>;
      }>(r)
    ),

  replayJob: (jobId: string) =>
    fetch(`/api/ops/jobs/${jobId}/replay`, { method: 'POST', headers: authHeaders() }).then((r) =>
      handle<{ ok: boolean }>(r)
    ),

  triggerDlq: () =>
    fetch('/api/ops/jobs/trigger-dlq', { method: 'POST', headers: authHeaders() }).then((r) =>
      handle<{ jobId: string }>(r)
    ),

  clearCache: () =>
    fetch('/api/ops/cache/clear', { method: 'POST', headers: authHeaders() }).then((r) =>
      handle<{ ok: boolean }>(r)
    ),

  downloadExport: async (runId: string, sourceFileName: string) => {
    const res = await fetch(`/api/runs/${runId}/export`, { headers: authHeaders() });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || 'Could not download Excel file.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const base = sourceFileName.replace(/\.[^.]+$/, '');
    a.download = `${base}_completed.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
