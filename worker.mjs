/**
 * Cloudflare Worker entry point for DeepSleep.
 *
 * Static files live in ./public and are served by Cloudflare's Assets binding.
 * Only /api/* is routed through this Worker first (see wrangler.jsonc); all API
 * validation, prompt injection and upstream fetch logic is shared with the
 * local Node server via api-core.mjs.
 */
import {
  ApiError,
  BASE_HEADERS,
  MAX_BODY_BYTES,
  buildChatUpstreamRequest,
  extractApiKey,
  parseJsonPayload,
  upstreamResponseToError,
  validateChatPayload,
  verifyKeyWithUpstream,
} from './api-core.mjs';

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

function errorResponse(status, code, message, extraHeaders = {}) {
  return jsonResponse({ error: { code, message } }, status, extraHeaders);
}

function methodNotAllowed() {
  return errorResponse(405, 'method_not_allowed', '不支持的请求方式。', { Allow: 'POST' });
}

async function readJsonRequest(request) {
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new ApiError(415, 'unsupported_media_type', '请求格式有误，请刷新页面后重试。');
  }

  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new ApiError(413, 'payload_too_large', '消息内容太长了，请精简后再试。');
  }
  if (!request.body) return {};

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new ApiError(413, 'payload_too_large', '消息内容太长了，请精简后再试。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) return {};
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return parseJsonPayload(new TextDecoder().decode(merged));
}

async function handleVerify(request, env) {
  if (request.method !== 'POST') return methodNotAllowed();

  const key = extractApiKey(request.headers.get('Authorization'));
  if (!key) {
    throw new ApiError(401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
  }

  // Parse the small JSON body so malformed requests fail before touching upstream.
  await readJsonRequest(request);
  await verifyKeyWithUpstream({ apiKey: key, baseUrl: env?.DEEPSEEK_BASE_URL });
  return jsonResponse({ ok: true });
}

async function handleChat(request, env) {
  if (request.method !== 'POST') return methodNotAllowed();

  const key = extractApiKey(request.headers.get('Authorization'));
  if (!key) {
    throw new ApiError(401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
  }

  const payload = await readJsonRequest(request);
  const upstreamRequest = buildChatUpstreamRequest({
    apiKey: key,
    baseUrl: env?.DEEPSEEK_BASE_URL,
    ...validateChatPayload(payload),
  });

  const controller = new AbortController();
  let connectTimedOut = false;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    controller.abort();
  }, 30_000);
  const abortOnDisconnect = () => controller.abort();
  request.signal?.addEventListener('abort', abortOnDisconnect, { once: true });

  let upstream;
  try {
    upstream = await fetch(upstreamRequest.url, {
      ...upstreamRequest.init,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(connectTimer);
    request.signal?.removeEventListener('abort', abortOnDisconnect);
    if (connectTimedOut) {
      throw new ApiError(504, 'upstream_timeout', 'DeepSeek 响应超时了，请稍后重试。');
    }
    throw new ApiError(502, 'upstream_unreachable', '无法连接 DeepSeek，请检查网络后重试。');
  }
  clearTimeout(connectTimer);

  if (!upstream.ok) {
    request.signal?.removeEventListener('abort', abortOnDisconnect);
    throw await upstreamResponseToError(upstream);
  }
  if (!upstream.body) {
    request.signal?.removeEventListener('abort', abortOnDisconnect);
    throw new ApiError(502, 'empty_upstream', 'DeepSeek 没有返回内容，请稍后重试。');
  }

  const headers = new Headers(BASE_HEADERS);
  headers.set('Content-Type', 'text/event-stream; charset=utf-8');
  headers.set('Cache-Control', 'no-cache, no-store, no-transform');
  headers.set('X-Accel-Buffering', 'no');
  // Pass the upstream ReadableStream straight through: no full-response buffering
  // and minimal CPU time (streaming I/O does not consume the Workers CPU budget).
  return new Response(upstream.body, { status: 200, headers });
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/verify') return await handleVerify(request, env);
      if (url.pathname === '/api/chat') return await handleChat(request, env);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return errorResponse(404, 'not_found', '接口不存在。');
      }

      // In production Cloudflare serves matching static assets before the Worker
      // runs (run_worker_first is only /api/*). This fallback keeps the Worker
      // self-contained for local tests and direct invocations.
      if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        return env.ASSETS.fetch(request);
      }
      return new Response('Not Found', {
        status: 404,
        headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    } catch (error) {
      if (error instanceof ApiError) {
        return errorResponse(error.status, error.code, error.message);
      }
      console.error('[DeepSleep] unexpected worker failure:', error?.message || error);
      return errorResponse(500, 'internal_error', '服务暂时开小差了，请稍后重试。');
    }
  },
};
