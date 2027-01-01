export type DocType =
  | 'security_policy'
  | 'architecture_doc'
  | 'legal_dpa'
  | 'trust_center'
  | 'past_rfp'
  | 'custom';

export interface KnowledgeDoc {
  id: string;
  fileName: string;
  title: string;
  docType: DocType;
  version: string;
  effectiveDate: string;
  status: 'active' | 'deprecated';
  supersedes?: string;
  owner: string;
  chunkCount: number;
  sizeBytes: number;
  updatedAt: string;
}

export interface ChunkMetadata {
  docId: string;
  fileName: string;
  docTitle: string;
  docType: DocType;
  section: string;
  version: string;
  effectiveDate: string;
  supersedes?: string;
  sourcePolicy?: string;
  sourcePolicyVersion?: string;
  approvedDate?: string;
}

export interface DocumentChunk {
  id: string;
  text: string;
  metadata: ChunkMetadata;
}

export interface RetrievalHit {
  chunk: DocumentChunk;
  score: number;
  bm25Score: number;
  vectorScore: number;
  matchType: 'hybrid' | 'semantic' | 'keyword';
}

export type ReviewFlag =
  | 'AUTO_READY'
  | 'NEEDS_REVIEW'
  | 'POLICY_STALE'
  | 'CONFLICT'
  | 'MISSING_INFO';

export type SignoffDecision = 'pending' | 'approved' | 'edited_approved' | 'rejected' | 'escalated';

export interface ConflictDetail {
  type: 'policy_superseded' | 'numeric_mismatch' | 'status_mismatch' | 'missing_policy';
  summary: string;
  olderSource: string;
  olderExcerpt: string;
  newerSource: string;
  newerExcerpt: string;
}

export interface TraceStep {
  node: string;
  label: string;
  detail: string;
  timestamp: string;
}

export interface QuestionnaireRow {
  rowIndex: number;
  externalId: string;
  category: string;
  priority: string;
  originalQuestion: string;
  subQuestions: string[];
  originalRowData: Record<string, string>;
  // RAG & LangGraph outputs
  citations: Array<{
    docId: string;
    docTitle: string;
    fileName: string;
    section: string;
    docType: DocType;
    version: string;
    effectiveDate: string;
    score: number;
    excerpt: string;
    isStale?: boolean;
  }>;
  draftAnswer: string;
  confidence: number; // 0..100
  flag: ReviewFlag;
  flagReasons: string[];
  conflicts: ConflictDetail[];
  missingTopics: string[];
  retrievalAttempts: number;
  rewrittenQuery?: string;
  trace: TraceStep[];
  // Human-in-the-loop sign-off
  decision: SignoffDecision;
  finalAnswer: string;
  reviewerName?: string;
  reviewerNote?: string;
  reviewedAt?: string;
}

export interface GraphNodeSummary {
  node: string;
  label: string;
  description: string;
  status: 'idle' | 'running' | 'completed' | 'paused' | 'flagged';
  metrics?: Record<string, number | string>;
}

export interface WorkflowRun {
  id: string;
  threadId: string;
  fileName: string;
  sheetName: string;
  questionColumn: string;
  columns: string[];
  createdAt: string;
  updatedAt: string;
  status: 'running' | 'awaiting_signoff' | 'completed';
  engineMode: string;
  totalQuestions: number;
  stats: {
    autoReady: number;
    needsReview: number;
    policyStale: number;
    conflict: number;
    missingInfo: number;
    approved: number;
    retriedLoops: number;
  };
  nodeSummaries: GraphNodeSummary[];
  rows: QuestionnaireRow[];
  exportedAt?: string;
  committedToKbCount?: number;
}

export interface EngineStatus {
  mode: 'gemini' | 'openai' | 'ollama' | 'local';
  label: string;
  model: string;
  embeddingMode: string;
  hasApiKey: boolean;
  ollamaDetected: boolean;
}
