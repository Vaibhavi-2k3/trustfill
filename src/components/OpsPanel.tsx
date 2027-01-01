import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Database,
  Gauge,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  Terminal,
  Webhook,
  Zap,
} from 'lucide-react';
import { api } from '../api';

interface Props {
  notify: (kind: 'ok' | 'err', msg: string) => void;
  onRunQueued: () => void;
}

const BADGE: Record<string, { cls: string; label: string }> = {
  COMPLETED: { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', label: 'Done' },
  DELIVERED: { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', label: 'Sent' },
  PENDING: { cls: 'bg-slate-100 text-slate-700 ring-slate-200', label: 'Waiting' },
  FAILED: { cls: 'bg-amber-50 text-amber-700 ring-amber-200', label: 'Retrying' },
  DLQ: { cls: 'bg-rose-50 text-rose-700 ring-rose-200', label: 'Failed' },
};

export function OpsPanel({ notify, onRunQueued }: Props) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.opsOverview>> | null>(null);
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [copiedLogs, setCopiedLogs] = useState(false);

  const load = useCallback(async () => {
    const res = await api.opsOverview();
    setData(res);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) {
    return (
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-2xl border border-slate-200 bg-white" />
        ))}
      </div>
    );
  }

  const filteredLogs = data.recentLogs.filter(
    (l) => logLevel === 'all' || l.level === logLevel
  );

  function copyLogs() {
    navigator.clipboard
      ?.writeText(filteredLogs.map((l) => JSON.stringify(l)).join('\n'))
      .catch(() => {});
    setCopiedLogs(true);
    setTimeout(() => setCopiedLogs(false), 1800);
  }

  return (
    <div className="animate-fade-in-up space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white shadow-sm">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Activity &amp; System Health
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Online ({data.metrics.uptimeSeconds}s)
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              See background tasks, team notifications, who changed what, and recent activity.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            onClick={() =>
              void api
                .runSampleAsync()
                .then(() => {
                  notify('ok', 'Started processing the sample questionnaire in the background!');
                  setTimeout(() => {
                    void load();
                    onRunQueued();
                  }, 1200);
                })
                .catch((e) => notify('err', e.message))
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
          >
            <Play className="h-3.5 w-3.5" /> Run in Background
          </button>
          <button
            onClick={() =>
              void api
                .clearCache()
                .then(() => load())
                .then(() => notify('ok', 'Refreshed saved search memory'))
                .catch((e) => notify('err', e.message))
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Clear Saved Searches
          </button>
          <button
            onClick={() =>
              void api
                .triggerDlq()
                .then(() => load())
                .then(() => notify('ok', 'Simulated a failed alert so you can test retrying it'))
                .catch((e) => notify('err', e.message))
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-rose-700"
          >
            <ShieldAlert className="h-3.5 w-3.5" /> Test Failed Task
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {[
          { label: 'Total Actions', value: data.metrics.http.totalRequests, icon: Server, tint: 'text-slate-700 bg-slate-100' },
          { label: 'Response Speed', value: `${data.metrics.http.p95LatencyMs}ms`, icon: Gauge, tint: 'text-sky-700 bg-sky-50' },
          { label: 'Instant Hits', value: `${data.metrics.cache.hitRate}%`, icon: Zap, tint: 'text-emerald-700 bg-emerald-50' },
          { label: 'Tasks Done', value: data.queueStats.COMPLETED || 0, icon: Database, tint: 'text-indigo-700 bg-indigo-50' },
          { label: 'Needs Retry', value: data.queueStats.DLQ || 0, icon: ShieldAlert, tint: (data.queueStats.DLQ || 0) > 0 ? 'text-rose-700 bg-rose-50' : 'text-slate-500 bg-slate-100' },
          { label: 'Alerts Sent', value: data.metrics.webhooksSent, icon: Webhook, tint: 'text-violet-700 bg-violet-50' },
        ].map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-slate-500">{k.label}</span>
                <span className={`flex h-6 w-6 items-center justify-center rounded-lg ${k.tint}`}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
                {k.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Tasks + Connected Apps */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Background Tasks
          </h3>
          <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1 text-xs">
            {data.recentJobs.map((j) => {
              const b = BADGE[j.status] || BADGE.PENDING;
              return (
                <div key={j.id} className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{j.type.replace('.', ' → ')}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${b.cls}`}>
                      {b.label}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                    Tried {j.attempts} of {j.max_attempts} time{j.max_attempts === 1 ? '' : 's'}
                  </div>
                  {j.last_error && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[10.5px] text-rose-700">
                      <span className="truncate">{j.last_error}</span>
                      {j.status === 'DLQ' && (
                        <button
                          onClick={() => void api.replayJob(j.id).then(() => load())}
                          className="shrink-0 rounded-md bg-white px-2.5 py-0.5 font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200 hover:bg-indigo-50"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {data.recentJobs.length === 0 && (
              <p className="py-8 text-center text-xs text-slate-400">
                No background tasks yet.
              </p>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700">
            <Webhook className="h-3.5 w-3.5 text-indigo-600" />
            Connected App Alerts (Slack &amp; CRM)
          </div>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {data.webhookSubscriptions.map((s) => (
              <span key={s.id} className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-200/70">
                {s.name}
              </span>
            ))}
          </div>
          <div className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1 text-xs">
            {data.webhookDeliveries.map((d) => {
              const b = BADGE[d.status] || BADGE.PENDING;
              return (
                <div key={d.id} className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 truncate">
                      {d.subscription_name} — <span className="text-slate-600 font-normal">{d.event_type}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${b.cls}`}>
                      {b.label}
                    </span>
                  </div>
                </div>
              );
            })}
            {data.webhookDeliveries.length === 0 && (
              <p className="py-8 text-center text-xs text-slate-400">
                No alerts sent yet — complete a questionnaire to notify your team.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Team Activity History */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
          Team Activity History
        </h3>
        <div className="mt-3 max-h-56 space-y-1.5 overflow-y-auto pr-1 text-xs">
          {data.auditEvents.map((e) => (
            <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-3 py-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                <strong className="text-slate-800">{e.event_type.replace(/[._]/g, ' ')}</strong>
                <span className="text-slate-500">by {e.actor}</span>
              </span>
              <span className="text-[11px] text-slate-400 tabular-nums">{e.created_at.slice(11, 19)} UTC</span>
            </div>
          ))}
          {data.auditEvents.length === 0 && (
            <p className="py-6 text-center text-xs text-slate-400">No activity recorded yet.</p>
          )}
        </div>
      </div>

      {/* Technical Logs */}
      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-200">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            Recent System Logs
          </div>
          <div className="flex items-center gap-1.5">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                onClick={() => setLogLevel(lvl)}
                className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase transition-colors ${
                  logLevel === lvl
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                {lvl}
              </button>
            ))}
            <button
              onClick={copyLogs}
              className="ml-1 inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:bg-slate-700"
            >
              {copiedLogs ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copiedLogs ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
        <div className="max-h-48 space-y-1 overflow-y-auto p-4 font-mono text-[10.5px] leading-relaxed text-slate-300">
          {filteredLogs.map((l, i) => (
            <div key={i} className="truncate hover:whitespace-normal hover:bg-slate-900/80 rounded px-1">
              <span
                className={
                  l.level === 'error'
                    ? 'text-rose-400'
                    : l.level === 'warn'
                    ? 'text-amber-300'
                    : 'text-emerald-400'
                }
              >
                [{l.level}]
              </span>{' '}
              {JSON.stringify(l)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
