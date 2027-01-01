import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCheck,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FileSpreadsheet,
  FileUp,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Play,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, getAuthToken, setAuthToken, type AuthUser } from './api';
import { AuthPage } from './components/AuthPage';
import { DecisionBadge, DocTypeBadge, FlagBadge } from './components/Badges';
import { GraphVisualizer } from './components/GraphVisualizer';
import { OpsPanel } from './components/OpsPanel';
import { ReviewDrawer } from './components/ReviewDrawer';
import type {
  DocumentChunk,
  KnowledgeDoc,
  QuestionnaireRow,
  RetrievalHit,
  ReviewFlag,
  RunSummary,
  SignoffDecision,
  StatusResponse,
  WorkflowRun,
} from './types';

type Tab = 'workbench' | 'upload' | 'kb' | 'ops' | 'settings';
type FilterKey = 'ALL' | ReviewFlag;

const ROW_ACCENT: Record<ReviewFlag, string> = {
  CONFLICT: 'border-l-rose-500',
  POLICY_STALE: 'border-l-orange-500',
  MISSING_INFO: 'border-l-indigo-500',
  NEEDS_REVIEW: 'border-l-amber-400',
  AUTO_READY: 'border-l-emerald-500',
};

const ENGINE_CARDS = [
  { id: 'local', title: 'Built-in (Recommended)', badge: 'No Key Needed', desc: 'Works right away on your computer. Fast, private, and no extra setup.' },
  { id: 'ollama', title: 'Private AI (Ollama)', badge: 'On Your Device', desc: 'Uses your local AI model for smoother wording without sending data online.' },
  { id: 'gemini', title: 'Google Gemini', badge: 'Cloud AI', desc: 'Connect your Gemini key for polished, natural-sounding answers.' },
  { id: 'openai', title: 'OpenAI', badge: 'Cloud AI', desc: 'Connect your OpenAI key for polished answers backed by your docs.' },
  { id: 'auto', title: 'Automatic', badge: 'Smart Pick', desc: 'Automatically uses whichever AI option is connected, or falls back to Built-in.' },
] as const;

