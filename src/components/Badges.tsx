import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileQuestion,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { DocType, ReviewFlag, SignoffDecision } from '../types';

export function FlagBadge({ flag }: { flag: ReviewFlag }) {
  const styles: Record<ReviewFlag, { cls: string; label: string; icon: JSX.Element }> = {
    AUTO_READY: {
      cls: 'bg-emerald-50/90 text-emerald-700 ring-emerald-200/90',
      label: 'Ready to Send',
      icon: <CheckCircle2 className="h-3 w-3 shrink-0" />,
    },
    NEEDS_REVIEW: {
      cls: 'bg-amber-50/90 text-amber-800 ring-amber-200/90',
      label: 'Needs Check',
      icon: <Clock className="h-3 w-3 shrink-0" />,
    },
    POLICY_STALE: {
      cls: 'bg-orange-50/90 text-orange-800 ring-orange-200/90',
      label: 'Old Version',
      icon: <AlertTriangle className="h-3 w-3 shrink-0" />,
    },
    CONFLICT: {
      cls: 'bg-rose-50/90 text-rose-700 ring-rose-200/90',
      label: 'Policy Changed',
      icon: <ShieldAlert className="h-3 w-3 shrink-0" />,
    },
    MISSING_INFO: {
      cls: 'bg-indigo-50/90 text-indigo-700 ring-indigo-200/90',
      label: 'Info Missing',
      icon: <FileQuestion className="h-3 w-3 shrink-0" />,
    },
  };
  const cfg = styles[flag];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset whitespace-nowrap tracking-tight ${cfg.cls}`}
    >
      {cfg.icon}
      {cfg.label}
    </span>
  );
}

export function DecisionBadge({ decision }: { decision: SignoffDecision }) {
  const map: Record<SignoffDecision, { cls: string; label: string; icon: JSX.Element | null }> = {
    pending: {
      cls: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200/80',
      label: 'To Review',
      icon: <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />,
    },
    approved: {
      cls: 'bg-emerald-600 text-white shadow-sm',
      label: 'Approved',
      icon: <UserCheck className="h-3 w-3" />,
    },
    edited_approved: {
      cls: 'bg-indigo-600 text-white shadow-sm',
      label: 'Edited',
      icon: <UserCheck className="h-3 w-3" />,
    },
    escalated: {
      cls: 'bg-amber-500 text-white shadow-sm',
      label: 'Sent to Team',
      icon: <AlertTriangle className="h-3 w-3" />,
    },
    rejected: {
      cls: 'bg-rose-600 text-white shadow-sm',
      label: 'Needs Rewrite',
      icon: <XCircle className="h-3 w-3" />,
    },
  };
  const cfg = map[decision];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${cfg.cls}`}
    >
      {cfg.icon}
      {cfg.label}
    </span>
  );
}

export function DocTypeBadge({ docType }: { docType: DocType }) {
  const map: Record<DocType, { cls: string; label: string }> = {
    security_policy: { cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200/60', label: 'Security Policy' },
    architecture_doc: { cls: 'bg-sky-50 text-sky-700 ring-sky-200/60', label: 'System Overview' },
    legal_dpa: { cls: 'bg-violet-50 text-violet-700 ring-violet-200/60', label: 'Privacy & Legal' },
    trust_center: { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200/60', label: 'Public FAQ' },
    past_rfp: { cls: 'bg-amber-50 text-amber-800 ring-amber-200/60', label: 'Past Answers' },
    custom: { cls: 'bg-slate-100 text-slate-700 ring-slate-200/60', label: 'Company Doc' },
  };
  const cfg = map[docType] || map.custom;
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}
