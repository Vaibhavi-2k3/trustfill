import mammoth from 'mammoth';
import path from 'node:path';
import { extractText } from 'unpdf';
import * as XLSX from 'xlsx';
import type { ParsedSheet } from './excel.js';

export const SUPPORTED_KB_EXTENSIONS = [
  '.md',
  '.txt',
  '.pdf',
  '.docx',
  '.html',
  '.htm',
  '.json',
  '.csv',
  '.tsv',
  '.xlsx',
  '.xls',
  '.rtf',
  '.xml',
] as const;

export const SUPPORTED_QUESTIONNAIRE_EXTENSIONS = [
  '.xlsx',
  '.xls',
  '.csv',
  '.tsv',
  '.pdf',
  '.docx',
  '.txt',
  '.md',
] as const;

export interface ExtractedSection {
  heading: string;
  text: string;
}

export function isSupportedKbFile(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  return (SUPPORTED_KB_EXTENSIONS as readonly string[]).includes(ext);
}

export function isSupportedSpreadsheetFile(fileName: string): boolean {
  return /\.(csv|tsv|xlsx|xls)$/i.test(fileName);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function extractHtmlText(html: string): ExtractedSection[] {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');

  // Split on headings so citations retain section titles
  const parts = stripped.split(/(?=<h[1-3][^>]*>)/i);
  const sections: ExtractedSection[] = [];

  for (const part of parts) {
    const hMatch = part.match(/^<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const heading = hMatch
      ? decodeHtmlEntities(hMatch[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
      : 'Document Content';
    const bodyRaw = hMatch ? part.slice(hMatch[0].length) : part;
    const text = decodeHtmlEntities(
      bodyRaw
        .replace(/<\/(p|div|li|tr|br|h[1-6])>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (text.length > 20) {
      sections.push({ heading: heading || 'Document Content', text });
    }
  }

  return sections.length > 0
    ? sections
    : [
        {
          heading: 'Document Content',
          text: decodeHtmlEntities(stripped.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
        },
      ].filter((s) => s.text.length > 20);
}

function extractRtfText(rtf: string): string {
  // Basic clean RTF-to-plain-text converter (handles common WordPad / Word RTF exports)
  return rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\line/g, '\n')
    .replace(/\\tab/g, ' ')
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\{\\[^{}]*\}/g, '')
    .replace(/\\[a-z]+-?\d* ?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\r?\n{3,}/g, '\n\n')
    .trim();
}

function extractXmlText(xml: string): ExtractedSection[] {
  const cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<\/[a-zA-Z0-9_:-]+>/g, '\n')
    .replace(/<[a-zA-Z0-9_:-]+[^>]*>/g, ' ');
  const text = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return chunkPlainText(text, 'XML Content');
}

function extractJsonSections(raw: string): ExtractedSection[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return chunkPlainText(raw, 'JSON Content');
  }

  const sections: ExtractedSection[] = [];

  // Array of Q&A or policy objects
  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const heading = String(
          obj.section || obj.title || obj.category || obj.topic || obj.question || `Entry ${idx + 1}`
        ).slice(0, 80);
        const text = Object.entries(obj)
          .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
          .join('\n');
        if (text.trim().length > 15) sections.push({ heading, text });
      } else {
        const t = String(item ?? '').trim();
        if (t.length > 15) sections.push({ heading: `Entry ${idx + 1}`, text: t });
      }
    });
    return sections;
  }

  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const text =
        typeof v === 'string'
          ? v
          : typeof v === 'object' && v !== null
          ? JSON.stringify(v, null, 2)
          : String(v);
      if (text.trim().length > 10) {
        sections.push({ heading: k.replace(/[_-]+/g, ' '), text: text.trim() });
      }
    }
    return sections;
  }

  return chunkPlainText(String(parsed), 'JSON Content');
}

/**
 * Splits unstructured prose (PDF pages, Word paragraphs, RTF, plain text) into
 * retrieval-friendly chunks of ~900 characters preserving paragraph boundaries.
 */
export function chunkPlainText(
  text: string,
  defaultHeading = 'Section',
  maxChunkChars = 950
): ExtractedSection[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+/g, ' ').trim())
    .filter((p) => p.length > 12);

  if (paragraphs.length === 0) {
    const single = text.replace(/\s+/g, ' ').trim();
    return single.length > 12 ? [{ heading: defaultHeading, text: single }] : [];
  }

  const sections: ExtractedSection[] = [];
  let currentHeading = defaultHeading;
  let buffer: string[] = [];
  let bufferLen = 0;

  const flush = () => {
    const joined = buffer.join('\n\n').trim();
    if (joined.length > 15) {
      sections.push({ heading: currentHeading, text: joined });
    }
    buffer = [];
    bufferLen = 0;
  };

  for (const para of paragraphs) {
    // Detect short heading-like lines (e.g., "1. Encryption Policy" or "DATA RETENTION")
    const looksLikeHeading =
      para.length <= 75 &&
      !para.includes('\n') &&
      !/[.?!,;]$/.test(para) &&
      (/^\d+(\.\d+)*\.?\s+[A-Z]/.test(para) || /^[A-Z][A-Z0-9 &/-]{4,}$/.test(para));

    if (looksLikeHeading) {
      flush();
      currentHeading = para;
      continue;
    }

    if (bufferLen + para.length > maxChunkChars && buffer.length > 0) {
      flush();
    }
    buffer.push(para);
    bufferLen += para.length + 2;
  }
  flush();

  return sections;
}

