export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  msg: string;
  [key: string]: unknown;
}

const recentLogs: LogEntry[] = [];
const MAX_LOGS = 120;

function emit(level: LogLevel, msg: string, meta?: Record<string, unknown>) {
  const entry: LogEntry = { ts: new Date().toISOString(), level, msg, ...(meta || {}) };
  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOGS) recentLogs.length = MAX_LOGS;
  if (process.env.NODE_ENV === 'test') return;
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => emit('error', msg, meta),
  getRecent: (limit = 40) => recentLogs.slice(0, limit),
};
