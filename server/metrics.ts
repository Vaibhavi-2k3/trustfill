class MetricsRegistry {
  private totalRequests = 0;
  private errorRequests = 0;
  private latencies: number[] = [];
  private readonly maxSamples = 500;
  private readonly startedAt = Date.now();

  public runsStarted = 0;
  public runsFinalized = 0;
  public jobsProcessed = 0;
  public jobsFailed = 0;
  public jobsDlq = 0;
  public webhooksSent = 0;

  public recordHttp(status: number, durationMs: number): void {
    this.totalRequests++;
    if (status >= 400) this.errorRequests++;
    this.latencies.push(durationMs);
    if (this.latencies.length > this.maxSamples) this.latencies.shift();
  }

  public percentile(p: number): number {
    if (this.latencies.length === 0) return 0;
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return Number(sorted[idx].toFixed(2));
  }

  public snapshot(cacheStats: { keys: number; hits: number; misses: number; hitRate: number }) {
    const avg =
      this.latencies.length > 0
        ? Number((this.latencies.reduce((s, n) => s + n, 0) / this.latencies.length).toFixed(2))
        : 0;
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      http: {
        totalRequests: this.totalRequests,
        errorRequests: this.errorRequests,
        avgLatencyMs: avg,
        p50LatencyMs: this.percentile(50),
        p95LatencyMs: this.percentile(95),
      },
      cache: cacheStats,
      runs: { started: this.runsStarted, finalized: this.runsFinalized },
      jobs: { processed: this.jobsProcessed, failed: this.jobsFailed, dlq: this.jobsDlq },
      webhooksSent: this.webhooksSent,
    };
  }

  public toPrometheus(cacheStats: { keys: number; hits: number; misses: number; hitRate: number }): string {
    const s = this.snapshot(cacheStats);
    return [
      '# HELP trustfill_http_requests_total Total HTTP requests',
      '# TYPE trustfill_http_requests_total counter',
      `trustfill_http_requests_total ${s.http.totalRequests}`,
      '# HELP trustfill_http_errors_total Total HTTP 4xx/5xx responses',
      '# TYPE trustfill_http_errors_total counter',
      `trustfill_http_errors_total ${s.http.errorRequests}`,
      '# HELP trustfill_http_latency_p95_ms HTTP p95 latency in ms',
      '# TYPE trustfill_http_latency_p95_ms gauge',
      `trustfill_http_latency_p95_ms ${s.http.p95LatencyMs}`,
      '# HELP trustfill_cache_hits_total Cache hits',
      '# TYPE trustfill_cache_hits_total counter',
      `trustfill_cache_hits_total ${cacheStats.hits}`,
      '# HELP trustfill_cache_misses_total Cache misses',
      '# TYPE trustfill_cache_misses_total counter',
      `trustfill_cache_misses_total ${cacheStats.misses}`,
      '# HELP trustfill_jobs_processed_total Completed async jobs',
      '# TYPE trustfill_jobs_processed_total counter',
      `trustfill_jobs_processed_total ${s.jobs.processed}`,
      '# HELP trustfill_jobs_dlq_total Jobs in dead-letter queue',
      '# TYPE trustfill_jobs_dlq_total counter',
      `trustfill_jobs_dlq_total ${s.jobs.dlq}`,
      '# HELP trustfill_runs_finalized_total Finalized questionnaire runs',
      '# TYPE trustfill_runs_finalized_total counter',
      `trustfill_runs_finalized_total ${s.runs.finalized}`,
    ].join('\n');
  }
}

export const metrics = new MetricsRegistry();
