import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApiError,
  BASE_HEADERS,
  CONTENT_SECURITY_POLICY,
  MAX_BODY_BYTES,
  buildChatUpstreamRequest,
  extractApiKey,
  parseJsonPayload,
  upstreamResponseToError,
  validateChatPayload,
  verifyKeyWithUpstream,
} from './api-core.mjs';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const PORT = Number.parseInt(process.env.PORT || '4173', 10);
const HOST = process.env.HOST || '127.0.0.1';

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
  return parseJsonPayload(Buffer.concat(chunks).toString('utf8'));
}

async function handleVerify(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { code: 'method_not_allowed', message: '不支持的请求方式。' } }, { Allow: 'POST' });
    return;
  }

  const key = extractApiKey(req.headers.authorization);
  if (!key) {
    sendApiError(res, 401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
    return;
  }

  // Consume and validate the small JSON body so malformed cross-origin requests fail early.
  await readJsonBody(req);

  await verifyKeyWithUpstream({ apiKey: key, baseUrl: process.env.DEEPSEEK_BASE_URL });
  sendJson(res, 200, { ok: true });
}

async function handleChat(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { code: 'method_not_allowed', message: '不支持的请求方式。' } }, { Allow: 'POST' });
    return;
  }

  const key = extractApiKey(req.headers.authorization);
  if (!key) {
    sendApiError(res, 401, 'invalid_api_key_format', '请输入有效的 DeepSeek API Key。');
    return;
  }

  const payload = await readJsonBody(req);
  const upstreamRequest = buildChatUpstreamRequest({
    apiKey: key,
    baseUrl: process.env.DEEPSEEK_BASE_URL,
    ...validateChatPayload(payload),
  });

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
    upstream = await fetch(upstreamRequest.url, {
      ...upstreamRequest.init,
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
    throw await upstreamResponseToError(upstream);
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
  // Deployment metadata for Cloudflare static assets is not part of the app.
  const firstSegment = relativePath.split(/[\\/]/)[0];
  if (firstSegment.startsWith('.') || firstSegment === '_headers') {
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
