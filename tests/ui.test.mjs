import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const APP_PORT = 4182;
const MOCK_PORT = 4382;
const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
const CDP_URL = process.env.CHROME_CDP_URL || '';
const VALID_KEY = 'sk-deepsleep-ui-test-1234567890';
const PREVIEW_DIR = join(ROOT_DIR, 'preview');

const children = [];
const logPaths = new Map();
let browser = null;
let ownsBrowser = false;
let failed = false;
let currentStep = '';

function startProcess(name, script, environment) {
  const logPath = join(tmpdir(), `deepsleep-ui-${process.pid}-${name}.log`);
  const fd = openSync(logPath, 'w');
  logPaths.set(name, logPath);
  const child = spawn(process.execPath, [script], {
    cwd: ROOT_DIR,
    env: { ...process.env, ...environment },
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  closeSync(fd);
  children.push(child);
  return child;
}

async function waitForHttp(url, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Service did not start at ${url}: ${lastError?.message || 'timeout'}`);
}

async function step(name, callback) {
  currentStep = name;
  process.stdout.write(`  … ${name}\n`);
  await callback();
  process.stdout.write(`  ✓ ${name}\n`);
}

function watchPage(page, label) {
  const events = [];
  page.on('console', (message) => events.push({ type: message.type(), text: message.text() }));
  page.on('pageerror', (error) => events.push({ type: 'pageerror', text: error.message }));
  return { label, events };
}

function unexpectedBrowserErrors(events) {
  return events.filter((event) => (
    (event.type === 'error' || event.type === 'pageerror') &&
    !/Failed to load resource: the server responded with a status of 401/.test(event.text)
  ));
}

async function waitIdle(page, assistantCount) {
  await page.waitForFunction((count) => {
    const messages = [...document.querySelectorAll('.message.assistant')];
    return (
      document.body.dataset.streaming === 'false' &&
      messages.length === count &&
      messages[messages.length - 1]?.dataset.state === 'done'
    );
  }, assistantCount, { timeout: 20_000 });
}

async function waitToastGone(page) {
  const toast = page.locator('#toast');
  if (await toast.isVisible().catch(() => false)) {
    await toast.waitFor({ state: 'hidden', timeout: 7_000 }).catch(() => {});
  }
}

async function noHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert.ok(
    metrics.documentWidth <= metrics.viewport + 1,
    `horizontal overflow: document ${metrics.documentWidth}px vs viewport ${metrics.viewport}px`,
  );
}

async function getMockRequests() {
  const response = await fetch(`${MOCK_BASE}/__requests`);
  return (await response.json()).requests;
}

async function main() {
  mkdirSync(PREVIEW_DIR, { recursive: true });

  startProcess('mock', 'tests/mock-upstream.mjs', { MOCK_UPSTREAM_PORT: String(MOCK_PORT) });
  await waitForHttp(`${MOCK_BASE}/__requests`);
  startProcess('app', 'server.mjs', {
    PORT: String(APP_PORT),
    HOST: '127.0.0.1',
    DEEPSEEK_BASE_URL: MOCK_BASE,
  });
  await waitForHttp(`${APP_BASE}/`);

  if (CDP_URL) {
    // Attach to an already-running Chrome. This is also how the UI suite runs
    // inside the Windows workspace sandbox, where launching Chrome is blocked.
    browser = await chromium.connectOverCDP(CDP_URL);
  } else {
    const launchOptions = { headless: true };
    if (process.env.CHROME_PATH) launchOptions.executablePath = process.env.CHROME_PATH;
    else launchOptions.channel = 'chrome';
    browser = await chromium.launch(launchOptions);
    ownsBrowser = true;
  }
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
    colorScheme: 'dark',
  });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_BASE });
  } catch {
    // Clipboard assertions below are skipped if Chrome refuses the permission grant.
  }

  const page = await context.newPage();
  const desktopMonitor = watchPage(page, 'desktop');

  await step('首次进入：显示 API Key 引导并聚焦输入框', async () => {
    await page.goto(`${APP_BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector("html[data-ready='true']");
    await page.locator('#onboarding').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#onboardingTitle').innerText(), '开始你的晚安对话');
    assert.match(await page.title(), /^DeepSleep ·/);
    assert.match(await page.locator('.brand-on-art .brand-word').innerText(), /DeepSleep/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'apiKeyInput');
    assert.equal(await page.locator('#app').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.evaluate(() => document.getElementById('app').inert), true);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(PREVIEW_DIR, '01-onboarding-desktop.png') });
  });

  await step('API Key：格式校验、显示切换、无效 Key 报错、有效 Key 验证', async () => {
    await page.locator('#apiKeyInput').fill('sk-');
    await page.locator('#connectBtn').click();
    await page.locator('#keyError').waitFor({ state: 'visible' });
    assert.match(await page.locator('#keyError').innerText(), /格式/);

    await page.locator('#toggleKeyVisibility').click();
    assert.equal(await page.locator('#apiKeyInput').getAttribute('type'), 'text');
    assert.equal(await page.locator('#toggleKeyVisibility').getAttribute('aria-pressed'), 'true');
    await page.locator('#toggleKeyVisibility').click();
    assert.equal(await page.locator('#apiKeyInput').getAttribute('type'), 'password');

    await page.locator('#apiKeyInput').fill('sk-not-a-valid-deepsleep-key-123456');
    await page.locator('#connectBtn').click();
    await page.waitForFunction(() => document.getElementById('keyError')?.textContent.includes('无效'));
    await page.waitForFunction(() => !document.getElementById('connectBtn').disabled);
    assert.equal(await page.locator('#onboarding').isVisible(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('deepsleep.apiKey.v1')), null);

    await page.locator('#apiKeyInput').fill(VALID_KEY);
    await page.locator('#connectBtn').click();
    await page.locator('#onboarding').waitFor({ state: 'hidden', timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.streaming === 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('deepsleep.apiKey.v1')), VALID_KEY);
    assert.match(await page.locator('#keyStatus').innerText(), /本机保存/);
    assert.equal(await page.evaluate(() => document.getElementById('app').inert), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'messageInput');
    assert.equal(await page.locator('#toast').isVisible(), true);
    await page.screenshot({ path: join(PREVIEW_DIR, '02-connected-toast.png') });
    await waitToastGone(page);
  });

  await step('欢迎页：DeepSeek 风格首页、四个睡眠示例问题与发送按钮状态', async () => {
    assert.equal(await page.locator('#welcomeScreen').isVisible(), true);
    assert.match(await page.locator('#welcomeScreen .welcome-eyebrow').innerText(), /DeepSleep/);
    assert.match(await page.locator('.sidebar .brand-word').innerText(), /DeepSleep/);
    assert.match(await page.locator('#messageInput').getAttribute('placeholder'), /DeepSleep/);
    assert.equal(await page.locator('#welcomeScreen .suggestion-card').count(), 4);
    assert.equal(await page.locator('#menuBtn').isVisible(), false);
    assert.equal(await page.locator('#sidebarClose').isVisible(), false);
    assert.equal(await page.locator('#sendBtn').isDisabled(), true);
    assert.equal(await page.locator('#composerShell').evaluate((element) => element.classList.contains('is-streaming')), false);
    await page.locator('#messageInput').fill('我最近总是睡不好');
    assert.equal(await page.locator('#sendBtn').isEnabled(), true);
    await page.locator('#messageInput').fill('');
    assert.equal(await page.locator('#sendBtn').isDisabled(), true);
    await noHorizontalOverflow(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(PREVIEW_DIR, '03-welcome-desktop.png') });
  });

  await step('普通问答：示例问题流式输出、Markdown 渲染与标题生成', async () => {
    await page.locator('#welcomeScreen .suggestion-card').first().click();
    await page.waitForFunction(() => document.body.dataset.streaming === 'true');
    await waitIdle(page, 1);
    assert.match(await page.locator('.message.user .user-bubble').innerText(), /躺下很久还是睡不着/);
    const assistantText = await page.locator('.message.assistant .message-body').innerText();
    assert.match(assistantText, /20 分钟规则/);
    assert.match(assistantText, /今晚就能试试/);
    assert.equal(await page.locator('.message.assistant .message-body h4').count(), 2);
    assert.equal(await page.locator('.message.assistant .message-body ol > li').count(), 3);
    assert.match(await page.locator('#topbarTitle').innerText(), /入睡困难的小方法/);
    assert.match(await page.locator('.history-row.active .history-title').innerText(), /入睡困难的小方法/);
    assert.equal(await page.locator('#historyCount').innerText(), '1');
    assert.match(await page.locator('.message.assistant .model-tag').innerText(), /DeepSeek Flash/);
    assert.equal(await page.locator('.message.assistant [data-action="copy"]').isVisible(), true);
    assert.equal(await page.locator('.message.assistant [data-action="regenerate"]').isVisible(), true);
    const lastRequest = (await getMockRequests()).at(-1);
    assert.match(lastRequest.payload.messages[0].content, /不得回答任何非睡眠问题/);
    assert.equal(lastRequest.payload.thinking.type, 'disabled');
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(PREVIEW_DIR, '04-sleep-chat-desktop.png') });
  });

  await step('复制回答：剪贴板内容正确且出现提示', async () => {
    await page.locator('.message.assistant [data-action="copy"]').click();
    await page.waitForFunction(() => !document.getElementById('toast').hidden && document.getElementById('toastMessage').textContent.includes('已复制'));
    const copied = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
    if (copied) assert.match(copied, /20 分钟规则/);
    await waitToastGone(page);
  });

  await step('非睡眠问题：页面展示简短拒答并回到睡眠话题', async () => {
    await page.locator('#messageInput').fill('帮我写一段 Python 快速排序代码');
    await page.locator('#messageInput').press('Enter');
    await page.waitForFunction(() => document.body.dataset.streaming === 'true');
    await waitIdle(page, 2);
    const lastAssistant = page.locator('.message.assistant').last();
    const reply = (await lastAssistant.locator('.message-body').innerText()).trim();
    assert.equal(reply, '我是 DeepSleep，只陪你聊睡眠与作息。最近睡得怎么样？');
    assert.equal(await lastAssistant.locator('.message-name').innerText(), 'DeepSleep');
    assert.ok(!reply.includes('Python') && !reply.includes('快速排序'));
    assert.equal(await page.locator('.message.user').count(), 2);
    await page.waitForTimeout(220);
    await page.screenshot({ path: join(PREVIEW_DIR, '05-refusal-desktop.png') });
  });

  await step('深度思考：切换模型、显示思考过程并可展开，完成后自动收起', async () => {
    await page.locator('#newChatBtn').click();
    await page.waitForFunction(() => !document.getElementById('chatScroll').classList.contains('has-messages'));
    assert.equal(await page.locator('#welcomeScreen').isVisible(), true);

    await page.locator('#thinkingToggle').click();
    assert.equal(await page.locator('#thinkingToggle').getAttribute('aria-checked'), 'true');
    await page.locator('#modelBtn').click();
    await page.locator('#modelMenu').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#modelMenu .model-option').count(), 2);
    await page.locator('#modelMenu .model-option[data-model="deepseek-v4-pro"]').click();
    assert.equal(await page.locator('#modelButtonLabel').innerText(), 'DeepSeek Pro');
    assert.equal(await page.locator('#modelMenu').isVisible(), false);
    assert.equal(await page.locator('#modelBtn').getAttribute('aria-expanded'), 'false');

    await page.evaluate(() => {
      window.__sawLiveThinking = false;
      window.__thinkingObserver = new MutationObserver(() => {
        if (document.querySelector('.reasoning.expanded.thinking')) window.__sawLiveThinking = true;
      });
      window.__thinkingObserver.observe(document.getElementById('messages'), {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });
    await page.locator('#messageInput').fill('晚上运动太晚会影响睡眠吗？');
    await page.locator('#messageInput').press('Enter');
    await page.waitForFunction(() => document.body.dataset.streaming === 'true');
    await waitIdle(page, 1);
    assert.equal(await page.evaluate(() => {
      window.__thinkingObserver?.disconnect();
      return window.__sawLiveThinking;
    }), true);
    assert.equal(await page.locator('.reasoning').isVisible(), true);
    assert.match(await page.locator('.message.assistant .model-tag').innerText(), /DeepSeek Pro/);
    assert.equal(await page.locator('.reasoning-label').innerText(), '已深度思考');
    assert.equal(await page.locator('.reasoning').evaluate((element) => element.classList.contains('expanded')), false);
    assert.equal(await page.locator('.reasoning-toggle').getAttribute('aria-expanded'), 'false');
    assert.match(await page.locator('.reasoning-body').textContent(), /先确认问题范围/);
    assert.equal(await page.locator('.message.assistant .msg-action[data-action="copy"]').isVisible(), true);

    await page.locator('.reasoning-toggle').click();
    assert.equal(await page.locator('.reasoning').evaluate((element) => element.classList.contains('expanded')), true);
    assert.equal(await page.locator('.reasoning-toggle').getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('.reasoning-body').innerText(), /先确认问题范围/);
    const lastRequest = (await getMockRequests()).at(-1);
    assert.equal(lastRequest.payload.model, 'deepseek-v4-pro');
    assert.equal(lastRequest.payload.thinking.type, 'enabled');
    assert.equal(lastRequest.payload.reasoning_effort, 'high');
    assert.equal(lastRequest.payload.messages[0].role, 'system');
    await page.setViewportSize({ width: 1440, height: 1060 });
    await page.locator('.reasoning-toggle').scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const scroll = document.getElementById('chatScroll');
      scroll.scrollTop = Math.max(0, document.querySelector('.message.assistant').offsetTop - 24);
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(PREVIEW_DIR, '06-deep-thinking-desktop.png') });
    await page.setViewportSize({ width: 1440, height: 960 });
  });

  await step('停止生成：流式中显示停止按钮，停止后保留部分内容与标记', async () => {
    await page.locator('#newChatBtn').click();
    await page.locator('#thinkingToggle').click();
    assert.equal(await page.locator('#thinkingToggle').getAttribute('aria-checked'), 'false');
    await page.locator('#messageInput').fill('【慢速】请给我一套详细的睡前放松流程');
    await page.locator('#messageInput').press('Enter');
    await page.waitForFunction(() => document.body.dataset.streaming === 'true');
    assert.equal(await page.locator('#sendBtn').getAttribute('aria-label'), '停止生成');
    await page.waitForFunction(() => {
      const body = document.querySelector('.message.assistant .message-body');
      return Boolean(body && body.textContent.trim().length > 12);
    });
    await page.locator('#sendBtn').click();
    await page.waitForFunction(() => document.body.dataset.streaming === 'false');
    assert.equal(await page.locator('#sendBtn').getAttribute('aria-label'), '发送消息');
    assert.equal(await page.locator('.message.assistant .stopped-note').isVisible(), true);
    assert.match(await page.locator('.message.assistant .message-body').innerText(), /呼吸放慢/);
    assert.equal(await page.locator('.message.assistant .msg-action[data-action="regenerate"]').isVisible(), true);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(PREVIEW_DIR, '07-stopped-desktop.png') });
  });

  await step('刷新持久化：已保存 Key 与三组对话自动恢复', async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector("html[data-ready='true']");
    assert.equal(await page.locator('#onboarding').isVisible(), false);
    assert.equal(await page.locator('.history-row').count(), 3);
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await page.locator('.message.assistant .stopped-note').isVisible(), true);
    assert.match(await page.locator('.message.assistant .message-body').innerText(), /呼吸放慢/);
    assert.match(await page.locator('#keyStatus').innerText(), /本机保存/);
  });

  await step('设置弹窗：回填 Key、Esc 关闭，清除后可重新连接并选择仅本次会话', async () => {
    await page.locator('#settingsBtn').click();
    await page.locator('#onboarding').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#onboardingTitle').innerText(), '管理你的 API Key');
    assert.equal(await page.locator('#apiKeyInput').inputValue(), VALID_KEY);
    assert.equal(await page.locator('#clearKeyBtn').isVisible(), true);
    assert.equal(await page.locator('#closeSettingsBtn').isVisible(), true);
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(PREVIEW_DIR, '08-settings-desktop.png') });
    await page.keyboard.press('Escape');
    await page.locator('#onboarding').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#onboarding').isVisible(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('deepsleep.apiKey.v1')), VALID_KEY);

    await page.locator('#settingsBtn').click();
    await page.locator('#clearKeyBtn').click();
    await page.waitForFunction(() => document.getElementById('onboarding')?.dataset.mode === 'first-run');
    assert.equal(await page.locator('#onboardingTitle').innerText(), '开始你的晚安对话');
    assert.equal(await page.locator('#apiKeyInput').inputValue(), '');
    assert.equal(await page.evaluate(() => localStorage.getItem('deepsleep.apiKey.v1')), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('deepsleep.apiKey.v1')), null);
    assert.equal(await page.locator('#keyStatus').innerText(), '尚未连接');

    await page.locator('#apiKeyInput').fill(VALID_KEY);
    await page.locator('#rememberKey').uncheck();
    await page.locator('#connectBtn').click();
    await page.locator('#onboarding').waitFor({ state: 'hidden', timeout: 10_000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('deepsleep.apiKey.v1')), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('deepsleep.apiKey.v1')), VALID_KEY);
    assert.match(await page.locator('#keyStatus').innerText(), /仅本次会话/);
    await waitToastGone(page);

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector("html[data-ready='true']");
    assert.equal(await page.locator('#onboarding').isVisible(), false);
    assert.match(await page.locator('#keyStatus').innerText(), /仅本次会话/);
  });

  await step('浅色主题：切换后会话与欢迎页均可读，无横向溢出', async () => {
    await page.locator('.history-row', { hasText: '入睡困难的小方法' }).locator('.history-open').click();
    await waitIdle(page, 2);
    await page.locator('#themeToggle').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    assert.match(await page.locator('#themeToggle').getAttribute('aria-label'), /深色/);
    await noHorizontalOverflow(page);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(PREVIEW_DIR, '09-sleep-chat-light.png') });

    await page.locator('#newChatBtn').click();
    await page.waitForFunction(() => !document.getElementById('chatScroll').classList.contains('has-messages'));
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(PREVIEW_DIR, '10-welcome-light.png') });
  });

  const desktopUnexpected = unexpectedBrowserErrors(desktopMonitor.events);
  await step('桌面端控制台：无脚本异常、无 CSP 阻断', async () => {
    assert.deepEqual(desktopUnexpected, []);
    assert.equal(desktopMonitor.events.some((event) => event.type === 'pageerror'), false);
  });

  await context.close();

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  const mobilePage = await mobileContext.newPage();
  const mobileMonitor = watchPage(mobilePage, 'mobile');

  await step('移动端首次进入：引导卡片自适应并可完整滚动', async () => {
    await mobilePage.goto(`${APP_BASE}/`, { waitUntil: 'networkidle' });
    await mobilePage.waitForSelector("html[data-ready='true']");
    await mobilePage.locator('#onboarding').waitFor({ state: 'visible' });
    await noHorizontalOverflow(mobilePage);
    assert.equal(await mobilePage.evaluate(() => document.activeElement?.id), 'apiKeyInput');
    await mobilePage.waitForTimeout(500);
    await mobilePage.screenshot({ path: join(PREVIEW_DIR, '11-onboarding-mobile.png') });
  });

  await step('移动端连接后：单列欢迎页与底部输入区不溢出', async () => {
    await mobilePage.locator('#apiKeyInput').fill(VALID_KEY);
    await mobilePage.locator('#connectBtn').click();
    await mobilePage.locator('#onboarding').waitFor({ state: 'hidden', timeout: 10_000 });
    await waitToastGone(mobilePage);
    assert.equal(await mobilePage.locator('#welcomeScreen').isVisible(), true);
    const suggestionColumns = await mobilePage.locator('.suggestions').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    assert.equal(suggestionColumns, 1);
    const composerBox = await mobilePage.locator('.composer-area').boundingBox();
    assert.ok(composerBox && composerBox.y + composerBox.height <= 845, 'composer should remain inside the mobile viewport');
    await noHorizontalOverflow(mobilePage);
    await mobilePage.waitForTimeout(420);
    await mobilePage.screenshot({ path: join(PREVIEW_DIR, '12-welcome-mobile.png') });
  });

  await step('移动端侧栏：抽屉打开、关闭后按钮可正常点击', async () => {
    await mobilePage.locator('#menuBtn').click();
    await mobilePage.waitForFunction(() => document.body.classList.contains('sidebar-open'));
    assert.equal(await mobilePage.locator('#sidebar').getAttribute('aria-hidden'), null);
    assert.equal(await mobilePage.locator('#sidebarClose').isVisible(), true);
    await mobilePage.waitForTimeout(380);
    await mobilePage.screenshot({ path: join(PREVIEW_DIR, '13-sidebar-mobile.png') });
    await mobilePage.locator('#sidebarClose').click();
    await mobilePage.waitForFunction(() => !document.body.classList.contains('sidebar-open'));
    assert.equal(await mobilePage.locator('#sidebar').getAttribute('aria-hidden'), 'true');
    assert.equal(await mobilePage.evaluate(() => document.activeElement?.id), 'menuBtn');
  });

  await step('移动端聊天：发送、流式完成并保持输入区在视口内', async () => {
    await mobilePage.locator('#welcomeScreen .suggestion-card').first().click();
    await mobilePage.waitForFunction(() => document.body.dataset.streaming === 'true');
    await waitIdle(mobilePage, 1);
    assert.match(await mobilePage.locator('.message.assistant .message-body').innerText(), /20 分钟规则/);
    const composerBox = await mobilePage.locator('.composer-area').boundingBox();
    assert.ok(composerBox && composerBox.y + composerBox.height <= 845, 'composer should stay inside the mobile viewport after chatting');
    await noHorizontalOverflow(mobilePage);
    await mobilePage.waitForTimeout(220);
    await mobilePage.screenshot({ path: join(PREVIEW_DIR, '14-sleep-chat-mobile.png') });
  });

  await step('移动端控制台：无脚本异常、无 CSP 阻断', async () => {
    assert.deepEqual(unexpectedBrowserErrors(mobileMonitor.events), []);
    assert.equal(mobileMonitor.events.some((event) => event.type === 'pageerror'), false);
  });

  await mobileContext.close();

  process.stdout.write('\nAll UI checks passed. Screenshots are in ./preview\n');
}

try {
  await main();
} catch (error) {
  failed = true;
  process.stderr.write(`\n✗ Failed while checking: ${currentStep || 'startup'}\n${error?.stack || error}\n`);
  for (const [name, path] of logPaths) {
    try {
      process.stderr.write(`\n--- ${name} log ---\n${readFileSync(path, 'utf8').slice(-4000)}\n`);
    } catch {
      // Ignore missing temp logs.
    }
  }
} finally {
  if (ownsBrowser && browser) {
    await browser.close().catch(() => {});
  }
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  await new Promise((resolve) => setTimeout(resolve, 220));
  for (const path of logPaths.values()) {
    try {
      rmSync(path, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
}

// Leave the externally launched Chrome process alive for preview iteration; only
// disconnect this short-lived Playwright client.
await new Promise((resolve) => setTimeout(resolve, 100));
process.exit(failed ? 1 : 0);
