export type AiProvider = 'gemini' | 'groq';

export interface AiSettings {
  provider: AiProvider;
  gemini: { model: string; apiKey: string };
  groq: { model: string; apiKey: string };
}

export const AI_PROVIDERS: Record<
  AiProvider,
  { label: string; keyUrl: string; keyPrefix: string; models: string[]; note: string }
> = {
  gemini: {
    label: 'Google Gemini',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPrefix: 'AIza...',
    models: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    note: 'Reads PDFs and scanned Bangla circulars directly. Recommended for circular extraction.',
  },
  groq: {
    label: 'Groq',
    keyUrl: 'https://console.groq.com/keys',
    keyPrefix: 'gsk_...',
    models: ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
    note: 'Very fast. PDFs are sent as images of the first 3 pages, so PDFs and images need the vision model qwen/qwen3.8-27b; the other models only work with pasted text. The free tier allows ~8,000 tokens per minute, which large circulars can exceed.',
  },
};

const STORAGE_KEY = 'jobvault.aiSettings';

/**
 * Reads the AI settings saved in this browser, or saves `next` first when given.
 * Extraction requires an API key for the active provider; a blank model uses the provider default.
 */
export function aiSettings(next?: AiSettings): AiSettings {
  if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  let saved: any = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    saved = {};
  }
  return {
    provider: saved.provider === 'groq' ? 'groq' : 'gemini',
    gemini: { model: '', apiKey: '', ...saved.gemini },
    groq: { model: '', apiKey: '', ...saved.groq },
  };
}
