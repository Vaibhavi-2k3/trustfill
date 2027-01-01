import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  extractDocumentSections,
  isSupportedKbFile,
  isSupportedSpreadsheetFile,
  parseAnySpreadsheet,
} from './docParser.js';
import { KB_DIR } from './env.js';
import type {
  DocType,
  DocumentChunk,
  KnowledgeDoc,
  RetrievalHit,
} from './types.js';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by', 'for',
  'with', 'about', 'against', 'between', 'into', 'through', 'during', 'before', 'after',
  'above', 'below', 'to', 'from', 'up', 'down', 'in', 'out', 'on', 'off', 'over', 'under',
  'again', 'further', 'once', 'here', 'there', 'where', 'why', 'how', 'all', 'any', 'both',
  'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own',
  'same', 'so', 'than', 'too', 'very', 'can', 'will', 'just', 'should', 'now', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'you',
  'your', 'our', 'we', 'they', 'their', 'what', 'which', 'who', 'whom', 'this', 'that',
]);

// Security-domain synonym expansion so hybrid retrieval finds exact concepts reliably
const DOMAIN_SYNONYMS: Record<string, string[]> = {
  soc2: ['soc', 'type', 'attestation', 'audit'],
  sso: ['saml', 'okta', 'entra', 'identity', 'single sign-on'],
  scim: ['provisioning', 'deprovisioning', 'offboarding'],
  mfa: ['multi-factor', '2fa', 'webauthn', 'fido2', 'authentication'],
  encryption: ['aes-256', 'tls', 'kms', 'at rest', 'in transit'],
  retention: ['retain', 'retained', 'purge', 'deleted', 'logs', 'archive'],
  breach: ['incident', 'notification', 'sla', 'confirm', 'irp'],
  pentest: ['penetration', 'testing', 'bishop fox', 'vulnerability', 'cvss'],
  backup: ['backups', 'rpo', 'rto', 'pitr', 'recovery', 'disaster', 'uptime'],
  residency: ['eu', 'frankfurt', 'gdpr', 'ccpa', 'region', 'sovereignty'],
  subprocessor: ['subprocessors', 'vendor', 'aws', 'datadog', 'stripe', 'notice'],
  ai: ['llm', 'model', 'training', 'prompts', 'zdr', 'zero data retention'],
  hipaa: ['baa', 'phi', 'healthcare', 'medical'],
  byok: ['customer-managed', 'single-tenant', 'dedicated', 'vpc', 'pricing', 'cost'],
  fedramp: ['federal', 'gov', 'moderate', 'high', 'authorization'],
  pci: ['dss', 'credit', 'card', 'stripe', 'cardholder'],
  webhook: ['hmac', 'sha256', 'signature', 'rest', 'api', 'oauth'],
  bounty: ['hackerone', 'vdp', 'disclosure', 'insurance', 'cyber'],
  endpoint: ['laptops', 'edr', 'crowdstrike', 'filevault', 'bitlocker', 'mdm', 'background'],
};

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/soc\s*2/g, 'soc2')
    .replace(/iso\s*27001/g, 'iso27001')
    .replace(/tls\s*1\.3/g, 'tls13')
    .replace(/tls\s*1\.2/g, 'tls12')
    .replace(/tls\s*1\.0/g, 'tls10')
    .replace(/tls\s*1\.1/g, 'tls11')
    .replace(/aes[-\s]*256/g, 'aes256')
    .replace(/saml\s*2\.0/g, 'saml2')
    .replace(/scim\s*2\.0/g, 'scim2')
    .replace(/pci\s*dss/g, 'pcidss')
    .replace(/hmac[-\s]*sha256/g, 'hmacsha256')
    .replace(/[^a-z0-9.\-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  // Simple light stemming
  return raw.map((tok) => {
    if (tok.length > 5 && tok.endsWith('ing')) return tok.slice(0, -3);
    if (tok.length > 4 && tok.endsWith('ed')) return tok.slice(0, -2);
    if (tok.length > 4 && tok.endsWith('s') && !tok.endsWith('ss')) return tok.slice(0, -1);
    return tok;
  });
}

function expandQueryTokens(tokens: string[]): string[] {
  const out = [...tokens];
  for (const t of tokens) {
    const syns = DOMAIN_SYNONYMS[t];
    if (syns) {
      for (const s of syns) {
        out.push(...tokenize(s));
      }
    }
  }
  return out;
}

function parseFrontmatter(content: string): {
  meta: Record<string, string>;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    meta[key] = val;
  }
  return { meta, body: match[2] };
}

