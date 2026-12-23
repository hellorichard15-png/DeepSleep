import { createServer } from 'node:http';

const PORT = Number.parseInt(process.env.MOCK_UPSTREAM_PORT || '4319', 10);
const HOST = '127.0.0.1';
const VALID_KEY_PREFIX = 'sk-deepsleep-';
const requests = [];

const SLEEP_ANSWER = [
  '先别急着“逼自己睡着”——越努力入睡，大脑往往越清醒。可以先从这几件小事开始：',
  '',
  '### 今晚就能试试',
  '1. **给身体一个降速信号**：睡前 30–60 分钟把灯光调暗，暂时放下手机，做几轮缓慢呼吸：吸气 4 秒、呼气 6 秒，重复 5 次。',
  '2. **20 分钟规则**：躺下约 20 分钟仍很清醒，就起身到昏暗处做点安静的事，有困意再回床上。别在床上和清醒“较劲”。',
  '3. **把担心留在纸面上**：睡前花 5 分钟写下明天要做的事，告诉自己“已经记下了”，不用现在解决。',
  '',
  '### 一个小提醒',
  '白天尽量在固定时间起床，下午晚些时候少喝咖啡或浓茶；今晚不必追求“立刻睡好”，先让身体重新把床和困意联系起来。',
  '',
  '如果这种情况每周出现 3 次以上、持续超过 3 个月，或明显影响白天状态，建议到睡眠门诊做进一步评估。',
  '',
  '你这种情况大概持续多久了？',
].join('\n');

const REFUSAL = '我是 DeepSleep，只陪你聊睡眠与作息。最近睡得怎么样？';
const REASONING = '先确认问题范围：用户问的是睡眠相关困扰。接下来先给今晚可执行的建议，再提醒就医边界，最后只追问一个关键信息。回答要保持温和、简洁。';
const NON_SLEEP_PATTERN = /帮我.{0,6}(写|翻译|查|推荐)|python|javascript|股票|天气|新闻|写一首|写首诗|笑话|作文|数学题/i;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function isAuthorized(req) {
  const auth = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return Boolean(match && match[1].startsWith(VALID_KEY_PREFIX) && match[1].length >= 20);
}

function wait(ms, res) {
  return new Promise((resolve) => {
    if (res.destroyed) return resolve(false);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.off('close', onClose);
      resolve(value);
    };
    const onClose = () => finish(false);
    const timer = setTimeout(() => finish(!res.destroyed), ms);
    res.once('close', onClose);
  });
}

function grouped(text, groupSize) {
  const characters = Array.from(text);
  const groups = [];
  for (let index = 0; index < characters.length; index += groupSize) {
    groups.push(characters.slice(index, index + groupSize).join(''));
  }
  return groups;
}

function baseChunk(extra = {}) {
  return {
    id: 'chatcmpl-mock-deepsleep',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'deepseek-flash',
    ...extra,
  };
}

function writeChunk(res, payload) {
  if (!res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function streamChat(req, res, payload) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');
  const prompt = typeof lastUser?.content === 'string' ? lastUser.content : '';

  if (prompt.includes('[MOCK_401]')) {
    sendJson(res, 401, { error: { message: 'Authentication Fails', type: 'authentication_error', code: 'invalid_api_key' } });
    return;
  }
  if (prompt.includes('[MOCK_429]')) {
    sendJson(res, 429, { error: { message: 'Rate limit reached', type: 'rate_limit_error', code: 'rate_limit_exceeded' } });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  const slow = prompt.includes('【慢速】');
  const thinking = payload.thinking?.type === 'enabled';
  const isNonSleep = NON_SLEEP_PATTERN.test(prompt);
  const answer = isNonSleep ? REFUSAL : SLEEP_ANSWER;
  const delay = slow ? 95 : 12;
  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  writeChunk(res, baseChunk({
    model: payload.model,
    choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
  }));

  if (thinking) {
    const reasoningGroups = grouped(`【针对问题】${prompt.slice(0, 18)}。${REASONING}`, slow ? 4 : 9);
    for (const value of reasoningGroups) {
      if (aborted || res.destroyed) return;
      writeChunk(res, baseChunk({
        model: payload.model,
        choices: [{ index: 0, delta: { reasoning_content: value }, finish_reason: null }],
      }));
      if (!(await wait(delay, res))) return;
    }
  }

  let contentGroups;
  if (slow) {
    const filler = '\u3000'.repeat(0);
    contentGroups = grouped(`${filler}可以先把呼吸放慢，把注意力放在脚底与床面的接触上。`.repeat(3), 3);
  } else {
    contentGroups = grouped(answer, 5);
  }
  for (const value of contentGroups) {
    if (aborted || res.destroyed) return;
    writeChunk(res, baseChunk({
      model: payload.model,
      choices: [{ index: 0, delta: { content: value }, finish_reason: null }],
    }));
    if (!(await wait(delay, res))) return;
  }

  if (aborted || res.destroyed) return;
  writeChunk(res, baseChunk({
    model: payload.model,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: thinking ? 462 : 318,
      completion_tokens: thinking ? 386 : 193,
      total_tokens: thinking ? 848 : 511,
    },
  }));
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (url.pathname === '/__requests') {
      sendJson(res, 200, { requests });
      return;
    }
    if (url.pathname === '/__reset' && req.method === 'POST') {
      requests.length = 0;
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/models' && req.method === 'GET') {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: { message: 'Authentication Fails', type: 'authentication_error', code: 'invalid_api_key' } });
        return;
      }
      sendJson(res, 200, {
        object: 'list',
        data: [{ id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-v4-pro', object: 'model' }],
      });
      return;
    }
    if (url.pathname === '/chat/completions' && req.method === 'POST') {
      const raw = await readBody(req);
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        sendJson(res, 400, { error: { message: 'Invalid JSON', type: 'invalid_request_error', code: 'invalid_json' } });
        return;
      }
      requests.push({
        method: req.method,
        path: url.pathname,
        authorization: req.headers.authorization || '',
        payload,
      });
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: { message: 'Authentication Fails', type: 'authentication_error', code: 'invalid_api_key' } });
        return;
      }
      await streamChat(req, res, payload);
      return;
    }
    sendJson(res, 404, { error: { message: 'Mock route not found' } });
  } catch (error) {
    if (!res.headersSent) sendJson(res, 500, { error: { message: String(error?.message || error) } });
    else if (!res.writableEnded) res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`mock upstream ready at http://${HOST}:${PORT}`);
});
