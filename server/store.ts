import { getDb, withTransaction } from './db.js';
import type { KnowledgeDoc, QuestionnaireRow, WorkflowRun } from './types.js';

function mapRowFromDb(r: Record<string, unknown>): QuestionnaireRow {
  return {
    rowIndex: Number(r.row_index),
    externalId: String(r.external_id),
    category: String(r.category),
    priority: String(r.priority),
    originalQuestion: String(r.original_question),
    subQuestions: JSON.parse(String(r.sub_questions_json || '[]')),
    originalRowData: JSON.parse(String(r.original_row_json || '{}')),
    citations: JSON.parse(String(r.citations_json || '[]')),
    draftAnswer: String(r.draft_answer),
    confidence: Number(r.confidence),
    flag: r.flag as QuestionnaireRow['flag'],
    flagReasons: JSON.parse(String(r.flag_reasons_json || '[]')),
    conflicts: JSON.parse(String(r.conflicts_json || '[]')),
    missingTopics: JSON.parse(String(r.missing_topics_json || '[]')),
    retrievalAttempts: Number(r.retrieval_attempts),
    rewrittenQuery: r.rewritten_query ? String(r.rewritten_query) : undefined,
    trace: JSON.parse(String(r.trace_json || '[]')),
    decision: r.decision as QuestionnaireRow['decision'],
    finalAnswer: String(r.final_answer),
    reviewerName: r.reviewer_name ? String(r.reviewer_name) : undefined,
    reviewerNote: r.reviewer_note ? String(r.reviewer_note) : undefined,
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : undefined,
  };
}

class SqlRunStore {
  public save(run: WorkflowRun, options?: { idempotencyKey?: string; createdBy?: string }): WorkflowRun {
    withTransaction((db) => {
      db.prepare(
        `INSERT INTO runs (
          id, thread_id, file_name, sheet_name, question_column, columns_json,
          status, engine_mode, total_questions, stats_json, node_summaries_json,
          idempotency_key, created_by, committed_to_kb_count, exported_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          engine_mode = excluded.engine_mode,
          stats_json = excluded.stats_json,
          node_summaries_json = excluded.node_summaries_json,
          committed_to_kb_count = excluded.committed_to_kb_count,
          exported_at = excluded.exported_at,
          updated_at = excluded.updated_at`
      ).run(
        run.id,
        run.threadId,
        run.fileName,
        run.sheetName,
        run.questionColumn,
        JSON.stringify(run.columns),
        run.status,
        run.engineMode,
        run.totalQuestions,
        JSON.stringify(run.stats),
        JSON.stringify(run.nodeSummaries),
        options?.idempotencyKey || null,
        options?.createdBy || null,
        run.committedToKbCount ?? null,
        run.exportedAt ?? null,
        run.createdAt,
        run.updatedAt
      );

      const upsertRow = db.prepare(
        `INSERT INTO run_rows (
          run_id, row_index, external_id, category, priority, original_question,
          sub_questions_json, original_row_json, citations_json, draft_answer,
          confidence, flag, flag_reasons_json, conflicts_json, missing_topics_json,
          retrieval_attempts, rewritten_query, trace_json, decision, final_answer,
          reviewer_name, reviewer_note, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, row_index) DO UPDATE SET
          decision = excluded.decision,
          final_answer = excluded.final_answer,
          reviewer_name = excluded.reviewer_name,
          reviewer_note = excluded.reviewer_note,
          reviewed_at = excluded.reviewed_at,
          trace_json = excluded.trace_json`
      );

      for (const row of run.rows) {
        upsertRow.run(
          run.id,
          row.rowIndex,
          row.externalId,
          row.category,
          row.priority,
          row.originalQuestion,
          JSON.stringify(row.subQuestions),
          JSON.stringify(row.originalRowData),
          JSON.stringify(row.citations),
          row.draftAnswer,
          row.confidence,
          row.flag,
          JSON.stringify(row.flagReasons),
          JSON.stringify(row.conflicts),
          JSON.stringify(row.missingTopics),
          row.retrievalAttempts,
          row.rewrittenQuery ?? null,
          JSON.stringify(row.trace),
          row.decision,
          row.finalAnswer,
          row.reviewerName ?? null,
          row.reviewerNote ?? null,
          row.reviewedAt ?? null
        );
      }
    });
    return run;
  }

  public get(id: string): WorkflowRun | undefined {
    const db = getDb();
    const r = db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return undefined;
    const rows = (
      db
        .prepare('SELECT * FROM run_rows WHERE run_id = ? ORDER BY row_index ASC')
        .all(id) as unknown as Array<Record<string, unknown>>
    ).map(mapRowFromDb);

    return {
      id: String(r.id),
      threadId: String(r.thread_id),
      fileName: String(r.file_name),
      sheetName: String(r.sheet_name),
      questionColumn: String(r.question_column),
      columns: JSON.parse(String(r.columns_json || '[]')),
      status: r.status as WorkflowRun['status'],
      engineMode: String(r.engine_mode),
      totalQuestions: Number(r.total_questions),
      stats: JSON.parse(String(r.stats_json)),
      nodeSummaries: JSON.parse(String(r.node_summaries_json)),
      rows,
      committedToKbCount: r.committed_to_kb_count !== null ? Number(r.committed_to_kb_count) : undefined,
      exportedAt: r.exported_at ? String(r.exported_at) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  public list(): WorkflowRun[] {
    const ids = getDb()
      .prepare('SELECT id FROM runs ORDER BY created_at DESC LIMIT 50')
      .all() as unknown as Array<{ id: string }>;
    return ids.map((x) => this.get(x.id)).filter((r): r is WorkflowRun => Boolean(r));
  }

  public delete(id: string): boolean {
    const res = getDb().prepare('DELETE FROM runs WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public syncKbDocs(docs: KnowledgeDoc[]): void {
    withTransaction((db) => {
      db.prepare('DELETE FROM kb_documents').run();
      const ins = db.prepare(
        `INSERT INTO kb_documents (id, file_name, title, doc_type, version, effective_date, status, supersedes, owner, chunk_count, size_bytes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const d of docs) {
        ins.run(
          d.id,
          d.fileName,
          d.title,
          d.docType,
          d.version,
          d.effectiveDate,
          d.status,
          d.supersedes ?? null,
          d.owner,
          d.chunkCount,
          d.sizeBytes,
          d.updatedAt
        );
      }
    });
  }
}

export const runStore = new SqlRunStore();