function inferDocType(fileName: string, metaType?: string): DocType {
  if (
    metaType === 'security_policy' ||
    metaType === 'architecture_doc' ||
    metaType === 'legal_dpa' ||
    metaType === 'trust_center' ||
    metaType === 'past_rfp' ||
    metaType === 'custom'
  ) {
    return metaType;
  }
  const lower = fileName.toLowerCase();
  if (lower.includes('rfp') || lower.includes('questionnaire') || lower.endsWith('.csv')) return 'past_rfp';
  if (lower.includes('arch')) return 'architecture_doc';
  if (lower.includes('dpa') || lower.includes('privacy') || lower.includes('legal')) return 'legal_dpa';
  if (lower.includes('trust') || lower.includes('faq')) return 'trust_center';
  if (lower.includes('policy') || lower.includes('security')) return 'security_policy';
  if (/\.(pdf)$/i.test(fileName)) return 'security_policy';
  if (/\.(docx|rtf)$/i.test(fileName)) return 'security_policy';
  if (/\.(html|htm)$/i.test(fileName)) return 'trust_center';
  if (/\.(json|xml)$/i.test(fileName)) return 'custom';
  return 'custom';
}

function chunkMarkdown(
  fileName: string,
  content: string,
  statSize: number,
  updatedAt: string
): { doc: KnowledgeDoc; chunks: DocumentChunk[] } {
  const { meta, body } = parseFrontmatter(content);
  const docId = meta.doc_id || path.basename(fileName, path.extname(fileName));
  const title = meta.title || path.basename(fileName, path.extname(fileName)).replace(/[_-]+/g, ' ');
  const docType = inferDocType(fileName, meta.doc_type);
  const version = meta.version || '1.0';
  const effectiveDate = meta.effective_date || updatedAt.slice(0, 10);
  const status: 'active' | 'deprecated' = meta.status === 'deprecated' ? 'deprecated' : 'active';
  const owner = meta.owner || 'Security Team';

  // Section-aware chunking on ## headings
  const sections: Array<{ heading: string; text: string }> = [];
  const lines = body.split(/\r?\n/);
  let currentHeading = 'Overview';
  let buffer: string[] = [];

  for (const line of lines) {
    const hMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (hMatch) {
      if (buffer.join('\n').trim().length > 20) {
        sections.push({ heading: currentHeading, text: buffer.join('\n').trim() });
      }
      currentHeading = hMatch[1].trim();
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  if (buffer.join('\n').trim().length > 20) {
    sections.push({ heading: currentHeading, text: buffer.join('\n').trim() });
  }

  const chunks: DocumentChunk[] = sections.map((sec, i) => ({
    id: `${docId}::${i}`,
    text: `${sec.heading}\n${sec.text}`,
    metadata: {
      docId,
      fileName,
      docTitle: title,
      docType,
      section: sec.heading,
      version,
      effectiveDate,
      supersedes: meta.supersedes,
    },
  }));

  const doc: KnowledgeDoc = {
    id: docId,
    fileName,
    title,
    docType,
    version,
    effectiveDate,
    status,
    supersedes: meta.supersedes,
    owner,
    chunkCount: chunks.length,
    sizeBytes: statSize,
    updatedAt,
  };

  return { doc, chunks };
}

function chunkSpreadsheet(
  fileName: string,
  fullPath: string,
  statSize: number,
  updatedAt: string
): { doc: KnowledgeDoc; chunks: DocumentChunk[] } {
  const fileBuffer = fs.readFileSync(fullPath);
  const wb = parseAnySpreadsheet(fileBuffer, fileName);
  const sheetName = wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });
  const docId = path.basename(fileName, path.extname(fileName));
  const title = docId.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  const chunks: DocumentChunk[] = [];
  rows.forEach((row, i) => {
    const q = String(row.question || row.Question || row.prompt || Object.values(row)[0] || '').trim();
    const a = String(row.answer || row.Answer || row.response || row.Response || Object.values(row)[1] || '').trim();
    if (!q || !a) return;
    const category = String(row.category || row.Category || 'Past RFP').trim();
    const approvedDate = String(row.approved_date || row.date || updatedAt.slice(0, 10)).trim();
    const sourcePolicy = String(row.source_policy || '').trim() || undefined;
    const sourcePolicyVersion = String(row.policy_version || '').trim() || undefined;

    chunks.push({
      id: `${docId}::row-${i}`,
      text: `Q: ${q}\nA: ${a}`,
      metadata: {
        docId,
        fileName,
        docTitle: title,
        docType: 'past_rfp',
        section: category,
        version: sourcePolicyVersion || '1.0',
        effectiveDate: approvedDate,
        sourcePolicy,
        sourcePolicyVersion,
        approvedDate,
      },
    });
  });

  const doc: KnowledgeDoc = {
    id: docId,
    fileName,
    title,
    docType: 'past_rfp',
    version: 'historical',
    effectiveDate: chunks[0]?.metadata.approvedDate || updatedAt.slice(0, 10),
    status: 'active',
    owner: 'Sales Engineering',
    chunkCount: chunks.length,
    sizeBytes: statSize,
    updatedAt,
  };

  return { doc, chunks };
}

