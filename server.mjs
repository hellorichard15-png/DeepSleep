import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLEEP_SYSTEM_PROMPT } from './system-prompt.mjs';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const PORT = Number.parseInt(process.env.PORT || '4173', 10);
const HOST = process.env.HOST || '127.0.0.1';
const UPSTREAM_BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');

const ALLOWED_MODELS = new Set(['deepseek-flash', 'deepseek-v4-pro']);
const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 12_000;
const MAX_CONTEXT_CHARS = 140_000;
const MAX_CONTEXT_MESSAGES = 60;

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.json', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.woff2', 'font/woff2'],
]);

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const CONTENT_SECURITY_POLICY = [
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

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendApiError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function waitForDrainOrClose(res) {
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

function extractApiKey(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return '';
  const key = match[1].trim();
  // Keys are sent as a Bearer token: reject whitespace, control characters and oversized input.
  return /^[\x21-\x7E]{10,300}$/.test(key) ? key : '';
}

async function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new ApiError(415, 'unsupported_media_type', '请求格式有误，请刷新页面后重试。');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(413, 'payload_too_large', '消息内容太长了，请精简后再试。');
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new ApiError(400, 'invalid_json', '请求格式有误，请刷新页面后重试。');
  }
}

function validateChatPayload(payload) {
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

async function mapUpstreamError(response) {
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

async function handleVerify(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { code: 'method_not_allowed', message: '不支持的请求方式。' } }, { Allow: 'POST' });
    return;
  }

  const key = extractApiKey(req);
  if (!key) {
    sendApiError(res, 401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
    return;
  }

  // Consume and validate the small JSON body so malformed cross-origin requests fail early.
  await readJsonBody(req);

  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM_BASE}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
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
    throw await mapUpstreamError(upstream);
  }
  await upstream.body?.cancel().catch(() => {});
  sendJson(res, 200, { ok: true });
}

async function handleChat(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { code: 'method_not_allowed', message: '不支持的请求方式。' } }, { Allow: 'POST' });
    return;
  }

  const key = extractApiKey(req);
  if (!key) {
    sendApiError(res, 401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
    return;
  }

  const payload = await readJsonBody(req);
  const { model, thinking, messages } = validateChatPayload(payload);
  const upstreamPayload = {
    model,
    messages: [{ role: 'system', content: SLEEP_SYSTEM_PROMPT }, ...messages],
    thinking: { type: thinking ? 'enabled' : 'disabled' },
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: thinking ? 16_384 : 4_096,
  };
  if (thinking) upstreamPayload.reasoning_effort = 'high';

  const controller = new AbortController();
  let connectTimedOut = false;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    controller.abort();
  }, 30_000);
  const abortOnDisconnect = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', abortOnDisconnect);

  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(upstreamPayload),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(connectTimer);
    res.off('close', abortOnDisconnect);
    if (res.destroyed || req.destroyed) return;
    if (connectTimedOut) {
      throw new ApiError(504, 'upstream_timeout', 'DeepSeek 响应超时了，请稍后重试。');
    }
    throw new ApiError(502, 'upstream_unreachable', '无法连接 DeepSeek，请检查网络后重试。');
  }
  clearTimeout(connectTimer);

  if (!upstream.ok) {
    res.off('close', abortOnDisconnect);
    throw await mapUpstreamError(upstream);
  }
  if (!upstream.body) {
    res.off('close', abortOnDisconnect);
    throw new ApiError(502, 'empty_upstream', 'DeepSeek 没有返回内容，请稍后重试。');
  }

  res.writeHead(200, {
    ...BASE_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  // Flush headers immediately so the browser starts reading the stream right away.
  res.flushHeaders?.();

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.destroyed) {
        await reader.cancel().catch(() => {});
        break;
      }
      if (!res.write(Buffer.from(value)) && !(await waitForDrainOrClose(res))) break;
    }
    if (!res.writableEnded) res.end();
  } catch (error) {
    if (!res.destroyed && !controller.signal.aborted) {
      console.warn('[DeepSleep] chat stream interrupted:', error?.name || 'unknown');
    }
    if (!res.writableEnded) res.end();
  } finally {
    res.off('close', abortOnDisconnect);
    controller.abort();
  }
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {
      ...BASE_HEADERS,
      Allow: 'GET, HEAD',
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end('Method Not Allowed');
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const filePath = resolve(PUBLIC_DIR, relativePath);
  const insidePublicDir = filePath === PUBLIC_DIR || filePath.startsWith(`${PUBLIC_DIR}${sep}`);
  if (!insidePublicDir) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  let info;
  try {
    info = await stat(filePath);
  } catch {
    info = null;
  }
  if (!info || !info.isFile()) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const data = await readFile(filePath);
  const ext = extname(filePath).toLowerCase();
  const headers = {
    ...BASE_HEADERS,
    'Content-Type': MIME_TYPES.get(ext) || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=0, must-revalidate',
  };
  if (ext === '.html') {
    headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = createServer(async (req, res) => {
  let pathname = '/';
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    pathname = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (pathname === '/api/verify') {
      await handleVerify(req, res);
      return;
    }
    if (pathname === '/api/chat') {
      await handleChat(req, res);
      return;
    }
    if (pathname.startsWith('/api/')) {
      throw new ApiError(404, 'not_found', '接口不存在。');
    }
    await serveStatic(req, res, pathname);
  } catch (error) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (error instanceof ApiError) {
      sendApiError(res, error.status, error.code, error.message);
      return;
    }
    console.error('[DeepSleep] unexpected request failure:', error?.message || error);
    sendApiError(res, 500, 'internal_error', '服务暂时开小差了，请稍后重试。');
  }
});

server.on('clientError', (error, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  if (error?.code !== 'ECONNRESET') console.warn('[DeepSleep] client connection error:', error?.code || 'unknown');
});

server.listen(PORT, HOST, () => {
  console.log(`DeepSleep is ready at http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
