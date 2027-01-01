import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  RotateCcw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import type { QuestionnaireRow, SignoffDecision } from '../types';
import { DecisionBadge, DocTypeBadge, FlagBadge } from './Badges';

type DrawerTab = 'draft' | 'conflicts' | 'trace';

interface Props {
  row: QuestionnaireRow | null;
  reviewerName: string;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  onSave: (
    rowIndex: number,
    payload: {
      finalAnswer: string;
      decision: SignoffDecision;
      reviewerName: string;
      reviewerNote: string;
    }
  ) => Promise<void>;
}

export function ReviewDrawer({
  row,
  reviewerName,
  onClose,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  onSave,
}: Props) {
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('draft');

  useEffect(() => {
    if (row) {
      setAnswer(row.finalAnswer || row.draftAnswer);
      setNote(row.reviewerNote || '');
      setDrawerTab(row.conflicts.length > 0 ? 'conflicts' : 'draft');
    }
  }, [row]);

  useEffect(() => {
    if (!row) return;
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      if ((e.key === 'ArrowLeft' || e.key === 'k') && hasPrev) onPrev();
      if ((e.key === 'ArrowRight' || e.key === 'j') && hasNext) onNext();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [row, hasPrev, hasNext, onClose, onPrev, onNext]);

  if (!row) return null;

  const isModified = answer.trim() !== row.draftAnswer.trim();
  const conflictCount = row.conflicts.length + row.missingTopics.length;

  async function act(decision: SignoffDecision) {
    if (!row) return;
    setSaving(true);
    try {
      await onSave(row.rowIndex, {
        finalAnswer: answer.trim(),
        decision: decision === 'approved' && isModified ? 'edited_approved' : decision,
        reviewerName: reviewerName || 'Reviewer',
        reviewerNote: note.trim(),
      });
    } finally {
      setSaving(false);
    }
  }

  function handleCopy() {
    navigator.clipboard?.writeText(answer).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const accentBar =
    row.flag === 'CONFLICT'
      ? 'bg-rose-500'
      : row.flag === 'POLICY_STALE'
      ? 'bg-orange-500'
      : row.flag === 'MISSING_INFO'
      ? 'bg-indigo-500'
      : row.flag === 'NEEDS_REVIEW'
      ? 'bg-amber-500'
      : 'bg-emerald-500';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="animate-slide-in-right flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`h-1 w-full ${accentBar}`} />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                {row.externalId}
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                {row.category}
              </span>
              <FlagBadge flag={row.flag} />
              <DecisionBadge decision={row.decision} />
            </div>
            <h2 className="mt-2.5 text-[15px] font-semibold leading-snug text-slate-900">
              {row.originalQuestion}
            </h2>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={onPrev}
              disabled={!hasPrev}
              title="Previous question"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={onNext}
              disabled={!hasNext}
              title="Next question"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              onClick={onClose}
              title="Close"
              className="ml-1 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-3 gap-3 border-b border-slate-100 bg-slate-50/70 px-6 py-3 text-xs">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Match Score
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-1.5 flex-1 max-w-[96px] overflow-hidden rounded-full bg-slate-200">
                <div
                  className={`h-full rounded-full transition-all ${
                    row.confidence >= 72
                      ? 'bg-emerald-500'
                      : row.confidence >= 50
                      ? 'bg-amber-500'
                      : 'bg-rose-500'
                  }`}
                  style={{ width: `${row.confidence}%` }}
                />
              </div>
              <span className="font-bold text-slate-900 tabular-nums">{row.confidence}%</span>
            </div>
          </div>
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Sources Found
            </div>
            <div className="mt-1 font-semibold text-slate-900 tabular-nums">
              {row.citations.length} document{row.citations.length === 1 ? '' : 's'}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Importance
            </div>
            <div className="mt-1 font-semibold text-slate-900">{row.priority}</div>
          </div>
        </div>

        {/* Drawer Sub-Tabs */}
        <div className="flex gap-1 border-b border-slate-200 px-6 pt-2.5 text-xs">
          {(
            [
              { id: 'draft' as DrawerTab, label: 'Answer & Sources', badge: row.citations.length },
              {
                id: 'conflicts' as DrawerTab,
                label: 'What Changed',
                badge: conflictCount,
                alert: conflictCount > 0,
              },
              { id: 'trace' as DrawerTab, label: 'Check History', badge: row.trace.length },
            ]
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setDrawerTab(t.id)}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 font-semibold transition-colors ${
                drawerTab === t.id
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t.label}
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                  t.alert
                    ? 'bg-rose-100 text-rose-700'
                    : drawerTab === t.id
                    ? 'bg-indigo-100 text-indigo-700'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                {t.badge}
              </span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {drawerTab === 'draft' && (
            <>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                    Answer to Send
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {copied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy
                        </>
                      )}
                    </button>
                    {isModified && (
                      <button
                        onClick={() => setAnswer(row.draftAnswer)}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" /> Undo edits
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  rows={5}
                  className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-[13px] leading-relaxed text-slate-900 shadow-inner focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                />
                <label className="mt-3 block text-[11px] font-semibold text-slate-600">
                  Add a note for your team <span className="font-normal text-slate-400">(optional, saved in Excel)</span>
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g., Double-checked with legal team"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                />
              </div>

              <div>
                <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                  <FileText className="h-3.5 w-3.5 text-slate-400" />
                  Where this answer came from ({row.citations.length})
                </div>
                <div className="space-y-2.5">
                  {row.citations.map((c, idx) => (
                    <div
                      key={`${c.docId}-${idx}`}
                      className={`rounded-xl border p-3.5 text-xs ${
                        c.isStale
                          ? 'border-orange-200 bg-orange-50/40'
                          : 'border-slate-200 bg-slate-50/50'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-900">
                            {c.docTitle} <span className="text-slate-500 font-normal">v{c.version}</span>
                          </span>
                          <DocTypeBadge docType={c.docType} />
                          {c.isStale && (
                            <span className="rounded bg-orange-200 px-1.5 py-0.5 text-[10px] font-bold text-orange-900">
                              OUTDATED
                            </span>
                          )}
                        </div>
                        <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200 tabular-nums">
                          {Math.round(c.score * 100)}% match
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {c.section} · Updated {c.effectiveDate}
                      </div>
                      <p className="mt-2 rounded-lg bg-white p-2.5 text-[11px] leading-relaxed text-slate-700 ring-1 ring-slate-200/70">
                        {c.excerpt}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {drawerTab === 'conflicts' && (
            <div className="space-y-4">
              {conflictCount === 0 && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-6 text-center">
                  <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-600" />
                  <div className="mt-2 text-sm font-semibold text-emerald-900">
                    Everything matches your latest documents
                  </div>
                  <p className="mt-1 text-xs text-emerald-700">
                    No outdated answers or missing details were found for this question.
                  </p>
                </div>
              )}

              {row.conflicts.map((c, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 text-xs"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                    <p className="font-semibold text-rose-950">{c.summary}</p>
                  </div>
                  <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                    <div className="rounded-lg border border-rose-200 bg-white p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-rose-600">
                        Old Answer
                      </div>
                      <div className="mt-0.5 font-semibold text-slate-800">{c.olderSource}</div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                        {c.olderExcerpt}
                      </p>
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-white p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                        Latest Policy (Use This)
                      </div>
                      <div className="mt-0.5 font-semibold text-slate-800">{c.newerSource}</div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                        {c.newerExcerpt}
                      </p>
                    </div>
                  </div>
                </div>
              ))}

              {row.missingTopics.length > 0 && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-indigo-950">
                    <AlertTriangle className="h-4 w-4 text-indigo-600" />
                    Needs input from your team
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-indigo-900">
                    {row.missingTopics.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              <button
                onClick={() => setDrawerTab('draft')}
                className="text-xs font-semibold text-indigo-600 hover:underline"
              >
                &larr; Edit the answer to send
              </button>
            </div>
          )}

          {drawerTab === 'trace' && (
            <div>
              <div className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                Steps taken for this question
              </div>
              <ol className="relative space-y-3 border-l-2 border-indigo-100 pl-5 text-xs">
                {row.trace.map((t, i) => (
                  <li key={i} className="relative rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                    <span className="absolute -left-[25px] top-3.5 h-2.5 w-2.5 rounded-full bg-indigo-500 ring-4 ring-white" />
                    <div className="font-semibold text-slate-900">{t.label}</div>
                    <p className="mt-1 leading-relaxed text-slate-600">{t.detail}</p>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>

        {/* Sticky Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/90 px-6 py-3.5">
          <div className="flex items-center gap-2">
            <button
              onClick={() => act('escalated')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Ask Team
            </button>
            <button
              onClick={() => act('rejected')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5" />
              Needs Rewrite
            </button>
          </div>
          <button
            onClick={() => act(isModified ? 'edited_approved' : 'approved')}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-indigo-600 disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4" />
            {isModified ? 'Save & Approve' : 'Approve Answer'}
          </button>
        </div>
      </div>
    </div>
  );
}