class HybridRAGIndex {
  private docs: KnowledgeDoc[] = [];
  private chunks: DocumentChunk[] = [];
  private docTermFreqs: Array<Map<string, number>> = [];
  private docLengths: number[] = [];
  private avgDocLength = 1;
  private df: Map<string, number> = new Map();
  private idf: Map<string, number> = new Map();
  private tfidfVectors: Array<Map<string, number>> = [];
  private tfidfNorms: number[] = [];

  public async reindex(): Promise<{ docCount: number; chunkCount: number }> {
    this.docs = [];
    this.chunks = [];

    if (!fs.existsSync(KB_DIR)) fs.mkdirSync(KB_DIR, { recursive: true });
    const files = fs
      .readdirSync(KB_DIR)
      .filter((f) => isSupportedKbFile(f))
      .sort();

    for (const fileName of files) {
      const fullPath = path.join(KB_DIR, fileName);
      const stat = fs.statSync(fullPath);
      const updatedAt = stat.mtime.toISOString();

      try {
        if (/\.(md|txt)$/i.test(fileName)) {
          const content = fs.readFileSync(fullPath, 'utf-8');
          const { doc, chunks } = chunkMarkdown(fileName, content, stat.size, updatedAt);
          this.docs.push(doc);
          this.chunks.push(...chunks);
        } else if (isSupportedSpreadsheetFile(fileName)) {
          const { doc, chunks } = chunkSpreadsheet(fileName, fullPath, stat.size, updatedAt);
          this.docs.push(doc);
          this.chunks.push(...chunks);
        } else {
          // PDF, DOCX, HTML, HTM, JSON, RTF, XML
          const buffer = fs.readFileSync(fullPath);
          const sections = await extractDocumentSections(buffer, fileName);
          const docId = path.basename(fileName, path.extname(fileName));
          const title = docId.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          const docType = inferDocType(fileName);
          const chunks: DocumentChunk[] = sections.map((sec, i) => ({
            id: `${docId}::${i}`,
            text: `${sec.heading}\n${sec.text}`,
            metadata: {
              docId,
              fileName,
              docTitle: title,
              docType,
              section: sec.heading,
              version: '1.0',
              effectiveDate: updatedAt.slice(0, 10),
            },
          }));
          const doc: KnowledgeDoc = {
            id: docId,
            fileName,
            title,
            docType,
            version: '1.0',
            effectiveDate: updatedAt.slice(0, 10),
            status: 'active',
            owner: 'Uploaded Document',
            chunkCount: chunks.length,
            sizeBytes: stat.size,
            updatedAt,
          };
          this.docs.push(doc);
          this.chunks.push(...chunks);
        }
      } catch (err) {
        console.warn(`[RAG] Skipped "${fileName}":`, err instanceof Error ? err.message : err);
      }
    }

    this.buildVectors();
    return { docCount: this.docs.length, chunkCount: this.chunks.length };
  }

  private buildVectors(): void {
    const N = this.chunks.length;
    this.docTermFreqs = [];
    this.docLengths = [];
    this.df = new Map();
    this.idf = new Map();
    this.tfidfVectors = [];
    this.tfidfNorms = [];

    if (N === 0) {
      this.avgDocLength = 1;
      return;
    }

    let totalLen = 0;
    for (const chunk of this.chunks) {
      const combined = `${chunk.metadata.docTitle} ${chunk.metadata.section} ${chunk.text}`;
      const tokens = tokenize(combined);
      const tf = new Map<string, number>();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
      }
      this.docTermFreqs.push(tf);
      this.docLengths.push(tokens.length);
      totalLen += tokens.length;

      for (const term of tf.keys()) {
        this.df.set(term, (this.df.get(term) || 0) + 1);
      }
    }

    this.avgDocLength = Math.max(1, totalLen / N);

    for (const [term, freq] of this.df.entries()) {
      this.idf.set(term, Math.log((N - freq + 0.5) / (freq + 0.5) + 1));
    }

