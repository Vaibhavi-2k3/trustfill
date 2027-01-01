import {
  AlertTriangle,
  CheckCircle2,
  CornerDownLeft,
  ListChecks,
  PauseCircle,
  RefreshCw,
} from 'lucide-react';
import type { GraphNodeSummary } from '../types';

const ORDERED_NODES = [
  'parse_questions',
  'retrieve_evidence',
  'rewrite_and_retrieve',
  'check_policy_freshness',
  'draft_answer',
  'flag_review_status',
  'human_signoff',
];

const FRIENDLY_LABELS: Record<string, { label: string; desc: string }> = {
  parse_questions: { label: 'Read Questions', desc: 'Splits your spreadsheet into individual questions' },
  retrieve_evidence: { label: 'Search Docs', desc: 'Finds relevant passages in your company files' },
  rewrite_and_retrieve: { label: 'Double-Check', desc: 'Rephrases and searches again if unsure' },
  check_policy_freshness: { label: 'Spot Changes', desc: 'Catches outdated past answers & missing info' },
  draft_answer: { label: 'Write Answers', desc: 'Drafts clear replies backed by your sources' },
  flag_review_status: { label: 'Sort Risks', desc: 'Groups answers into ready vs. needs review' },
  human_signoff: { label: 'Your Approval', desc: 'Waits for your sign-off before downloading' },
};

function friendlyMetric(key: string, val: number | string): string {
  const labels: Record<string, string> = {
    total: 'questions',
    compound: 'multi-part',
    indexedChunks: 'sections',
    weakMatches: 'double-checked',
    retriedRows: 'retried',
    conflicts: 'changed',
    stale: 'old',
    missing: 'missing',
    drafted: 'drafted',
    llmCalls: 'AI written',
    autoReady: 'ready',
    attention: 'to review',
    pending: 'waiting',
    flagged: 'flagged',
    approved: 'approved',
  };
  return `${val} ${labels[key] || key}`;
}

function nodeStyle(status: GraphNodeSummary['status']) {
  switch (status) {
    case 'completed':
      return {
        card: 'border-emerald-200/90 bg-gradient-to-b from-white to-emerald-50/40',
        step: 'bg-emerald-600 text-white',
        icon: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />,
        line: 'bg-emerald-300',
      };
    case 'paused':
      return {
        card: 'border-indigo-400 bg-gradient-to-b from-indigo-50/80 to-white animate-pulse-ring',
        step: 'bg-indigo-600 text-white',
        icon: <PauseCircle className="h-3.5 w-3.5 text-indigo-600 shrink-0" />,
        line: 'bg-indigo-300',
      };
    case 'flagged':
      return {
        card: 'border-amber-300/90 bg-gradient-to-b from-white to-amber-50/50',
        step: 'bg-amber-500 text-white',
        icon: <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />,
        line: 'bg-amber-300',
      };
    case 'running':
      return {
        card: 'border-sky-300 bg-sky-50/60',
        step: 'bg-sky-600 text-white',
        icon: <RefreshCw className="h-3.5 w-3.5 text-sky-600 animate-spin shrink-0" />,
        line: 'bg-sky-300',
      };
    default:
      return {
        card: 'border-slate-200 bg-slate-50/60',
        step: 'bg-slate-200 text-slate-600',
        icon: <CheckCircle2 className="h-3.5 w-3.5 text-slate-300 shrink-0" />,
        line: 'bg-slate-200',
      };
  }
}

export function GraphVisualizer({ summaries }: { summaries: GraphNodeSummary[] }) {
  const byId = new Map(summaries.map((s) => [s.node, s]));
  const ordered = ORDERED_NODES.map((id) => byId.get(id)).filter(
    (s): s is GraphNodeSummary => Boolean(s)
  );
  const pausedNode = ordered.find((n) => n.status === 'paused');

  return (
    <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white shadow-sm">
            <ListChecks className="h-3.5 w-3.5" />
          </span>
          <div>
            <h3 className="text-xs font-bold tracking-tight text-slate-900">
              How Your Questionnaire Was Checked
            </h3>
            <p className="text-[11px] text-slate-500">
              Every answer is double-checked against your latest company documents before you approve it.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Done
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-500" /> Found Changes
          </span>
          {pausedNode && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-indigo-700 ring-1 ring-indigo-200">
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-600 animate-ping" />
              Waiting for Your Approval
            </span>
          )}
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="flex min-w-max items-stretch gap-0">
          {ordered.map((node, idx) => {
            const st = nodeStyle(node.status);
            const copy = FRIENDLY_LABELS[node.node] || { label: node.label, desc: node.description };
            const isLoop = node.node === 'rewrite_and_retrieve';
            return (
              <div key={node.node} className="flex items-center shrink-0">
                <div
                  className={`flex w-[166px] flex-col justify-between rounded-xl border p-3 transition-all ${st.card} ${
                    isLoop ? 'border-dashed' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold tabular-nums ${st.step}`}
                        >
                          {idx + 1}
                        </span>
                        <span className="truncate text-[11px] font-semibold text-slate-900">
                          {copy.label}
                        </span>
                      </div>
                      {st.icon}
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[10px] leading-relaxed text-slate-500">
                      {copy.desc}
                    </p>
                  </div>

                  {node.metrics && (
                    <div className="mt-2.5 flex flex-wrap gap-1 border-t border-slate-100/90 pt-2">
                      {Object.entries(node.metrics).map(([k, v]) => (
                        <span
                          key={k}
                          className="rounded-md bg-white px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600 ring-1 ring-slate-200/80 tabular-nums"
                        >
                          {friendlyMetric(k, v)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {idx < ordered.length - 1 && (
                  <div className="flex w-5 shrink-0 items-center justify-center">
                    <div className={`h-[2px] w-full ${st.line}`} />
                    <div
                      className={`h-0 w-0 border-y-[3.5px] border-l-[5px] border-y-transparent ${
                        node.status === 'completed'
                          ? 'border-l-emerald-400'
                          : node.status === 'flagged'
                          ? 'border-l-amber-400'
                          : 'border-l-slate-300'
                      }`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-2 flex items-center gap-1.5 pl-[186px] text-[10.5px] text-slate-400">
          <CornerDownLeft className="h-3 w-3 text-slate-400" />
          <span>If a good match isn&apos;t found the first time, TrustFill automatically rephrases the question and checks again.</span>
        </div>
      </div>
    </div>
  );
}