/**
 * Extracts structured, section-aware text from PDF, DOCX, HTML, JSON, RTF, XML, MD, or TXT.
 */
export async function extractDocumentSections(
  buffer: Buffer,
  fileName: string
): Promise<ExtractedSection[]> {
  const ext = path.extname(fileName).toLowerCase();

  if (ext === '.pdf') {
    const result = await extractText(new Uint8Array(buffer), { mergePages: false });
    const pages = Array.isArray(result.text) ? result.text : [String(result.text || '')];
    const sections: ExtractedSection[] = [];

    pages.forEach((pageText, idx) => {
      const clean = pageText.replace(/\s+/g, ' ').trim();
      if (clean.length < 15) return;
      // Split large pages into ~950 char sub-sections while keeping the Page number label
      if (clean.length <= 1050) {
        sections.push({ heading: `Page ${idx + 1}`, text: clean });
      } else {
        let start = 0;
        let part = 1;
        while (start < clean.length) {
          let end = Math.min(clean.length, start + 950);
          if (end < clean.length) {
            const dot = clean.lastIndexOf('. ', end);
            if (dot > start + 400) end = dot + 1;
          }
          const slice = clean.slice(start, end).trim();
          if (slice.length > 20) {
            sections.push({ heading: `Page ${idx + 1} (Part ${part})`, text: slice });
            part++;
          }
          start = end;
        }
      }
    });

    if (sections.length === 0) {
      throw new Error(
        `No readable text found in "${fileName}". If this PDF is a scanned image, please upload a searchable PDF or Word/text file.`
      );
    }
    return sections;
  }

  if (ext === '.docx') {
    const { value } = await mammoth.extractRawText({ buffer });
    const sections = chunkPlainText(value, 'Word Document');
    if (sections.length === 0) {
      throw new Error(`No readable text found in Word document "${fileName}".`);
    }
    return sections;
  }

  const rawText = buffer.toString('utf-8');

  if (ext === '.html' || ext === '.htm') {
    return extractHtmlText(rawText);
  }
  if (ext === '.rtf') {
    return chunkPlainText(extractRtfText(rawText), 'RTF Document');
  }
  if (ext === '.json') {
    return extractJsonSections(rawText);
  }
  if (ext === '.xml') {
    return extractXmlText(rawText);
  }

  // .txt, .md fallback
  return chunkPlainText(rawText, 'Overview');
}

/**
 * Extracts questionnaire items from non-spreadsheet files (PDF, DOCX, TXT, MD)
 * so customers can upload RFP documents directly, not just Excel spreadsheets!
 */
export async function parseQuestionsFromDocument(
  buffer: Buffer,
  fileName: string
): Promise<ParsedSheet> {
  const sections = await extractDocumentSections(buffer, fileName);
  const fullText = sections.map((s) => s.text).join('\n');

  const lines = fullText
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    // Also split numbered sentences merged onto one line in PDFs
    .flatMap((line) => line.split(/(?<=[.?!])\s+(?=\d{1,3}[.)]\s+[A-Z])/))
    .map((l) => l.replace(/^(\d{1,3}[.)]|[-*•]|Q\d*[:.)])\s*/i, '').trim())
    .filter((l) => l.length >= 14);

  const detectedQuestions = lines.filter(
    (l) =>
      l.endsWith('?') ||
      /^(do you|does your|how do|how does|how long|how often|what is|what are|are you|will you|can you|please describe|explain how|describe your|list your|provide details)/i.test(
        l
      )
  );

  // Deduplicate while keeping order
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const q of detectedQuestions.length > 0 ? detectedQuestions : lines.slice(0, 40)) {
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(q);
  }

  if (unique.length === 0) {
    throw new Error(
      `Could not find any questions in "${fileName}". Try uploading a spreadsheet or a document containing numbered or "?" questions.`
    );
  }

  return {
    sheetName: path.basename(fileName),
    columns: ['ID', 'Category', 'Question', 'Priority'],
    questionColumn: 'Question',
    rows: unique.map((q, idx) => ({
      rowIndex: idx + 1,
      externalId: `Q-${String(idx + 1).padStart(2, '0')}`,
      category: 'Extracted',
      priority: 'Medium',
      question: q,
      originalRowData: { ID: `Q-${String(idx + 1).padStart(2, '0')}`, Question: q },
    })),
  };
}

/**
 * Helper to validate and normalize uploaded spreadsheet buffers (.xlsx, .xls, .csv, .tsv)
 */
export function parseAnySpreadsheet(buffer: Buffer, fileName: string) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.tsv') {
    return XLSX.read(buffer.toString('utf-8'), { type: 'string', FS: '\t' });
  }
  return XLSX.read(buffer, { type: 'buffer' });
}
