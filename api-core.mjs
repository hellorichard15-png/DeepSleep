/**
 * Runtime-neutral DeepSleep API rules shared by the local Node server and the
 * Cloudflare Worker. Only Web-standard APIs belong here so both runtimes stay
 * in lockstep on validation, the sleep-only system prompt and upstream errors.
 */
import { SLEEP_SYSTEM_PROMPT } from './system-prompt.mjs';

export const ALLOWED_MODELS = new Set(['deepseek-flash', 'deepseek-v4-pro']);
export const DEFAULT_UPSTREAM_BASE = 'https://api.deepseek.com';
export const MAX_BODY_BYTES = 512 * 1024;
export const MAX_MESSAGE_CHARS = 12_000;
export const MAX_CONTEXT_CHARS = 140_000;
export const MAX_CONTEXT_MESSAGES = 60;

export const BASE_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function normalizeBaseUrl(baseUrl) {
  const value = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : DEFAULT_UPSTREAM_BASE;
  return value.replace(/\/+$/, '');
}

export function extractApiKey(header) {
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return '';
  const key = match[1].trim();
  // Keys are sent as a Bearer token: reject whitespace, control characters and oversized input.
  return /^[\x21-\x7E]{10,300}$/.test(key) ? key : '';
}

export function parseJsonPayload(rawText) {
  if (!rawText) return {};
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new ApiError(400, 'invalid_json', '请求格式有误，请刷新页面后重试。');
  }
}

export function validateChatPayload(payload) {
  const model = payload.model;
  if (!ALLOWED_MODELS.has(model)) {
    throw new ApiError(400, 'invalid_model', '所选模型不可用，请刷新页面后重试。');
  }
  const thinking = payload.thinking === true;
  if (!Array.isArray(payload.messages)) {
    throw new ApiError(400, 'invalid_messages', '消息格式有误，请刷新页面后重试。');
  }

  let messages = [];
  for (const item of payload.messages) {
    if (!item || typeof item !== 'object') continue;
    if (item.role !== 'user' && item.role !== 'assistant') continue;
    if (typeof item.content !== 'string') continue;
    const content = item.content.replace(/\u0000/g, '').trim();
    if (!content) continue;
    messages.push({ role: item.role, content: content.slice(0, MAX_MESSAGE_CHARS) });
  }

  // The browser may only contribute user/assistant turns. The system prompt is always
  // prepended below, so a client can never replace or remove the sleep-only rules.
  const firstUser = messages.findIndex((item) => item.role === 'user');
  if (firstUser === -1) {
    throw new ApiError(400, 'invalid_messages', '请先输入一条消息。');
  }
  messages = messages.slice(firstUser).slice(-MAX_CONTEXT_MESSAGES);

  let totalChars = messages.reduce((total, item) => total + item.content.length, 0);
  while (totalChars > MAX_CONTEXT_CHARS && messages.length > 1) {
    const removed = messages.shift();
    totalChars -= removed.content.length;
    while (messages.length > 0 && messages[0].role !== 'user') {
      totalChars -= messages.shift().content.length;
    }
  }

  while (messages.length > 0 && messages[0].role !== 'user') messages.shift();
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    throw new ApiError(400, 'invalid_messages', '消息顺序有误，请重新发送一次。');
  }

  return { model, thinking, messages };
}

export function buildChatCompletionPayload({ model, thinking, messages }) {
  const upstreamPayload = {
    model,
    messages: [{ role: 'system', content: SLEEP_SYSTEM_PROMPT }, ...messages],
    thinking: { type: thinking ? 'enabled' : 'disabled' },
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: thinking ? 16_384 : 4_096,
  };
  if (thinking) upstreamPayload.reasoning_effort = 'high';
  return upstreamPayload;
}

export function buildChatUpstreamRequest({ apiKey, baseUrl, model, thinking, messages }) {
  const payload = buildChatCompletionPayload({ model, thinking, messages });
  return {
    url: `${normalizeBaseUrl(baseUrl)}/chat/completions`,
    init: {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
    },
  };
}

export async function verifyKeyWithUpstream({ apiKey, baseUrl }) {
  let upstream;
  try {
    upstream = await fetch(`${normalizeBaseUrl(baseUrl)}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw new ApiError(
      timedOut ? 504 : 502,
      timedOut ? 'upstream_timeout' : 'upstream_unreachable',
      timedOut ? '连接 DeepSeek 超时了，请检查网络后重试。' : '无法连接 DeepSeek，请检查网络后重试。',
    );
  }

  if (!upstream.ok) {
    throw await upstreamResponseToError(upstream);
  }
  await upstream.body?.cancel().catch(() => {});
  return true;
}

export async function upstreamResponseToError(response) {
  let details = null;
  try {
    details = await response.json();
  } catch {
    // Upstream may return plain text or HTML; never echo it to the browser.
  }
  const upstreamCode = details?.error?.code || details?.error?.type || 'unknown';
  console.warn(`[DeepSleep] upstream returned ${response.status} (${String(upstreamCode).slice(0, 80)})`);

  if (response.status === 401) {
    return new ApiError(401, 'invalid_api_key', 'API Key 无效或已失效，请检查后重试。');
  }
  if (response.status === 402) {
    return new ApiError(402, 'insufficient_balance', 'DeepSeek 账户余额不足，请充值后再试。');
  }
  if (response.status === 429) {
    return new ApiError(429, 'rate_limited', '请求太频繁了，请稍等片刻再试。');
  }
  if (response.status === 400 || response.status === 422) {
    return new ApiError(400, 'bad_request', '这次请求没有被接受，请调整内容后重试。');
  }
  if (response.status === 404) {
    return new ApiError(502, 'upstream_not_found', 'DeepSeek 接口暂不可用，请稍后重试。');
  }
  return new ApiError(502, 'upstream_unavailable', 'DeepSeek 服务暂时不可用，请稍后重试。');
}
