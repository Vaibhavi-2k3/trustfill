import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { parseAnySpreadsheet } from './docParser.js';
import type { WorkflowRun } from './types.js';

export interface ParsedSheet {
  sheetName: string;
  columns: string[];
  questionColumn: string;
  rows: Array<{
    rowIndex: number;
    externalId: string;
    category: string;
    priority: string;
    question: string;
    originalRowData: Record<string, string>;
  }>;
}

function detectColumn(columns: string[], candidates: string[]): string | undefined {
  const lowerCols = columns.map((c) => ({ raw: c, low: c.toLowerCase() }));
  for (const cand of candidates) {
    const exact = lowerCols.find((c) => c.low === cand);
    if (exact) return exact.raw;
  }
  for (const cand of candidates) {
    const partial = lowerCols.find((c) => c.low.includes(cand));
    if (partial) return partial.raw;
  }
  return undefined;
}

export function parseQuestionnaireBuffer(
  buffer: Buffer,
  fileName: string,
  preferredQuestionCol?: string
): ParsedSheet {
  const wb = parseAnySpreadsheet(buffer, fileName);
  const sheetName = wb.SheetNames[0];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], {
    defval: '',
  });

  if (rawRows.length === 0) {
    throw new Error(`No rows found in "${fileName}" (sheet: ${sheetName}).`);
  }

  const columns = Object.keys(rawRows[0]);
  const questionColumn =
    (preferredQuestionCol && columns.includes(preferredQuestionCol)
      ? preferredQuestionCol
      : detectColumn(columns, ['question', 'requirement', 'control', 'prompt', 'query', 'description'])) ||
    columns[0];
  const idColumn = detectColumn(columns, ['id', 'ref', 'num', '#']);
  const categoryColumn = detectColumn(columns, ['category', 'domain', 'section', 'topic', 'group']);
  const priorityColumn = detectColumn(columns, ['priority', 'severity', 'risk', 'importance']);

  const rows = rawRows
    .map((raw, idx) => {
      const originalRowData: Record<string, string> = {};
      for (const col of columns) {
        originalRowData[col] = String(raw[col] ?? '').trim();
      }
      const question = originalRowData[questionColumn] || '';
      return {
        rowIndex: idx + 1,
        externalId: (idColumn && originalRowData[idColumn]) || `Q-${String(idx + 1).padStart(2, '0')}`,
        category: (categoryColumn && originalRowData[categoryColumn]) || 'General',
        priority: (priorityColumn && originalRowData[priorityColumn]) || 'Medium',
        question,
        originalRowData,
      };
    })
    .filter((r) => r.question.length > 0);

  if (rows.length === 0) {
    throw new Error(`No non-empty questions found in column "${questionColumn}".`);
  }

  return { sheetName, columns, questionColumn, rows };
}

export async function buildExportWorkbook(run: WorkflowRun): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TrustFill — LangGraph + RAG RFP Responder';
  wb.created = new Date();

  // Sheet 1: Filled Security Questionnaire
  const ws = wb.addWorksheet('Completed Questionnaire');
  ws.columns = [
    { header: 'ID', key: 'id', width: 10 },
    { header: 'Category', key: 'category', width: 22 },
    { header: 'Priority', key: 'priority', width: 10 },
    { header: 'Question', key: 'question', width: 48 },
    { header: 'Approved Vendor Response', key: 'answer', width: 62 },
    { header: 'Confidence (%)', key: 'confidence', width: 14 },
    { header: 'Review Flag', key: 'flag', width: 15 },
    { header: 'Sign-Off Status', key: 'decision', width: 16 },
    { header: 'Source Citations', key: 'citations', width: 42 },
    { header: 'Policy / Conflict Notes', key: 'notes', width: 40 },
    { header: 'Reviewer', key: 'reviewer', width: 18 },
    { header: 'Reviewer Comment', key: 'reviewerNote', width: 28 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  headerRow.height = 28;

  const flagColors: Record<string, string> = {
    AUTO_READY: 'FFDCFCE7',
    NEEDS_REVIEW: 'FFFEF3C7',
    POLICY_STALE: 'FFFFEDD5',
    CONFLICT: 'FFFEE2E2',
    MISSING_INFO: 'FFE0E7FF',
  };

  for (const r of run.rows) {
    const citationsText = r.citations
      .slice(0, 4)
      .map(
        (c) =>
          `• ${c.docTitle} v${c.version} [${c.section}] (${Math.round(c.score * 100)}%${
            c.isStale ? ', STALE' : ''
          })`
      )
      .join('\n');

    const conflictNotes = [
      ...r.conflicts.map((c) => `⚠ ${c.summary}`),
      ...r.missingTopics.map((m) => `• Missing: ${m}`),
    ].join('\n');

    const row = ws.addRow({
      id: r.externalId,
      category: r.category,
      priority: r.priority,
      question: r.originalQuestion,
      answer: r.finalAnswer || r.draftAnswer,
      confidence: r.confidence,
      flag: r.flag,
      decision: r.decision.toUpperCase(),
      citations: citationsText || 'None',
      notes: conflictNotes || 'No conflicts detected',
      reviewer: r.reviewerName || '—',
      reviewerNote: r.reviewerNote || '',
    });

    row.alignment = { vertical: 'top', wrapText: true };
    row.font = { size: 9.5 };
    const flagCell = row.getCell('flag');
    flagCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: flagColors[r.flag] || 'FFF1F5F9' },
    };
    flagCell.font = { bold: true, size: 9 };
  }

  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = 'A1:L1';

  // Sheet 2: Audit Summary
  const summary = wb.addWorksheet('Audit Summary');
  summary.columns = [
    { header: 'Metric', key: 'metric', width: 32 },
    { header: 'Value', key: 'value', width: 40 },
  ];
  summary.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  summary.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3730A3' } };

  summary.addRows([
    { metric: 'Run ID', value: run.id },
    { metric: 'Source Questionnaire', value: run.fileName },
    { metric: 'Engine Mode', value: run.engineMode },
    { metric: 'Total Questions', value: run.totalQuestions },
    { metric: 'Auto-Ready (High Confidence)', value: run.stats.autoReady },
    { metric: 'Policy Stale Warnings Caught', value: run.stats.policyStale },
    { metric: 'Contradictions Flagged', value: run.stats.conflict },
    { metric: 'Missing Info / Custom Review', value: run.stats.missingInfo },
    { metric: 'Adaptive Retrieval Retry Loops', value: run.stats.retriedLoops },
    { metric: 'Human Approved / Signed Off', value: run.stats.approved },
    { metric: 'Exported At', value: new Date().toISOString() },
  ]);

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
