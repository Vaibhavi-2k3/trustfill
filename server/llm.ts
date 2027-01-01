import { getConfig } from './env.js';
import type { ConflictDetail, EngineStatus, RetrievalHit } from './types.js';

let cachedOllamaOk: { checkedAt: number; ok: boolean; model?: string } = {
  checkedAt: 0,
  ok: false,
};

async function checkOllama(): Promise<{ ok: boolean; model?: string }> {
  const now = Date.now();
  if (now - cachedOllamaOk.checkedAt < 30_000) return cachedOllamaOk;
  const cfg = getConfig();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${cfg.ollamaBaseUrl}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      cachedOllamaOk = { checkedAt: now, ok: false };
      return cachedOllamaOk;
    }
    const json = (await res.json()) as { models?: Array<{ name: string }> };
    const firstModel = json.models?.[0]?.name;
    cachedOllamaOk = { checkedAt: now, ok: Boolean(firstModel), model: firstModel };
    return cachedOllamaOk;
  } catch {
    cachedOllamaOk = { checkedAt: now, ok: false };
    return cachedOllamaOk;
  }
}

export async function detectEngineStatus(): Promise<EngineStatus> {
  const cfg = getConfig();
  const ollama = cfg.preferredMode === 'local' ? { ok: false } : await checkOllama();

  if (cfg.preferredMode === 'local') {
    const detected = await checkOllama();
    return {
      mode: 'local',
      label: 'Local Hybrid RAG (Fast)',
      model: 'Extractive Grounded Synthesizer',
      embeddingMode: 'BM25 + TF-IDF Cosine Vector',
      hasApiKey: false,
      ollamaDetected: detected.ok,
    };
  }
  if ((cfg.preferredMode === 'gemini' || cfg.preferredMode === 'auto') && cfg.geminiApiKey) {
    return {
      mode: 'gemini',
      label: 'Google Gemini + Hybrid RAG',
      model: cfg.geminiModel,
      embeddingMode: 'Hybrid BM25 + Vector',
      hasApiKey: true,
      ollamaDetected: ollama.ok,
    };
  }
  if ((cfg.preferredMode === 'openai' || cfg.preferredMode === 'auto') && cfg.openaiApiKey) {
    return {
      mode: 'openai',
      label: 'OpenAI + Hybrid RAG',
      model: cfg.openaiModel,
      embeddingMode: 'Hybrid BM25 + Vector',
      hasApiKey: true,
      ollamaDetected: ollama.ok,
    };
  }
  if ((cfg.preferredMode === 'ollama' || cfg.preferredMode === 'auto') && ollama.ok) {
    return {
      mode: 'ollama',
      label: 'Local Ollama + Hybrid RAG',
      model: ollama.model || cfg.ollamaModel,
      embeddingMode: 'Hybrid BM25 + Vector',
      hasApiKey: false,
      ollamaDetected: true,
    };
  }
  return {
    mode: 'local',
    label: 'Local Hybrid RAG (Offline)',
    model: 'Extractive Grounded Synthesizer',
    embeddingMode: 'BM25 + TF-IDF Cosine Vector',
    hasApiKey: false,
    ollamaDetected: false,
  };
}

async function callLLM(systemPrompt: string, userPrompt: string): Promise<string | null> {
  const cfg = getConfig();
  const status = await detectEngineStatus();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    if (status.mode === 'gemini' && cfg.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        cfg.geminiModel
      )}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 450 },
        }),
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    if (status.mode === 'openai' && cfg.openaiApiKey) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: cfg.openaiModel,
          temperature: 0.1,
          max_tokens: 450,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return json.choices?.[0]?.message?.content?.trim() || null;
    }

    if (status.mode === 'ollama') {
      const res = await fetch(`${cfg.ollamaBaseUrl}/api/chat`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: status.model,
          stream: false,
          options: { temperature: 0.1 },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const json = (await res.json()) as { message?: { content?: string } };
      return json.message?.content?.trim() || null;
    }
    clearTimeout(timer);
  } catch {
    return null;
  }
  return null;
}

function cleanMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitSentences(text: string): string[] {
  // Remove leading markdown/section title line that the chunker prepends
  const lines = text.split(/\r?\n/);
  const bodyLines = lines.length > 1 && lines[0].length < 85 && !/[.?!]$/.test(lines[0].trim())
    ? lines.slice(1)
    : lines;
  const cleaned = bodyLines
    .join('\n')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/^\s*Q:\s*.*$/gim, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r?\n/g, ' ');
  return cleaned
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
}

const STOP = new Set([
  'the', 'and', 'for', 'are', 'you', 'your', 'with', 'that', 'this', 'from', 'have', 'has',
  'how', 'what', 'when', 'where', 'who', 'why', 'does', 'do', 'can', 'will', 'all', 'any',
  'not', 'but', 'our', 'into', 'upon', 'per', 'their', 'about', 'which', 'been', 'also',
  'before', 'after', 'currently', 'provide', 'support', 'maintain', 'hold', 'organization',
  'customers', 'customer', 'data',
]);