export default function App() {
  const [tab, setTab] = useState<Tab>('workbench');
  const [authChecking, setAuthChecking] = useState(true);
  const [activeUser, setActiveUser] = useState<AuthUser | null>(null);
  const [kbCacheHit, setKbCacheHit] = useState<boolean | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [activeRun, setActiveRun] = useState<WorkflowRun | null>(null);
  const [kbDocs, setKbDocs] = useState<KnowledgeDoc[]>([]);
  const [kbChunksCount, setKbChunksCount] = useState(0);

  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  // Workbench state
  const [filter, setFilter] = useState<FilterKey>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [reviewerName, setReviewerName] = useState('Security Lead');
  const [commitToKb, setCommitToKb] = useState(true);

  // Upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<{
    fileName: string;
    sheetName: string;
    columns: string[];
    detectedQuestionColumn: string;
    rowCount: number;
    sampleRows: Array<{ externalId: string; category: string; question: string }>;
  } | null>(null);
  const [selectedQuestionCol, setSelectedQuestionCol] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const kbFileInputRef = useRef<HTMLInputElement>(null);

  // KB Explorer state
  const [kbQuery, setKbQuery] = useState('');
  const [kbHits, setKbHits] = useState<RetrievalHit[] | null>(null);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [activeDocChunks, setActiveDocChunks] = useState<DocumentChunk[]>([]);

  // Settings state
  const [prefMode, setPrefMode] = useState<'auto' | 'gemini' | 'openai' | 'ollama' | 'local'>('local');
  const [geminiKey, setGeminiKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [ollamaModel, setOllamaModel] = useState('llama3.2');

  const notify = useCallback((kind: 'ok' | 'err', msg: string) => {
    setToast({ kind, msg });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refreshAll = useCallback(async () => {
    const [st, rList, kb] = await Promise.all([api.getStatus(), api.listRuns(), api.listKb()]);
    setStatus(st);
    setPrefMode(st.config.preferredMode);
    setOllamaModel(st.config.ollamaModel);
    setRuns(rList.runs);
    setKbDocs(kb.docs);
    setKbChunksCount(kb.totalChunks);
    if (rList.runs.length > 0 && !activeRun) {
      const first = await api.getRun(rList.runs[0].id);
      setActiveRun(first.run);
    }
  }, [activeRun]);

  // Restore saved login session on page load
  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    api
      .me()
      .then((res) => {
        setActiveUser(res.user);
        setReviewerName(res.user.name);
      })
      .catch(() => {
        setAuthToken(null);
        setActiveUser(null);
      })
      .finally(() => setAuthChecking(false));
  }, []);

  // Load workspace data once authenticated
  useEffect(() => {
    if (!activeUser) return;
    refreshAll().catch((e) => notify('err', e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUser]);

  async function handleSignOut() {
    await api.logout().catch(() => {});
    setAuthToken(null);
    setActiveUser(null);
    setActiveRun(null);
    setRuns([]);
    setKbHits(null);
    setTab('workbench');
  }

  async function handleDownloadExcel() {
    if (!activeRun) return;
    try {
      await api.downloadExport(activeRun.id, activeRun.fileName);
      notify('ok', 'Excel file downloaded.');
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Could not download Excel file.');
    }
  }

  async function handleRunSample() {
    setLoading(true);
    try {
      const { run } = await api.runSample();
      setActiveRun(run);
      setFilter('ALL');
      setTab('workbench');
      const rList = await api.listRuns();
      setRuns(rList.runs);
      notify(
        'ok',
        `Done checking ${run.totalQuestions} questions! ${run.stats.conflict} policy change(s) and ${run.stats.missingInfo} missing detail(s) need your review.`
      );
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to run sample questionnaire');
    } finally {
      setLoading(false);
    }
  }

  async function handleSelectUploadFile(file: File | null) {
    setUploadFile(file);
    setPreview(null);
    if (!file) return;
    try {
      const p = await api.previewQuestionnaire(file);
      setPreview(p);
      setSelectedQuestionCol(p.detectedQuestionColumn);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Could not parse spreadsheet');
    }
  }

  async function handleStartUploadRun() {
    if (!uploadFile) return;
    setLoading(true);
    try {
      const { run } = await api.uploadAndRun(uploadFile, selectedQuestionCol);
      setActiveRun(run);
      setUploadFile(null);
      setPreview(null);
      setFilter('ALL');
      setTab('workbench');
      const rList = await api.listRuns();
      setRuns(rList.runs);
      notify('ok', `Workflow completed for ${run.fileName}. Ready for human sign-off.`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Upload run failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveRow(
    rowIndex: number,
    payload: {
      finalAnswer: string;
      decision: SignoffDecision;
      reviewerName: string;
      reviewerNote: string;
    }
  ) {
    if (!activeRun) return;
    try {
      const { run } = await api.updateRow(activeRun.id, rowIndex, payload);
      setActiveRun(run);
      notify('ok', `Saved decision (${payload.decision}) for row #${rowIndex}.`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Could not save decision');
    }
  }

  async function handleApproveAutoReady() {
    if (!activeRun) return;
    const { run } = await api.approveAutoReady(activeRun.id, reviewerName);
    setActiveRun(run);
    notify('ok', 'Bulk-approved all Auto-Ready responses.');
  }

  async function handleFinalize() {
    if (!activeRun) return;
    setLoading(true);
    try {
      const { run } = await api.finalizeRun(activeRun.id, commitToKb);
      setActiveRun(run);
      const [kb, rList] = await Promise.all([api.listKb(), api.listRuns()]);
      setKbDocs(kb.docs);
      setKbChunksCount(kb.totalChunks);
      setRuns(rList.runs);
      notify(
        'ok',
        run.committedToKbCount
          ? `Approved! Saved ${run.committedToKbCount} answer(s) to your company documents for next time.`
          : 'All set! Your Excel download is ready.'
      );
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Finalize failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleKbUpload(file: File | null) {
    if (!file) return;
    try {
      const res = await api.uploadKbFile(file);
      const kb = await api.listKb();
      setKbDocs(kb.docs);
      setKbChunksCount(kb.totalChunks);
      notify('ok', `Indexed ${res.fileName} (${res.chunkCount} total chunks).`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'KB upload failed');
    }
  }

  async function handleKbDelete(fileName: string) {
    try {
      const res = await api.deleteKbFile(fileName);
      const kb = await api.listKb();
      setKbDocs(kb.docs);
      setKbChunksCount(kb.totalChunks);
      if (activeDocId) {
        setActiveDocId(null);
        setActiveDocChunks([]);
      }
      notify('ok', `Removed ${fileName} (${res.chunkCount} chunks remaining).`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Delete failed');
    }
  }

  async function handleKbSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!kbQuery.trim()) {
      setKbHits(null);
      setKbCacheHit(null);
      return;
    }
    const { hits, _cacheHit } = await api.searchKb(kbQuery.trim(), 8);
    setKbHits(hits);
    setKbCacheHit(Boolean(_cacheHit));
  }

  async function handleInspectDoc(docId: string) {
    setActiveDocId(docId);
    const { chunks } = await api.getKbChunks(docId);
    setActiveDocChunks(chunks);
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.updateSettings({
        preferredMode: prefMode,
        ...(geminiKey ? { geminiApiKey: geminiKey } : {}),
        ...(openaiKey ? { openaiApiKey: openaiKey } : {}),
        ollamaModel,
      });
      setGeminiKey('');
      setOpenaiKey('');
      const st = await api.getStatus();
      setStatus(st);
      notify('ok', `Active engine updated: ${res.engine.label}`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to update settings');
    }
  }

  const filteredRows = useMemo(() => {
    if (!activeRun) return [];
    return activeRun.rows.filter((r) => {
      if (filter !== 'ALL' && r.flag !== filter) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        return (
          r.externalId.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.originalQuestion.toLowerCase().includes(q) ||
          (r.finalAnswer || r.draftAnswer).toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activeRun, filter, searchTerm]);

  const selectedPos =
    selectedRowIndex === null
      ? -1
      : filteredRows.findIndex((r) => r.rowIndex === selectedRowIndex);
  const selectedRow: QuestionnaireRow | null =
    selectedPos >= 0 ? filteredRows[selectedPos] : null;

  const reviewedCount = activeRun
    ? activeRun.rows.filter((r) => r.decision !== 'pending').length
    : 0;
  const reviewPct = activeRun && activeRun.totalQuestions > 0
    ? Math.round((reviewedCount / activeRun.totalQuestions) * 100)
    : 0;

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f6f7f9]">
        <div className="flex items-center gap-2.5 text-sm font-medium text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
          Loading TrustFill…
        </div>
      </div>
    );
  }

  if (!activeUser) {
    return (
      <AuthPage
        onAuthenticated={(user) => {
          setActiveUser(user);
          setReviewerName(user.name);
          notify('ok', `Welcome, ${user.name}!`);
        }}
      />
    );
  }

  return (
    <div className="flex min-h-screen bg-[#f6f7f9] text-slate-900">
      {/* Sidebar */}
      <aside className="hidden w-[264px] shrink-0 flex-col border-r border-slate-200/90 bg-white lg:flex">
        {/* Brand */}
        <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-slate-900 via-indigo-900 to-indigo-600 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
            <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-white" />
          </div>
          <div>
            <div className="text-[15px] font-bold tracking-tight text-slate-900">
              TrustFill
            </div>
            <div className="text-[11px] font-medium text-slate-500">
              Security &amp; RFP Automation
            </div>
          </div>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex-1 space-y-5 overflow-y-auto p-3">
          <div>
            <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Workspace
            </div>
            <div className="space-y-0.5">
              {[
                { id: 'workbench' as Tab, label: 'Questionnaires', icon: Layers },
                { id: 'upload' as Tab, label: 'Upload Spreadsheet', icon: FileUp },
                { id: 'kb' as Tab, label: 'Company Documents', icon: BookOpen, badge: kbDocs.length },
              ].map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    className={`group flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-all ${
                      active
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className={`h-4 w-4 ${active ? 'text-indigo-300' : 'text-slate-400 group-hover:text-slate-600'}`} />
                      {item.label}
                    </span>
                    {item.badge !== undefined && (
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                          active ? 'bg-white/15 text-white' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              System
            </div>
            <div className="space-y-0.5">
              {[
                { id: 'ops' as Tab, label: 'Activity & Logs', icon: Activity },
                { id: 'settings' as Tab, label: 'AI Settings', icon: Settings },
              ].map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    className={`group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-all ${
                      active
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-indigo-300' : 'text-slate-400 group-hover:text-slate-600'}`} />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Recent Runs */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-3">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Recent Runs
              </span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">{runs.length}</span>
            </div>
            <div className="space-y-1.5">
              {runs.length === 0 && (
                <p className="px-3 text-xs text-slate-400">No runs yet</p>
              )}
              {runs.slice(0, 6).map((r) => {
                const pct = r.totalQuestions > 0 ? Math.round((r.stats.approved / r.totalQuestions) * 100) : 0;
                const isSelected = activeRun?.id === r.id;
                return (
                  <button
                    key={r.id}
                    onClick={async () => {
                      const res = await api.getRun(r.id);
                      setActiveRun(res.run);
                      setTab('workbench');
                    }}
                    className={`w-full rounded-xl border p-2.5 text-left text-xs transition-all ${
                      isSelected
                        ? 'border-indigo-200 bg-indigo-50/70 text-indigo-950 shadow-sm'
                        : 'border-transparent bg-slate-50/60 text-slate-700 hover:border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] font-semibold">{r.fileName}</span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          r.status === 'completed' ? 'bg-emerald-500' : 'bg-indigo-500'
                        }`}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500 tabular-nums">
                      <span>{r.totalQuestions} Qs</span>
                      <span className={r.status === 'completed' ? 'font-semibold text-emerald-700' : 'font-semibold text-indigo-600'}>
                        {r.status === 'completed' ? 'Signed Off' : `${pct}% reviewed`}
                      </span>
                    </div>
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200/80">
                      <div
                        className={`h-full rounded-full transition-all ${
                          r.status === 'completed' ? 'bg-emerald-500' : 'bg-indigo-500'
                        }`}
                        style={{ width: `${r.status === 'completed' ? 100 : pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </nav>

        {/* Engine Footer */}
        <div className="border-t border-slate-100 bg-slate-50/70 p-3.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-slate-800">
            <Cpu className="h-3.5 w-3.5 text-indigo-600" />
            <span className="truncate">
              {status?.engine.mode === 'local' ? 'Built-in Assistant' : status?.engine.label || 'Loading…'}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 tabular-nums">
            <Database className="h-3 w-3" />
            {kbDocs.length} documents ready ({kbChunksCount} sections)
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/90 bg-white/90 px-5 py-3 backdrop-blur-md sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex lg:hidden items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold">TrustFill</span>
            </div>
            <div>
              <h1 className="text-[15px] font-bold tracking-tight text-slate-900">
                {tab === 'workbench' && 'Security Questionnaire Assistant'}
                {tab === 'upload' && 'Upload a Spreadsheet'}
                {tab === 'kb' && 'Company Documents'}
                {tab === 'ops' && 'Activity & Logs'}
                {tab === 'settings' && 'AI Settings'}
              </h1>
              <p className="text-[11px] text-slate-500">
                Auto-fill questionnaires using your latest company docs, then review and download
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Compact mobile nav */}
            <div className="flex lg:hidden gap-1">
              {(['workbench', 'upload', 'kb', 'ops', 'settings'] as Tab[]).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold capitalize ${
                    tab === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">
                {activeUser.name[0]?.toUpperCase() || 'U'}
              </span>
              <span className="hidden sm:inline max-w-[140px] truncate font-medium text-slate-800" title={activeUser.email}>
                {activeUser.name}
              </span>
              <button
                onClick={() => void handleSignOut()}
                title="Sign out"
                className="ml-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-white hover:text-rose-600"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>

            <button
              onClick={handleRunSample}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-b from-indigo-500 to-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition-all hover:from-indigo-600 hover:to-indigo-700 disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              Try Sample (18 Qs)
            </button>
          </div>
        </header>

        {/* Toast */}
        {toast && (
          <div className="animate-fade-in-up fixed bottom-5 right-5 z-[60] flex max-w-md items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs font-medium shadow-xl">
            {toast.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span className="text-slate-800">{toast.msg}</span>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* WORKBENCH TAB */}
          {tab === 'workbench' && (
            <>
              {!activeRun ? (
                <div className="bg-dot-grid animate-fade-in-up mx-auto max-w-3xl rounded-3xl border border-slate-200/90 bg-white px-8 py-12 text-center shadow-sm">
                  <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
                    Answer security questionnaires in minutes, not days
                  </h2>
                  <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-slate-600">
                    Upload a customer&apos;s Excel questionnaire and TrustFill drafts every answer using your
                    company policies, flags anything outdated or missing, and lets you approve before downloading.
                  </p>

                  {/* Mini visual pipeline */}
                  <div className="mx-auto mt-7 flex flex-wrap items-center justify-center gap-2 text-[11px] font-semibold text-slate-700">
                    {[
                      'Upload Excel',
                      'Match Your Docs',
                      'Flag Changes',
                      'Review & Approve',
                      'Download Finished File',
                    ].map((step, i, arr) => (
                      <div key={step} className="flex items-center gap-2">
                        <span className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 shadow-sm">
                          {step}
                        </span>
                        {i < arr.length - 1 && (
                          <ArrowRight className="h-3.5 w-3.5 text-slate-300" />
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="mt-8 flex flex-wrap justify-center gap-3">
                    <button
                      onClick={handleRunSample}
                      disabled={loading}
                      className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-all hover:bg-indigo-600 disabled:opacity-50"
                    >
                      {loading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4 fill-current" />
                      )}
                      Try with Sample Questionnaire
                    </button>
                    <button
                      onClick={() => setTab('upload')}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                    >
                      <FileSpreadsheet className="h-4 w-4" />
                      Upload My Spreadsheet
                    </button>
                  </div>

                  <div className="mx-auto mt-8 grid max-w-xl grid-cols-3 gap-4 border-t border-slate-100 pt-6 text-left text-xs">
                    {[
                      { title: 'Shows Proof', desc: 'Every answer links back to the exact company document.' },
                      { title: 'Catches Mistakes', desc: 'Spots outdated answers when your policies change.' },
                      { title: 'You Stay in Control', desc: 'Nothing is finalized until you review and approve.' },
                    ].map((v) => (
                      <div key={v.title}>
                        <div className="font-bold text-slate-900">{v.title}</div>
                        <div className="mt-0.5 text-[11px] leading-snug text-slate-500">{v.desc}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="animate-fade-in-up space-y-5">
                  {/* LangGraph Flow Visualizer */}
                  <GraphVisualizer summaries={activeRun.nodeSummaries} />

                  {/* KPI Cards */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
                    {[
                      { label: 'Total Questions', value: activeRun.totalQuestions, cls: 'text-slate-900', bar: 'bg-slate-400', key: 'ALL' as FilterKey },
                      { label: 'Ready to Send', value: activeRun.stats.autoReady, cls: 'text-emerald-700', bar: 'bg-emerald-500', key: 'AUTO_READY' as FilterKey },
                      { label: 'Policy Changed', value: activeRun.stats.conflict, cls: 'text-rose-700', bar: 'bg-rose-500', key: 'CONFLICT' as FilterKey },
                      { label: 'Old Version', value: activeRun.stats.policyStale, cls: 'text-orange-700', bar: 'bg-orange-500', key: 'POLICY_STALE' as FilterKey },
                      { label: 'Info Missing', value: activeRun.stats.missingInfo, cls: 'text-indigo-700', bar: 'bg-indigo-500', key: 'MISSING_INFO' as FilterKey },
                      { label: 'Approved', value: activeRun.stats.approved, cls: 'text-slate-900', bar: 'bg-slate-900', key: 'ALL' as FilterKey },
                    ].map((card) => {
                      const active = filter === card.key && card.key !== 'ALL';
                      return (
                        <button
                          key={card.label}
                          onClick={() => setFilter(card.key)}
                          className={`group overflow-hidden rounded-2xl border bg-white p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${
                            active
                              ? 'border-indigo-400 ring-2 ring-indigo-100'
                              : 'border-slate-200/90 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-medium text-slate-500">{card.label}</span>
                            <span className={`h-2 w-2 rounded-full ${card.bar}`} />
                          </div>
                          <div className={`mt-1.5 text-2xl font-extrabold tracking-tight tabular-nums ${card.cls}`}>
                            {card.value}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Interactive Stacked Distribution Bar */}
                  <div className="rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-sm">
                    <div className="mb-2 flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-700">
                        Review Progress
                      </span>
                      <span className="text-slate-400 tabular-nums">
                        {reviewedCount}/{activeRun.totalQuestions} reviewed ({reviewPct}%)
                      </span>
                    </div>
                    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                      {[
                        { val: activeRun.stats.autoReady, cls: 'bg-emerald-500 hover:bg-emerald-600', key: 'AUTO_READY' as FilterKey, title: 'Auto-Ready' },
                        { val: activeRun.stats.needsReview, cls: 'bg-amber-400 hover:bg-amber-500', key: 'NEEDS_REVIEW' as FilterKey, title: 'Needs Review' },
                        { val: activeRun.stats.policyStale, cls: 'bg-orange-500 hover:bg-orange-600', key: 'POLICY_STALE' as FilterKey, title: 'Policy Stale' },
                        { val: activeRun.stats.missingInfo, cls: 'bg-indigo-500 hover:bg-indigo-600', key: 'MISSING_INFO' as FilterKey, title: 'Missing Info' },
                        { val: activeRun.stats.conflict, cls: 'bg-rose-500 hover:bg-rose-600', key: 'CONFLICT' as FilterKey, title: 'Conflicts' },
                      ].map(
                        (seg) =>
                          seg.val > 0 && (
                            <button
                              key={seg.key}
                              title={`${seg.title}: ${seg.val} (click to filter)`}
                              onClick={() => setFilter(filter === seg.key ? 'ALL' : seg.key)}
                              style={{ width: `${(seg.val / Math.max(1, activeRun.totalQuestions)) * 100}%` }}
                              className={`h-full transition-all ${seg.cls}`}
                            />
                          )
                      )}
                    </div>
                  </div>

                  {/* HITL Banner */}
                  {activeRun.status === 'awaiting_signoff' ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50/90 via-white to-indigo-50/60 px-5 py-3.5 shadow-sm">
                      <div className="flex items-start gap-3">
                        <span className="mt-1 flex h-2.5 w-2.5 shrink-0">
                          <span className="absolute inline-flex h-2.5 w-2.5 animate-ping rounded-full bg-indigo-400 opacity-75" />
                          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-indigo-600" />
                        </span>
                        <div className="text-xs">
                          <div className="font-bold text-indigo-950">
                            Ready for your review
                          </div>
                          <div className="mt-0.5 text-indigo-800/90">
                            Click any row below to edit or approve answers, then finish to download your Excel file.
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={reviewerName}
                          onChange={(e) => setReviewerName(e.target.value)}
                          placeholder="Reviewer name"
                          className="w-36 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                        />
                        <label className="inline-flex items-center gap-1.5 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] font-medium text-indigo-900 ring-1 ring-indigo-100">
                          <input
                            type="checkbox"
                            checked={commitToKb}
                            onChange={(e) => setCommitToKb(e.target.checked)}
                            className="rounded border-indigo-300 text-indigo-600"
                          />
                          Save answers for next time
                        </label>
                        <button
                          onClick={handleApproveAutoReady}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                        >
                          <CheckCheck className="h-3.5 w-3.5" />
                          Approve Ready Answers
                        </button>
                        <button
                          onClick={handleFinalize}
                          disabled={loading}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-600 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve &amp; Finish
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50/90 to-white px-5 py-3.5 text-xs shadow-sm">
                      <div className="flex items-center gap-2 font-semibold text-emerald-900">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        All Approved &amp; Ready
                        {activeRun.committedToKbCount
                          ? ` · ${activeRun.committedToKbCount} answers saved for next time`
                          : ''}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDownloadExcel()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Excel File
                      </button>
                    </div>
                  )}

                  {/* Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['ALL', 'All', activeRun.totalQuestions],
                          ['CONFLICT', 'Policy Changed', activeRun.stats.conflict],
                          ['POLICY_STALE', 'Old Version', activeRun.stats.policyStale],
                          ['MISSING_INFO', 'Info Missing', activeRun.stats.missingInfo],
                          ['NEEDS_REVIEW', 'Needs Check', activeRun.stats.needsReview],
                          ['AUTO_READY', 'Ready', activeRun.stats.autoReady],
                        ] as Array<[FilterKey, string, number]>
                      ).map(([k, lbl, count]) => (
                        <button
                          key={k}
                          onClick={() => setFilter(k)}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition-all ${
                            filter === k
                              ? 'bg-slate-900 text-white shadow-sm'
                              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {lbl}
                          <span
                            className={`rounded-full px-1.5 font-mono text-[10px] tabular-nums ${
                              filter === k ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                        <input
                          type="text"
                          value={searchTerm}
                          onChange={(e) => setSearchTerm(e.target.value)}
                          placeholder="Search questions or answers…"
                          className="w-60 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDownloadExcel()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Excel
                      </button>
                    </div>
                  </div>

                  {/* Table */}
                  <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 bg-slate-50/90 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="px-4 py-3 w-24">#</th>
                            <th className="px-4 py-3 w-72">Question</th>
                            <th className="px-4 py-3">Suggested Answer</th>
                            <th className="px-4 py-3 w-24">Match</th>
                            <th className="px-4 py-3 w-32">Status</th>
                            <th className="px-4 py-3 w-32">Review</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredRows.map((row) => (
                            <tr
                              key={row.rowIndex}
                              onClick={() => setSelectedRowIndex(row.rowIndex)}
                              className={`cursor-pointer border-l-[3px] transition-colors hover:bg-indigo-50/40 ${ROW_ACCENT[row.flag]}`}
                            >
                              <td className="px-4 py-3.5 align-top">
                                <div className="font-mono text-[11px] font-bold text-slate-800">
                                  {row.externalId}
                                </div>
                                <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                                  {row.category}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <div className="font-semibold leading-snug text-slate-900">
                                  {row.originalQuestion}
                                </div>
                                {row.retrievalAttempts > 1 && (
                                  <span className="mt-1 inline-block rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                                    Double-checked
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <p className="line-clamp-3 leading-relaxed text-slate-700">
                                  {row.finalAnswer || row.draftAnswer}
                                </p>
                                {row.conflicts.length > 0 && (
                                  <p className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200/70">
                                    ⚠ {row.conflicts[0].summary}
                                  </p>
                                )}
                                {row.citations.length > 0 && (
                                  <div className="mt-1.5 text-[10px] text-slate-400">
                                    From:{' '}
                                    <span className="font-medium text-slate-600">
                                      {row.citations[0].docTitle} v{row.citations[0].version}
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                                  {row.confidence}%
                                </div>
                                <div className="mt-1.5 h-1.5 w-14 overflow-hidden rounded-full bg-slate-200">
                                  <div
                                    className={`h-full rounded-full ${
                                      row.confidence >= 72
                                        ? 'bg-emerald-500'
                                        : row.confidence >= 50
                                        ? 'bg-amber-500'
                                        : 'bg-rose-500'
                                    }`}
                                    style={{ width: `${row.confidence}%` }}
                                  />
                                </div>
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <FlagBadge flag={row.flag} />
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <DecisionBadge decision={row.decision} />
                              </td>
                            </tr>
                          ))}
                          {filteredRows.length === 0 && (
                            <tr>
                              <td colSpan={6} className="px-4 py-12 text-center text-xs text-slate-400">
                                No questions match the selected filter.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* UPLOAD TAB */}
          {tab === 'upload' && (
            <div className="animate-fade-in-up mx-auto max-w-3xl space-y-5">
              <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-sm">
                <h2 className="text-base font-bold text-slate-900">
                  Upload a Customer Questionnaire
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Drop in an Excel, CSV, PDF, Word (.docx), or text file. TrustFill finds the questions, drafts answers using your company documents, and waits for your approval.
                </p>

                <div
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    const f = e.dataTransfer.files?.[0] || null;
                    void handleSelectUploadFile(f);
                  }}
                  className={`mt-5 cursor-pointer rounded-2xl border-2 border-dashed p-12 text-center transition-all ${
                    dragging
                      ? 'border-indigo-500 bg-indigo-50/70 scale-[1.01]'
                      : 'border-slate-300 bg-slate-50/70 hover:border-indigo-400 hover:bg-indigo-50/30'
                  }`}
                >
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-indigo-600 shadow-sm ring-1 ring-slate-200">
                    <Upload className="h-6 w-6" />
                  </div>
                  <p className="mt-3 text-sm font-bold text-slate-900">
                    {uploadFile ? uploadFile.name : 'Drop your file here, or click to browse'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Max 25 MB · Supports Excel, CSV, TSV, PDF, Word (.docx), and Text
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,.tsv,.pdf,.docx,.txt,.md"
                    className="hidden"
                    onChange={(e) => handleSelectUploadFile(e.target.files?.[0] || null)}
                  />
                </div>

                {preview && (
                  <div className="mt-5 space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs">
                        <span className="font-bold text-slate-900">{preview.fileName}</span>{' '}
                        <span className="text-slate-500">
                          · Sheet: {preview.sheetName} · {preview.rowCount} questions detected
                        </span>
                      </div>
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                        Question column:
                        <select
                          value={selectedQuestionCol}
                          onChange={(e) => setSelectedQuestionCol(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                        >
                          {preview.columns.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white text-xs">
                      <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Preview (first {preview.sampleRows.length} rows)
                      </div>
                      <ul className="divide-y divide-slate-100">
                        {preview.sampleRows.map((r, i) => (
                          <li key={i} className="px-3 py-2.5">
                            <span className="mr-2 font-mono font-bold text-slate-500">
                              {r.externalId}
                            </span>
                            <span className="text-slate-800">{r.question}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      onClick={handleStartUploadRun}
                      disabled={loading}
                      className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-600 disabled:opacity-50"
                    >
                      {loading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4 fill-current" />
                      )}
                      Fill Out {preview.rowCount} Questions
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* KNOWLEDGE BASE TAB */}
          {tab === 'kb' && (
            <div className="animate-fade-in-up space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm">
                <form onSubmit={handleKbSearch} className="flex flex-1 min-w-[260px] gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      value={kbQuery}
                      onChange={(e) => setKbQuery(e.target.value)}
                      placeholder="Search your company documents (e.g., data retention, encryption, backups)…"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-600"
                  >
                    Search Docs
                  </button>
                  {kbHits && (
                    <button
                      type="button"
                      onClick={() => {
                        setKbHits(null);
                        setKbQuery('');
                        setKbCacheHit(null);
                      }}
                      className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      Clear
                    </button>
                  )}
                </form>

                <div>
                  <input
                    ref={kbFileInputRef}
                    type="file"
                    accept=".pdf,.docx,.xlsx,.xls,.csv,.tsv,.md,.txt,.html,.htm,.json,.rtf,.xml"
                    className="hidden"
                    onChange={(e) => handleKbUpload(e.target.files?.[0] || null)}
                  />
                  <button
                    onClick={() => kbFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Add Document
                  </button>
                </div>
                <div className="mt-2 flex w-full flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-[10.5px] text-slate-500">
                  <span className="font-semibold text-slate-600">Supported files:</span>
                  {['PDF', 'Word (.docx)', 'Excel (.xlsx/.xls)', 'CSV / TSV', 'Markdown', 'Text', 'HTML', 'JSON', 'RTF', 'XML'].map((fmt) => (
                    <span key={fmt} className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
                      {fmt}
                    </span>
                  ))}
                </div>
              </div>

              {kbHits && (
                <div className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-700">
                      Matching Passages ({kbHits.length})
                    </h3>
                    {kbCacheHit && (
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                        Instant match
                      </span>
                    )}
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    {kbHits.map((h) => (
                      <div
                        key={h.chunk.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">
                            {h.chunk.metadata.docTitle}{' '}
                            <span className="font-normal text-slate-500">v{h.chunk.metadata.version}</span>
                          </span>
                          <span className="text-[10.5px] font-bold text-indigo-700 tabular-nums">
                            {Math.round(h.score * 100)}% match
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500">
                          <DocTypeBadge docType={h.chunk.metadata.docType} />
                          <span>{h.chunk.metadata.section}</span>
                        </div>
                        <p className="mt-2 line-clamp-4 whitespace-pre-wrap rounded-lg bg-white p-2.5 text-[11px] text-slate-700 ring-1 ring-slate-200/70">
                          {h.chunk.text}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-3">
                <div className="space-y-3 lg:col-span-2">
                  {kbDocs.map((doc) => (
                    <div
                      key={doc.id}
                      onClick={() => handleInspectDoc(doc.id)}
                      className={`cursor-pointer rounded-2xl border bg-white p-4 shadow-sm transition-all hover:border-indigo-300 hover:shadow-md ${
                        activeDocId === doc.id ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200/90'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-slate-900">{doc.title}</h3>
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600">
                              v{doc.version}
                            </span>
                            <DocTypeBadge docType={doc.docType} />
                          </div>
                          <div className="mt-1.5 text-xs text-slate-500">
                            {doc.fileName} · Effective {doc.effectiveDate} · Owner: {doc.owner}
                          </div>
                          {doc.supersedes && (
                            <div className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200/70">
                              Supersedes {doc.supersedes}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-700 tabular-nums">
                            {doc.chunkCount} sections
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleKbDelete(doc.fileName);
                            }}
                            title="Delete document"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Document Preview
                  </h3>
                  {!activeDocId ? (
                    <p className="mt-3 text-xs leading-relaxed text-slate-400">
                      Click any document on the left to read its sections.
                    </p>
                  ) : (
                    <div className="mt-3 max-h-[520px] space-y-2.5 overflow-y-auto pr-1">
                      {activeDocChunks.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-[11px]"
                        >
                          <div className="font-bold text-slate-800">{c.metadata.section}</div>
                          <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-600">
                            {c.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* OPS & AUDIT TAB */}
          {tab === 'ops' && (
            <OpsPanel notify={notify} onRunQueued={() => void refreshAll()} />
          )}

          {/* SETTINGS TAB */}
          {tab === 'settings' && (
            <div className="animate-fade-in-up mx-auto max-w-3xl rounded-2xl border border-slate-200/90 bg-white p-6 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                AI Settings
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Works right away with no API key needed. Optionally connect an AI provider for more natural wording.
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div>
                  <span className="font-bold text-slate-800">Currently using:</span>{' '}
                  <span className="text-slate-600">
                    {status?.engine.mode === 'local' ? 'Built-in Assistant' : status?.engine.model}
                  </span>
                </div>
                <span className="rounded-full bg-indigo-100 px-3 py-0.5 font-semibold text-indigo-800">
                  {status?.engine.mode === 'local' ? 'Ready (No Key Needed)' : status?.engine.label}
                </span>
                {status?.engine.ollamaDetected && (
                  <div className="w-full text-[11px] font-medium text-emerald-700">
                    ✓ Private AI (Ollama) is available on your computer.
                  </div>
                )}
              </div>

              <form onSubmit={handleSaveSettings} className="mt-5 space-y-5 text-xs">
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {ENGINE_CARDS.map((card) => {
                    const selected = prefMode === card.id;
                    return (
                      <button
                        type="button"
                        key={card.id}
                        onClick={() => setPrefMode(card.id)}
                        className={`rounded-xl border p-3.5 text-left transition-all ${
                          selected
                            ? 'border-indigo-500 bg-indigo-50/70 ring-2 ring-indigo-100'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-bold text-slate-900">{card.title}</span>
                        </div>
                        <span className="mt-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-semibold text-slate-600">
                          {card.badge}
                        </span>
                        <p className="mt-1.5 text-[11px] leading-snug text-slate-500">
                          {card.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Lock className="h-3 w-3 text-slate-400" />
                      Google Gemini API Key{' '}
                      {status?.config.hasGeminiKey && (
                        <span className="text-emerald-600">(configured)</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={geminiKey}
                      onChange={(e) => setGeminiKey(e.target.value)}
                      placeholder="Optional — in-memory session only"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                    />
                  </div>
                  <div>
                    <label className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Lock className="h-3 w-3 text-slate-400" />
                      OpenAI API Key{' '}
                      {status?.config.hasOpenAiKey && (
                        <span className="text-emerald-600">(configured)</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={openaiKey}
                      onChange={(e) => setOpenaiKey(e.target.value)}
                      placeholder="Optional — in-memory session only"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="font-semibold text-slate-700">Ollama Model Name</label>
                  <input
                    type="text"
                    value={ollamaModel}
                    onChange={(e) => setOllamaModel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                  />
                </div>

                <button
                  type="submit"
                  className="rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-600"
                >
                  Apply Engine Settings
                </button>
              </form>
            </div>
          )}
        </main>
      </div>

      {/* Review Drawer */}
      <ReviewDrawer
        row={selectedRow}
        reviewerName={reviewerName}
        onClose={() => setSelectedRowIndex(null)}
        hasPrev={selectedPos > 0}
        hasNext={selectedPos >= 0 && selectedPos < filteredRows.length - 1}
        onPrev={() => {
          if (selectedPos > 0) setSelectedRowIndex(filteredRows[selectedPos - 1].rowIndex);
        }}
        onNext={() => {
          if (selectedPos >= 0 && selectedPos < filteredRows.length - 1) {
            setSelectedRowIndex(filteredRows[selectedPos + 1].rowIndex);
          }
        }}
        onSave={handleSaveRow}
      />
    </div>
  );
}
