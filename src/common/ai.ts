import { BadRequestException } from '@nestjs/common';

/**
 * Shared AI provider settings.
 *
 * The AI runs through the OpenAI-compatible chat-completions API, pointed at
 * AI_BASE_URL with AI_API_KEY. Google's Gemini endpoint works this way, which
 * is why AI_BASE_URL can stay a plain OpenAI-style URL.
 */
const PLACEHOLDER = /your[-_ ]?|change[-_ ]?me|example|placeholder|xxxx/i;

function isPlaceholder(value: string | undefined): boolean {
  const v = (value ?? '').trim();
  return !v || PLACEHOLDER.test(v);
}

export interface AiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
}

export function aiConfig(): AiConfig {
  // First usable key wins — a leftover placeholder in AI_API_KEY must not hide a
  // real key in one of the other names.
  const apiKey =
    [process.env.AI_API_KEY, process.env.GEMINI_API_KEY, process.env.OPENAI_API_KEY]
      .map((value) => (value ?? '').trim())
      .find((value) => !isPlaceholder(value)) ?? '';

  const model = process.env.AI_MODEL || process.env.OPENAI_MODEL || 'gemini-3.5-flash-lite';
  const rawBase =
    process.env.AI_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    'https://generativelanguage.googleapis.com/v1beta/openai/';
  return {
    apiKey,
    // The SDK appends /chat/completions itself; a trailing slash becomes // and 404s.
    baseURL: rawBase.replace(/\/+$/, ''),
    model,
  };
}

/**
 * Pull the first JSON object/array out of a model reply. Models like to wrap
 * JSON in ``` fences or add a sentence before it even when told not to.
 */
export function parseJsonBlock(text: string): any | null {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.search(/[{[]/);
  if (start < 0) return null;
  const open = cleaned[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One chat call that must come back as JSON. Rate limits and server errors are
 * retried; a rejected key or refused model fails fast with a useful message.
 */
export async function askAiJson(
  messages: any[],
  opts: { temperature?: number; maxAttempts?: number } = {},
): Promise<any> {
  const cfg = aiConfig();
  if (!cfg.apiKey) {
    throw new BadRequestException('AI is not configured. Add AI_API_KEY to the backend environment.');
  }

  const OpenAI = require('openai');
  const Client = OpenAI.default ?? OpenAI;
  const client = new Client({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });

  const attempts = opts.maxAttempts ?? 3;
  let status: number | undefined;
  let detail = 'unknown error';

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await client.chat.completions.create({
        model: cfg.model,
        temperature: opts.temperature ?? 0.2,
        messages,
      });
      const parsed = parseJsonBlock(res?.choices?.[0]?.message?.content ?? '');
      if (parsed) return parsed;
      status = undefined;
      detail = 'the reply contained no readable JSON';
    } catch (e: any) {
      status = e?.status ?? e?.response?.status;
      detail = e?.message ?? 'unknown error';
    }

    const worthRetrying = status === undefined || status === 429 || status >= 500;
    if (!worthRetrying || attempt === attempts) break;
    await delay(1500 * attempt);
  }

  if (status === 401) {
    throw new BadRequestException(
      `The AI provider rejected the key (401) at ${cfg.baseURL}. Check AI_API_KEY.`,
    );
  }
  if (status === 403) {
    throw new BadRequestException(
      `The AI provider refused the request (403) at ${cfg.baseURL} for "${cfg.model}". ` +
      'Check AI_API_KEY, AI_BASE_URL and AI_MODEL together.',
    );
  }
  if (status === 429) {
    throw new BadRequestException(
      `The AI provider is still rate-limiting this key (429) on "${cfg.model}". Try again shortly.`,
    );
  }
  throw new BadRequestException(`AI request failed on "${cfg.model}": ${detail}`);
}