function queryKeywords(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9.\-/ ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

function synthesizeLocalGroundedAnswer(
  question: string,
  hits: RetrievalHit[],
  conflicts: ConflictDetail[],
  missingTopics: string[]
): string {
  // Prioritize active authoritative policy/arch/dpa/trust chunks over stale past RFPs
  const authoritative = hits.filter((h) => h.chunk.metadata.docType !== 'past_rfp');
  const pool = authoritative.length > 0 ? authoritative : hits;

  const qTerms = new Set(queryKeywords(question));
  const candidateSentences: Array<{ text: string; score: number; docTag: string }> = [];
  const seen = new Set<string>();

  for (const hit of pool.slice(0, 4)) {
    const docTag = `${hit.chunk.metadata.docTitle} v${hit.chunk.metadata.version}`;
    const sentences = splitSentences(hit.chunk.text);
    for (const s of sentences) {
      const norm = s.toLowerCase().slice(0, 80);
      if (seen.has(norm)) continue;
      seen.add(norm);
      const lower = s.toLowerCase();
      let overlap = 0;
      for (const term of qTerms) {
        if (lower.includes(term)) overlap += term.length >= 4 ? 1.5 : 1;
      }
      // Bonus for concrete commitments, numbers, certifications
      if (/\b(soc 2|iso 27001|aes-256|tls 1\.[23]|gdpr|ccpa|saml|scim|mfa|rpo|rto|hipaa|fedramp|pci|hmac|byok|48 hours|30 days|72 hours|99\.9%|\$5|1 year|annual)\b/i.test(s)) {
        overlap += 0.9;
      }
      const score = overlap * 0.65 + hit.score * 5.0;
      candidateSentences.push({ text: s, score, docTag });
    }
  }

  candidateSentences.sort((a, b) => b.score - a.score);

  if (candidateSentences.length === 0) {
    return '[INSUFFICIENT EVIDENCE] No approved documentation was found to answer this question. Please route to the Security or Legal owner before responding.';
  }

  const picked: typeof candidateSentences = [];
  const usedTags = new Set<string>();
  for (const cand of candidateSentences) {
    if (picked.length >= 3) break;
    // Slight preference to include corroborating sentence from top hit
    if (picked.length >= 2 && cand.score < 2.2) break;
    picked.push(cand);
    usedTags.add(cand.docTag);
  }

  let draft = picked.map((p) => p.text).join(' ');

  if (conflicts.some((c) => c.type === 'policy_superseded' || c.type === 'numeric_mismatch' || c.type === 'status_mismatch')) {
    const first = conflicts[0];
    draft += ` [Note: Updated per ${first.newerSource}; supersedes older answer in ${first.olderSource}. Please confirm before external sharing.]`;
  }

  if (missingTopics.length > 0) {
    draft += ` [Action Required: Confirm ${missingTopics.join(', ')} with the designated owner before finalizing.]`;
  }

  const citations = [...usedTags].slice(0, 2).join('; ');
  if (citations) {
    draft += ` (Sources: ${citations})`;
  }

  return draft;
}

export async function generateGroundedAnswer(params: {
  question: string;
  hits: RetrievalHit[];
  conflicts: ConflictDetail[];
  missingTopics: string[];
}): Promise<{ answer: string; usedLlm: boolean }> {
  const { question, hits, conflicts, missingTopics } = params;

  if (hits.length === 0) {
    return {
      answer:
        '[INSUFFICIENT EVIDENCE] No approved security policy, architecture document, or past RFP matched this question. Please route to the Security/Legal owner.',
      usedLlm: false,
    };
  }

  const authoritativeContext = hits
    .filter((h) => h.chunk.metadata.docType !== 'past_rfp')
    .concat(hits.filter((h) => h.chunk.metadata.docType === 'past_rfp'))
    .slice(0, 5)
    .map(
      (h, i) =>
        `[${i + 1}] ${h.chunk.metadata.docTitle} v${h.chunk.metadata.version} (${h.chunk.metadata.docType}, effective ${h.chunk.metadata.effectiveDate}, section: ${h.chunk.metadata.section}):\n${cleanMarkdown(h.chunk.text)}`
    )
    .join('\n\n');

  const conflictNote =
    conflicts.length > 0
      ? `\nDetected conflicts / policy updates:\n${conflicts.map((c) => `- ${c.summary}`).join('\n')}`
      : '';

  const systemPrompt = [
    'You are an expert B2B SaaS Security Questionnaire & RFP Analyst.',
    'Answer strictly using ONLY the provided approved context.',
    'Always prefer active security/architecture/DPA/trust policies over older past RFP answers.',
    'Be concise, direct, professional, and enterprise-ready (2–4 sentences).',
    'Include inline source citations like (Source: Information Security Policy v2.1).',
    'If the context indicates custom review, missing pricing, or no standard policy (e.g., HIPAA BAA, BYOK pricing), explicitly state that human/Legal/Solutions Engineering review is required instead of guessing.',
    'Never fabricate certifications, pricing, or SLAs.',
  ].join(' ');

  const userPrompt = `Question: ${question}\n\nApproved Context:\n${authoritativeContext}${conflictNote}\n\nWrite the concise grounded vendor response:`;

  const llmOutput = await callLLM(systemPrompt, userPrompt);
  if (llmOutput) {
    return { answer: llmOutput, usedLlm: true };
  }

  return {
    answer: synthesizeLocalGroundedAnswer(question, hits, conflicts, missingTopics),
    usedLlm: false,
  };
}
