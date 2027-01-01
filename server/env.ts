import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';

dotenv.config();

export const ROOT_DIR = process.cwd();
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const KB_DIR = path.join(DATA_DIR, 'knowledge_base');
export const SAMPLE_DIR = path.join(DATA_DIR, 'sample_questionnaires');
export const STORAGE_DIR = path.join(DATA_DIR, 'storage');

for (const dir of [DATA_DIR, KB_DIR, SAMPLE_DIR, STORAGE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export interface RuntimeConfig {
  port: number;
  geminiApiKey?: string;
  geminiModel: string;
  openaiApiKey?: string;
  openaiModel: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbedModel: string;
  preferredMode: 'auto' | 'gemini' | 'openai' | 'ollama' | 'local';
}

let runtimeConfig: RuntimeConfig = {
  port: Number(process.env.PORT || 3001),
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash',
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || undefined,
  openaiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434',
  ollamaModel: process.env.OLLAMA_MODEL?.trim() || 'llama3.2',
  ollamaEmbedModel: process.env.OLLAMA_EMBED_MODEL?.trim() || 'nomic-embed-text',
  // Default to fast offline Hybrid RAG (users can opt into Ollama/Gemini/OpenAI in Settings or .env)
  preferredMode:
    process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY ? 'auto' : 'local',
};

export function getConfig(): RuntimeConfig {
  return runtimeConfig;
}

export function updateConfig(patch: Partial<RuntimeConfig>): RuntimeConfig {
  runtimeConfig = {
    ...runtimeConfig,
    ...patch,
    geminiApiKey:
      patch.geminiApiKey !== undefined
        ? patch.geminiApiKey.trim() || undefined
        : runtimeConfig.geminiApiKey,
    openaiApiKey:
      patch.openaiApiKey !== undefined
        ? patch.openaiApiKey.trim() || undefined
        : runtimeConfig.openaiApiKey,
  };
  return runtimeConfig;
}
