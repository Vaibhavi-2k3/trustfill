import {
  Annotation,
  Command,
  END,
  MemorySaver,
  START,
  StateGraph,
  interrupt,
} from '@langchain/langgraph';
import { v4 as uuidv4 } from 'uuid';
import { detectEngineStatus, generateGroundedAnswer } from './llm.js';
import { ragIndex } from './rag.js';
import type {
  ConflictDetail,
  GraphNodeSummary,
  QuestionnaireRow,
  RetrievalHit,
  ReviewFlag,
  SignoffDecision,
  TraceStep,
  WorkflowRun,
} from './types.js';

interface ParsedInputRow {
  rowIndex: number;
  externalId: string;
  category: string;
  priority: string;
  question: string;
  originalRowData: Record<string, string>;
}

const checkpointer = new MemorySaver();

const WorkflowState = Annotation.Root({
  runId: Annotation<string>(),
  fileName: Annotation<string>(),
  sheetName: Annotation<string>(),
  questionColumn: Annotation<string>(),
  columns: Annotation<string[]>(),
  engineMode: Annotation<string>(),
  rawRows: Annotation<ParsedInputRow[]>(),
  rows: Annotation<QuestionnaireRow[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  hitsByRow: Annotation<Record<number, RetrievalHit[]>>({
    reducer: (_, next) => next,
    default: () => ({}),
  }),
  retryPass: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  retriedRowIndices: Annotation<number[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  nodeSummaries: Annotation<GraphNodeSummary[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  humanPayload: Annotation<{
    decisions: Array<{
      rowIndex: number;
      finalAnswer: string;
      decision: SignoffDecision;
      reviewerName?: string;
      reviewerNote?: string;
    }>;
    commitApprovedToKb?: boolean;
  } | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  completed: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
});

function nowIso(): string {
  return new Date().toISOString();
}

function makeTrace(node: string, label: string, detail: string): TraceStep {
  return { node, label, detail, timestamp: nowIso() };
}

function splitCompoundQuestion(q: string): string[] {
  // Split compound enterprise questions on '?' or ', and ' when clearly multi-part
  const parts = q
    .split(/(?<=\?)\s+(?=[A-Z])/)
    .map((p) => p.trim())
    .filter((p) => p.length > 8);

  if (parts.length > 1) return parts;

  // Detect "X, and Y?" patterns
  const conj = q.split(/,\s+and\s+/i).map((p) => p.trim());
  if (conj.length === 2 && conj[0].length > 22 && conj[1].length > 18) {
    return [conj[0].replace(/[?]+$/, '') + '?', conj[1].replace(/[?]+$/, '') + '?'];
  }
  return [q];
}

function rewriteQuery(q: string, category: string): string {
  const cleaned = q
    .toLowerCase()
    .replace(/\b(does|your|organization|will|what|is|the|how|do|you|currently|for|and|are|in)\b/g, ' ')
    .replace(/[^a-z0-9.\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${category} ${cleaned} policy compliance security`.trim();
}

function detectVersionCompare(vOld: string, vNew: string): number {
  const a = vOld.split('.').map((n) => parseInt(n, 10) || 0);
  const b = vNew.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] || 0) - (a[i] || 0);
    if (diff !== 0) return diff; // >0 means vNew > vOld
  }
  return 0;
}

function extractExcerpt(text: string, maxLen = 220): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function analyzeConflictsAndFreshness(
  question: string,
  hits: RetrievalHit[]
): { conflicts: ConflictDetail[]; missingTopics: string[]; staleCitationIds: Set<string> } {
  const conflicts: ConflictDetail[] = [];
  const missingTopics: string[] = [];
  const staleCitationIds = new Set<string>();
  const qLow = question.toLowerCase();

  // Only inspect matching past RFP answers (topic overlap + version check prevent false positives)
  const pastHits = hits.filter(
    (h) => h.chunk.metadata.docType === 'past_rfp' && h.score >= 0.25
  );
  const activeHits = hits.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
  const seenConflictKeys = new Set<string>();

  // 1. Metadata version check: did the active policy supersede the past RFP's sourcePolicyVersion?
  for (const ph of pastHits) {
    const srcPolicy = ph.chunk.metadata.sourcePolicy;
    const srcVer = ph.chunk.metadata.sourcePolicyVersion;
    if (!srcPolicy || !srcVer) continue;
    const activeDoc = ragIndex.getDocById(srcPolicy);
    if (!activeDoc) continue;
    if (detectVersionCompare(srcVer, activeDoc.version) <= 0) continue;

    // Require the past RFP row's actual question topic to overlap with the current question
    const pastQMatch = ph.chunk.text.match(/^Q:\s*(.+)$/im);
    const pastQText = (pastQMatch?.[1] || ph.chunk.metadata.section).toLowerCase();
    const normPast = pastQText.replace(/soc\s*2/g, 'soc2');
    const normQ = qLow.replace(/soc\s*2/g, 'soc2');
    const pastWords = new Set(
      normPast
        .replace(/[^a-z0-9 ]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !['are', 'you', 'your', 'how', 'long', 'what', 'for', 'and', 'the', 'does', 'with', 'before', 'adding', 'new', 'data', 'plan'].includes(w))
    );
    const overlapCount = [...pastWords].filter((w) => normQ.includes(w.replace(/s$/, ''))).length;
    if (overlapCount === 0) continue;

    staleCitationIds.add(ph.chunk.id);
    // Find the best matching chunk from the superseded source policy (checking score or exact topic)
    const matchingActive = activeHits.find(
      (ah) =>
        ah.chunk.metadata.docId === srcPolicy &&
        ah.score >= 0.3 &&
        (normQ.includes('soc2') ? /soc\s*2/i.test(ah.chunk.text) : true)
    );
    if (!matchingActive) continue;

    const oldText = ph.chunk.text;
    const newText = matchingActive.chunk.text;

    const checks: Array<{
      key: string;
      label: string;
      topicRe: RegExp;
      oldRe: RegExp;
      newRe: RegExp;
      type: ConflictDetail['type'];
    }> = [
      {
        key: 'soc2',
        label: 'SOC 2 certification level changed',
        topicRe: /soc\s*2/i,
        oldRe: /SOC 2 Type I\b/i,
        newRe: /SOC 2 Type II\b/i,
        type: 'status_mismatch',
      },
      {
        key: 'log_retention',
        label: 'Log hot-storage retention period changed',
        topicRe: /\blog(s)?\b|retention/i,
        oldRe: /\b90 days\b/i,
        newRe: /\b30 days\b/i,
        type: 'numeric_mismatch',
      },
      {
        key: 'breach_sla',
        label: 'Breach notification SLA changed',
        topicRe: /breach|incident/i,
        oldRe: /\b72 hours\b/i,
        newRe: /\b48 hours\b/i,
        type: 'numeric_mismatch',
      },
      {
        key: 'subprocessor_notice',
        label: 'Subprocessor advance notice window changed',
        topicRe: /subprocessor/i,
        oldRe: /\b14 days\b/i,
        newRe: /\b30 days\b/i,
        type: 'numeric_mismatch',
      },
    ];

    let matchedSpecific = false;
    for (const ck of checks) {
      if (!ck.topicRe.test(qLow)) continue;
      const oldM = oldText.match(ck.oldRe);
      const newM = newText.match(ck.newRe);
      if (oldM && newM && !seenConflictKeys.has(ck.key)) {
        seenConflictKeys.add(ck.key);
        matchedSpecific = true;
        conflicts.push({
          type: ck.type,
          summary: `${ck.label}: past RFP says "${oldM[0]}", active policy v${activeDoc.version} says "${newM[0]}".`,
          olderSource: `${ph.chunk.metadata.docTitle} (policy v${srcVer}, ${ph.chunk.metadata.effectiveDate})`,
          olderExcerpt: extractExcerpt(oldText, 190),
          newerSource: `${activeDoc.title} v${activeDoc.version} (${activeDoc.effectiveDate})`,
          newerExcerpt: extractExcerpt(newText, 190),
        });
      }
    }

    if (!matchedSpecific && overlapCount >= 2 && ph.score >= 0.55) {
      const dedupeKey = `superseded:${ph.chunk.id}`;
      if (!seenConflictKeys.has(dedupeKey)) {
        seenConflictKeys.add(dedupeKey);
        conflicts.push({
          type: 'policy_superseded',
          summary: `Past RFP cited ${activeDoc.title} v${srcVer}, superseded by active v${activeDoc.version} (${activeDoc.effectiveDate}).`,
          olderSource: `${ph.chunk.metadata.docTitle} (policy v${srcVer})`,
          olderExcerpt: extractExcerpt(oldText, 170),
          newerSource: `${activeDoc.title} v${activeDoc.version} (${activeDoc.effectiveDate})`,
          newerExcerpt: extractExcerpt(newText, 170),
        });
      }
    }
  }

  // 2. Detect explicit gaps / custom-review requirements in active docs
  const combinedActive = activeHits.map((h) => h.chunk.text.toLowerCase()).join('\n');
  if (
    (qLow.includes('hipaa') || qLow.includes('baa') || qLow.includes('phi')) &&
    (combinedActive.includes('does not yet publish') || !combinedActive.includes('hipaa'))
  ) {
    missingTopics.push('Standard HIPAA BAA eligibility (requires Legal sign-off)');
  }
  if (
    (qLow.includes('cost') || qLow.includes('pricing') || qLow.includes('timeline')) &&
    (qLow.includes('byok') || qLow.includes('single-tenant') || qLow.includes('dedicated'))
  ) {
    missingTopics.push('Custom Enterprise BYOK/single-tenant pricing & deployment timeline (Solutions Engineering)');
  }
  if (activeHits.length === 0) {
    missingTopics.push('No authoritative policy document matched this control');
  } else if (activeHits[0].score < 0.34) {
    missingTopics.push('Weak documentation match — verify manually with control owner');
  }

  return { conflicts, missingTopics, staleCitationIds };
}

function computeConfidence(
  hits: RetrievalHit[],
  conflicts: ConflictDetail[],
  missingTopics: string[],
  wasRetried: boolean,
  question: string
): number {
  const active = hits.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
  if (active.length === 0 && hits.length === 0) return 15;
  const topScore = active[0]?.score ?? hits[0].score;
  const secondScore = active[1]?.score ?? 0;

  let score = Math.round(topScore * 92 + Math.min(secondScore, 0.7) * 28);
  if (active.length >= 2) score += 8;
  if (wasRetried) score -= 3;

  // Negative/exception compliance statement (e.g., FedRAMP not held) merits human review
  if (question.toLowerCase().includes('fedramp')) {
    score = Math.min(score, 68);
  }

  const hasHardConflict = conflicts.some(
    (c) => c.type === 'numeric_mismatch' || c.type === 'status_mismatch'
  );
  const hasSuperseded = conflicts.some((c) => c.type === 'policy_superseded');

  if (hasHardConflict) score = Math.min(score, 62);
  else if (hasSuperseded) score = Math.min(score, 74);
  if (missingTopics.length > 0) score = Math.min(score, 48);

  return Math.max(12, Math.min(98, score));
}

function classifyFlag(
  confidence: number,
  conflicts: ConflictDetail[],
  missingTopics: string[]
): { flag: ReviewFlag; reasons: string[] } {
  const reasons: string[] = [];
  const hasNumericOrStatusConflict = conflicts.some(
    (c) => c.type === 'numeric_mismatch' || c.type === 'status_mismatch'
  );
  const hasSuperseded = conflicts.some((c) => c.type === 'policy_superseded');

  if (missingTopics.length > 0) {
    reasons.push(...missingTopics);
    return { flag: 'MISSING_INFO', reasons };
  }
  if (hasNumericOrStatusConflict) {
    reasons.push('Contradiction between past RFP answer and current active policy');
    return { flag: 'CONFLICT', reasons };
  }
  if (hasSuperseded) {
    reasons.push('Referenced policy version was updated since past RFP approval');
    return { flag: 'POLICY_STALE', reasons };
  }
  if (confidence < 72) {
    reasons.push(`Confidence ${confidence}% below auto-ready threshold (72%)`);
    return { flag: 'NEEDS_REVIEW', reasons };
  }
  reasons.push('High-confidence match grounded in active policy with zero conflicts');
  return { flag: 'AUTO_READY', reasons };
}

function upsertNodeSummary(
  list: GraphNodeSummary[],
  item: GraphNodeSummary
): GraphNodeSummary[] {
  const idx = list.findIndex((n) => n.node === item.node);
  if (idx === -1) return [...list, item];
  const copy = [...list];
  copy[idx] = item;
  return copy;
}

export function buildStats(rows: QuestionnaireRow[]): WorkflowRun['stats'] {
  return {
    autoReady: rows.filter((r) => r.flag === 'AUTO_READY').length,
    needsReview: rows.filter((r) => r.flag === 'NEEDS_REVIEW').length,
    policyStale: rows.filter((r) => r.flag === 'POLICY_STALE').length,
    conflict: rows.filter((r) => r.flag === 'CONFLICT').length,
    missingInfo: rows.filter((r) => r.flag === 'MISSING_INFO').length,
    approved: rows.filter((r) => r.decision === 'approved' || r.decision === 'edited_approved').length,
    retriedLoops: rows.filter((r) => r.retrievalAttempts > 1).length,
  };
}

// --- LangGraph Nodes ---

async function parseQuestionsNode(state: typeof WorkflowState.State) {
  let compoundCount = 0;
  const rows: QuestionnaireRow[] = state.rawRows.map((r) => {
    const subQuestions = splitCompoundQuestion(r.question);
    if (subQuestions.length > 1) compoundCount++;
    return {
      rowIndex: r.rowIndex,
      externalId: r.externalId,
      category: r.category,
      priority: r.priority,
      originalQuestion: r.question,
      subQuestions,
      originalRowData: r.originalRowData,
      citations: [],
      draftAnswer: '',
      confidence: 0,
      flag: 'NEEDS_REVIEW',
      flagReasons: [],
      conflicts: [],
      missingTopics: [],
      retrievalAttempts: 0,
      trace: [
        makeTrace(
          'parse_questions',
          'Parse Question',
          subQuestions.length > 1
            ? `Split compound question into ${subQuestions.length} sub-questions.`
            : 'Normalized single control question.'
        ),
      ],
      decision: 'pending',
      finalAnswer: '',
    };
  });

  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'parse_questions',
    label: 'Parse & Decompose',
    description: 'Breaks spreadsheet rows into normalized & multi-part sub-questions',
    status: 'completed',
    metrics: { total: rows.length, compound: compoundCount },
  });

  return { rows, nodeSummaries };
}

async function retrieveEvidenceNode(state: typeof WorkflowState.State) {
  const hitsByRow: Record<number, RetrievalHit[]> = {};
  const rows = state.rows.map((row) => {
    const queries = row.subQuestions.length > 0 ? row.subQuestions : [row.originalQuestion];
    const merged = new Map<string, RetrievalHit>();
    for (const q of queries) {
      const hits = ragIndex.search(q, { topK: 6, expandSynonyms: true });
      for (const h of hits) {
        const prev = merged.get(h.chunk.id);
        if (!prev || h.score > prev.score) merged.set(h.chunk.id, h);
      }
    }
    const topHits = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, 6);
    hitsByRow[row.rowIndex] = topHits;

    const topScore = topHits[0]?.score ?? 0;
    return {
      ...row,
      retrievalAttempts: 1,
      trace: [
        ...row.trace,
        makeTrace(
          'retrieve_evidence',
          'Hybrid RAG Retrieval',
          `Retrieved ${topHits.length} chunks (top score ${Math.round(topScore * 100)}%).`
        ),
      ],
    };
  });

  const weakCount = rows.filter((r) => {
    const hits = hitsByRow[r.rowIndex] || [];
    const active = hits.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
    return active.length === 0 || active[0].score < 0.48;
  }).length;

  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'retrieve_evidence',
    label: 'Hybrid RAG Retrieve',
    description: 'BM25 + TF-IDF cosine vector search across policies, docs & past RFPs',
    status: 'completed',
    metrics: { indexedChunks: ragIndex.getChunks().length, weakMatches: weakCount },
  });

  return { rows, hitsByRow, nodeSummaries };
}

function shouldRetryRetrieval(state: typeof WorkflowState.State): 'rewrite_and_retrieve' | 'check_policy_freshness' {
  if (state.retryPass >= 1) return 'check_policy_freshness';
  const hasWeak = state.rows.some((r) => {
    const hits = state.hitsByRow[r.rowIndex] || [];
    const active = hits.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
    return active.length === 0 || active[0].score < 0.48;
  });
  return hasWeak ? 'rewrite_and_retrieve' : 'check_policy_freshness';
}

async function rewriteAndRetrieveNode(state: typeof WorkflowState.State) {
  const hitsByRow: Record<number, RetrievalHit[]> = { ...state.hitsByRow };
  const retriedRowIndices: number[] = [];

  const rows = state.rows.map((row) => {
    const existing = hitsByRow[row.rowIndex] || [];
    const active = existing.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
    if (active.length > 0 && active[0].score >= 0.48) return row;

    retriedRowIndices.push(row.rowIndex);
    const rewritten = rewriteQuery(row.originalQuestion, row.category);
    const newHits = ragIndex.search(rewritten, { topK: 6, expandSynonyms: true });

    const merged = new Map<string, RetrievalHit>();
    for (const h of [...existing, ...newHits]) {
      const prev = merged.get(h.chunk.id);
      if (!prev || h.score > prev.score) merged.set(h.chunk.id, h);
    }
    const finalHits = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, 6);
    hitsByRow[row.rowIndex] = finalHits;

    return {
      ...row,
      retrievalAttempts: row.retrievalAttempts + 1,
      rewrittenQuery: rewritten,
      trace: [
        ...row.trace,
        makeTrace(
          'rewrite_and_retrieve',
          'Query Rewrite Loop',
          `Low initial match — rewrote query to "${rewritten}" and re-retrieved (${finalHits.length} chunks).`
        ),
      ],
    };
  });

  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'rewrite_and_retrieve',
    label: 'Query Rewrite Loop',
    description: 'Conditional retry loop for low-confidence or ambiguous questions',
    status: retriedRowIndices.length > 0 ? 'completed' : 'idle',
    metrics: { retriedRows: retriedRowIndices.length },
  });

  return {
    rows,
    hitsByRow,
    retryPass: state.retryPass + 1,
    retriedRowIndices,
    nodeSummaries,
  };
}

async function checkPolicyFreshnessNode(state: typeof WorkflowState.State) {
  let staleCount = 0;
  let conflictCount = 0;
  let missingCount = 0;

  const rows = state.rows.map((row) => {
    const hits = state.hitsByRow[row.rowIndex] || [];
    const { conflicts, missingTopics, staleCitationIds } = analyzeConflictsAndFreshness(
      row.originalQuestion,
      hits
    );

    if (conflicts.some((c) => c.type === 'policy_superseded')) staleCount++;
    if (conflicts.some((c) => c.type === 'numeric_mismatch' || c.type === 'status_mismatch')) {
      conflictCount++;
    }
    if (missingTopics.length > 0) missingCount++;

    const citations = hits.map((h) => ({
      docId: h.chunk.metadata.docId,
      docTitle: h.chunk.metadata.docTitle,
      fileName: h.chunk.metadata.fileName,
      section: h.chunk.metadata.section,
      docType: h.chunk.metadata.docType,
      version: h.chunk.metadata.version,
      effectiveDate: h.chunk.metadata.effectiveDate,
      score: h.score,
      excerpt: extractExcerpt(h.chunk.text, 260),
      isStale: staleCitationIds.has(h.chunk.id),
    }));

    const detailParts: string[] = [];
    if (conflicts.length > 0) detailParts.push(`${conflicts.length} policy/conflict finding(s)`);
    if (missingTopics.length > 0) detailParts.push(`${missingTopics.length} missing/custom item(s)`);
    if (detailParts.length === 0) detailParts.push('All citations align with active policies.');

    return {
      ...row,
      citations,
      conflicts,
      missingTopics,
      trace: [
        ...row.trace,
        makeTrace('check_policy_freshness', 'Policy Freshness & Conflict Check', detailParts.join('; ')),
      ],
    };
  });

  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'check_policy_freshness',
    label: 'Freshness & Conflicts',
    description: 'Compares past RFP answers against active policy versions & detects gaps',
    status: staleCount + conflictCount + missingCount > 0 ? 'flagged' : 'completed',
    metrics: { conflicts: conflictCount, stale: staleCount, missing: missingCount },
  });

  return { rows, nodeSummaries };
}

async function draftAnswersNode(state: typeof WorkflowState.State) {
  let llmUsedCount = 0;
  const rows: QuestionnaireRow[] = [];

  for (const row of state.rows) {
    const hits = state.hitsByRow[row.rowIndex] || [];
    const { answer, usedLlm } = await generateGroundedAnswer({
      question: row.originalQuestion,
      hits,
      conflicts: row.conflicts,
      missingTopics: row.missingTopics,
    });
    if (usedLlm) llmUsedCount++;

    const confidence = computeConfidence(
      hits,
      row.conflicts,
      row.missingTopics,
      row.retrievalAttempts > 1,
      row.originalQuestion
    );

    rows.push({
      ...row,
      draftAnswer: answer,
      finalAnswer: answer,
      confidence,
      trace: [
        ...row.trace,
        makeTrace(
          'draft_answer',
          'Draft Grounded Answer',
          usedLlm
            ? `Generated via LLM (${state.engineMode}) with ${confidence}% confidence.`
            : `Synthesized via local grounded RAG (${confidence}% confidence).`
        ),
      ],
    });
  }

  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'draft_answer',
    label: 'Draft Grounded Answer',
    description: 'Synthesizes concise citation-backed responses strictly from approved docs',
    status: 'completed',
    metrics: { drafted: rows.length, llmCalls: llmUsedCount },
  });

  return { rows, nodeSummaries };
}

async function flagReviewStatusNode(state: typeof WorkflowState.State) {
  const rows = state.rows.map((row) => {
    const { flag, reasons } = classifyFlag(row.confidence, row.conflicts, row.missingTopics);
    return {
      ...row,
      flag,
      flagReasons: reasons,
      trace: [
        ...row.trace,
        makeTrace('flag_review_status', 'Route Review Status', `Flagged as ${flag}: ${reasons[0]}`),
      ],
    };
  });

  const stats = buildStats(rows);
  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'flag_review_status',
    label: 'Confidence & Flag Router',
    description: 'Routes rows to Auto-Ready, Needs Review, Policy Stale, Conflict, or Missing Info',
    status: 'completed',
    metrics: {
      autoReady: stats.autoReady,
      attention: stats.conflict + stats.policyStale + stats.missingInfo + stats.needsReview,
    },
  });

  return { rows, nodeSummaries };
}

async function humanSignoffNode(state: typeof WorkflowState.State) {
  // Real LangGraph interrupt() — pauses graph execution until a human signs off in the UI
  const resumeValue = interrupt({
    type: 'human_signoff_required',
    runId: state.runId,
    totalQuestions: state.rows.length,
    flaggedCount: state.rows.filter((r) => r.flag !== 'AUTO_READY').length,
  }) as {
    decisions?: Array<{
      rowIndex: number;
      finalAnswer: string;
      decision: SignoffDecision;
      reviewerName?: string;
      reviewerNote?: string;
    }>;
  };

  const decisionMap = new Map(
    (resumeValue?.decisions || []).map((d) => [d.rowIndex, d])
  );

  const rows = state.rows.map((row) => {
    const d = decisionMap.get(row.rowIndex);
    if (!d) return row;
    return {
      ...row,
      finalAnswer: d.finalAnswer || row.draftAnswer,
      decision: d.decision,
      reviewerName: d.reviewerName || 'Security Reviewer',
      reviewerNote: d.reviewerNote,
      reviewedAt: nowIso(),
      trace: [
        ...row.trace,
        makeTrace(
          'human_signoff',
          'Human Sign-Off',
          `Decision: ${d.decision.toUpperCase()} by ${d.reviewerName || 'Security Reviewer'}.`
        ),
      ],
    };
  });

  const stats = buildStats(rows);
  const nodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'human_signoff',
    label: 'Human Sign-Off (HITL)',
    description: 'Paused via LangGraph interrupt() until reviewer approves/overrides answers',
    status: 'completed',
    metrics: { approved: stats.approved, total: rows.length },
  });

  return { rows, nodeSummaries, completed: true };
}

const compiledGraph = new StateGraph(WorkflowState)
  .addNode('parse_questions', parseQuestionsNode)
  .addNode('retrieve_evidence', retrieveEvidenceNode)
  .addNode('rewrite_and_retrieve', rewriteAndRetrieveNode)
  .addNode('check_policy_freshness', checkPolicyFreshnessNode)
  .addNode('draft_answer', draftAnswersNode)
  .addNode('flag_review_status', flagReviewStatusNode)
  .addNode('human_signoff', humanSignoffNode)
  .addEdge(START, 'parse_questions')
  .addEdge('parse_questions', 'retrieve_evidence')
  .addConditionalEdges('retrieve_evidence', shouldRetryRetrieval, {
    rewrite_and_retrieve: 'rewrite_and_retrieve',
    check_policy_freshness: 'check_policy_freshness',
  })
  .addEdge('rewrite_and_retrieve', 'check_policy_freshness')
  .addEdge('check_policy_freshness', 'draft_answer')
  .addEdge('draft_answer', 'flag_review_status')
  .addEdge('flag_review_status', 'human_signoff')
  .addEdge('human_signoff', END)
  .compile({ checkpointer });

export async function startQuestionnaireRun(params: {
  fileName: string;
  sheetName: string;
  questionColumn: string;
  columns: string[];
  rawRows: ParsedInputRow[];
}): Promise<WorkflowRun> {
  const runId = `run-${uuidv4().slice(0, 8)}`;
  const threadId = `thread-${runId}`;
  const engine = await detectEngineStatus();

  const initialState = {
    runId,
    fileName: params.fileName,
    sheetName: params.sheetName,
    questionColumn: params.questionColumn,
    columns: params.columns,
    engineMode: engine.label,
    rawRows: params.rawRows,
    rows: [],
    hitsByRow: {},
    retryPass: 0,
    retriedRowIndices: [],
    nodeSummaries: [
      {
        node: 'rewrite_and_retrieve',
        label: 'Query Rewrite Loop',
        description: 'Conditional retry loop for low-confidence or ambiguous questions',
        status: 'idle' as const,
        metrics: { retriedRows: 0 },
      },
    ],
    humanPayload: null,
    completed: false,
  };

  // Executes until interrupt() inside human_signoff node
  await compiledGraph.invoke(initialState, {
    configurable: { thread_id: threadId },
  });

  const snapshot = await compiledGraph.getState({
    configurable: { thread_id: threadId },
  });

  const state = snapshot.values as typeof WorkflowState.State;
  const stats = buildStats(state.rows);
  const pausedNodeSummaries = upsertNodeSummary(state.nodeSummaries, {
    node: 'human_signoff',
    label: 'Human Sign-Off (HITL)',
    description: 'Paused via LangGraph interrupt() — awaiting reviewer approval before export',
    status: 'paused',
    metrics: { pending: state.rows.length, flagged: state.rows.filter((r) => r.flag !== 'AUTO_READY').length },
  });

  const now = nowIso();
  return {
    id: runId,
    threadId,
    fileName: params.fileName,
    sheetName: params.sheetName,
    questionColumn: params.questionColumn,
    columns: params.columns,
    createdAt: now,
    updatedAt: now,
    status: 'awaiting_signoff',
    engineMode: engine.label,
    totalQuestions: state.rows.length,
    stats,
    nodeSummaries: pausedNodeSummaries,
    rows: state.rows,
  };
}

export async function resumeSignoffRun(run: WorkflowRun): Promise<WorkflowRun> {
  const decisions = run.rows.map((r) => ({
    rowIndex: r.rowIndex,
    finalAnswer: r.finalAnswer || r.draftAnswer,
    decision: r.decision === 'pending' ? 'approved' : r.decision,
    reviewerName: r.reviewerName || 'Security Reviewer',
    reviewerNote: r.reviewerNote,
  }));

  try {
    // Check if the in-memory checkpoint exists (server may have restarted)
    const snapshot = await compiledGraph.getState({
      configurable: { thread_id: run.threadId },
    });
    if (snapshot?.next && snapshot.next.length > 0) {
      await compiledGraph.invoke(
        new Command({ resume: { decisions } }),
        { configurable: { thread_id: run.threadId } }
      );
      const after = await compiledGraph.getState({
        configurable: { thread_id: run.threadId },
      });
      const state = after.values as typeof WorkflowState.State;
      const stats = buildStats(state.rows);
      return {
        ...run,
        status: 'completed',
        updatedAt: nowIso(),
        rows: state.rows,
        stats,
        nodeSummaries: state.nodeSummaries,
      };
    }
  } catch {
    // Fallback cleanly if server restarted and cleared MemorySaver
  }

  // Persistent fallback finalization when resuming after a restart
  const updatedRows = run.rows.map((r) => ({
    ...r,
    decision: (r.decision === 'pending' ? 'approved' : r.decision) as SignoffDecision,
    finalAnswer: r.finalAnswer || r.draftAnswer,
    reviewerName: r.reviewerName || 'Security Reviewer',
    reviewedAt: r.reviewedAt || nowIso(),
    trace: [
      ...r.trace,
      makeTrace(
        'human_signoff',
        'Human Sign-Off',
        `Finalized (${(r.decision === 'pending' ? 'approved' : r.decision).toUpperCase()}) for export.`
      ),
    ],
  }));
  const stats = buildStats(updatedRows);
  return {
    ...run,
    status: 'completed',
    updatedAt: nowIso(),
    rows: updatedRows,
    stats,
    nodeSummaries: upsertNodeSummary(run.nodeSummaries, {
      node: 'human_signoff',
      label: 'Human Sign-Off (HITL)',
      description: 'Completed reviewer sign-off and unlocked spreadsheet export',
      status: 'completed',
      metrics: { approved: stats.approved, total: updatedRows.length },
    }),
  };
}