    for (let i = 0; i < N; i++) {
      const tf = this.docTermFreqs[i];
      const vec = new Map<string, number>();
      let normSq = 0;
      for (const [term, count] of tf.entries()) {
        const weight = (1 + Math.log(count)) * (this.idf.get(term) || 0);
        vec.set(term, weight);
        normSq += weight * weight;
      }
      this.tfidfVectors.push(vec);
      this.tfidfNorms.push(Math.sqrt(normSq) || 1);
    }
  }

  public getDocs(): KnowledgeDoc[] {
    return this.docs;
  }

  public getDocById(docId: string): KnowledgeDoc | undefined {
    return this.docs.find((d) => d.id === docId);
  }

  public getChunks(docId?: string): DocumentChunk[] {
    if (!docId) return this.chunks;
    return this.chunks.filter((c) => c.metadata.docId === docId);
  }

  public search(
    query: string,
    options?: { topK?: number; docTypes?: DocType[]; expandSynonyms?: boolean }
  ): RetrievalHit[] {
    const topK = options?.topK ?? 6;
    const baseTokens = tokenize(query);
    if (baseTokens.length === 0 || this.chunks.length === 0) return [];

    const tokens = options?.expandSynonyms !== false ? expandQueryTokens(baseTokens) : baseTokens;
    const queryTf = new Map<string, number>();
    for (const t of tokens) {
      // Base tokens weigh 1.0, expanded synonyms weigh 0.5
      const weight = baseTokens.includes(t) ? 1.0 : 0.45;
      queryTf.set(t, (queryTf.get(t) || 0) + weight);
    }

    // Build query TF-IDF vector
    const qVec = new Map<string, number>();
    let qNormSq = 0;
    for (const [term, count] of queryTf.entries()) {
      const idfVal = this.idf.get(term) || 0;
      if (idfVal <= 0) continue;
      const w = (1 + Math.log(count)) * idfVal;
      qVec.set(term, w);
      qNormSq += w * w;
    }
    const qNorm = Math.sqrt(qNormSq) || 1;

    const k1 = 1.5;
    const b = 0.75;

    const rawHits: Array<{
      chunk: DocumentChunk;
      bm25: number;
      vec: number;
    }> = [];

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (options?.docTypes && !options.docTypes.includes(chunk.metadata.docType)) continue;

      const tf = this.docTermFreqs[i];
      const dl = this.docLengths[i];

      // BM25 keyword score
      let bm25 = 0;
      for (const [term, qWeight] of queryTf.entries()) {
        const f = tf.get(term) || 0;
        if (f === 0) continue;
        const idf = this.idf.get(term) || 0;
        const denom = f + k1 * (1 - b + b * (dl / this.avgDocLength));
        bm25 += qWeight * idf * ((f * (k1 + 1)) / denom);
      }

      // Cosine similarity vector score
      const dVec = this.tfidfVectors[i];
      let dot = 0;
      for (const [term, qW] of qVec.entries()) {
        const dW = dVec.get(term);
        if (dW) dot += qW * dW;
      }
      const vec = dot / (qNorm * this.tfidfNorms[i]);

      if (bm25 > 0 || vec > 0) {
        rawHits.push({ chunk, bm25, vec });
      }
    }

    if (rawHits.length === 0) return [];

    const maxBm25 = Math.max(...rawHits.map((r) => r.bm25), 0.0001);

    const scored: RetrievalHit[] = rawHits.map((r) => {
      const normBm25 = r.bm25 / maxBm25;
      // Hybrid fusion: 52% normalized BM25 + 48% TF-IDF cosine vector
      let score = normBm25 * 0.52 + r.vec * 0.48;
      // Boost section heading match so authoritative sections outrank incidental mentions
      const sectionLow = r.chunk.metadata.section.toLowerCase();
      const titleHit = baseTokens.some((t) => t.length >= 3 && sectionLow.includes(t));
      if (titleHit) score *= 1.12;
      if (r.chunk.metadata.docType === 'security_policy') score *= 1.05;
      score = Number(Math.min(1, score).toFixed(4));
      return {
        chunk: r.chunk,
        score,
        bm25Score: Number(normBm25.toFixed(4)),
        vectorScore: Number(r.vec.toFixed(4)),
        matchType:
          normBm25 > 0.25 && r.vec > 0.2
            ? 'hybrid'
            : normBm25 >= r.vec
            ? 'keyword'
            : 'semantic',
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}

export const ragIndex = new HybridRAGIndex();
