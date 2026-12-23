(function () {
  'use strict';

  const STORAGE_KEYS = Object.freeze({
    conversations: 'deepsleep.conversations.v1',
    apiKey: 'deepsleep.apiKey.v1',
    rememberKey: 'deepsleep.rememberKey.v1',
    prefs: 'deepsleep.prefs.v1',
    theme: 'deepsleep.theme',
  });

  const MODELS = Object.freeze({
    'deepseek-flash': { label: 'DeepSeek Flash' },
    'deepseek-v4-pro': { label: 'DeepSeek Pro' },
  });

  const MAX_INPUT_CHARS = 4000;
  const MAX_STORED_CONVERSATIONS = 50;
  const DEFAULT_PREFS = Object.freeze({ model: 'deepseek-flash', thinking: false });

  const state = {
    apiKey: '',
    rememberKey: true,
    conversations: [],
    currentId: null,
    prefs: { ...DEFAULT_PREFS },
    streaming: null,
    onboardingMode: 'first-run',
    keyBusy: false,
    sidebarOpen: false,
    stickToBottom: true,
    theme: 'dark',
    toastTimer: null,
  };

  const messageViews = new Map();
  const $ = (id) => document.getElementById(id);
  const mobileQuery = window.matchMedia('(max-width: 900px)');
  let refs = null;

  /* ----------------------------------------------------------------------
     Small utilities
     ---------------------------------------------------------------------- */

  function storageGet(storage, key) {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  function storageSet(storage, key, value) {
    try {
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  function storageRemove(storage, key) {
    try {
      storage.removeItem(key);
    } catch {
      // Storage can be unavailable in hardened browser modes.
    }
  }

  function newId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function icon(name, size = 18) {
    return `<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function announce(message) {
    if (!refs) return;
    refs.liveStatus.textContent = '';
    window.requestAnimationFrame(() => {
      refs.liveStatus.textContent = message;
    });
  }

  function hideToast() {
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (refs) refs.toast.hidden = true;
  }

  function showToast(message, options = {}) {
    if (!refs) return;
    hideToast();
    refs.toastMessage.textContent = message;
    if (options.actionLabel && typeof options.onAction === 'function') {
      refs.toastAction.hidden = false;
      refs.toastAction.textContent = options.actionLabel;
      refs.toastAction.onclick = () => {
        hideToast();
        options.onAction();
      };
    } else {
      refs.toastAction.hidden = true;
      refs.toastAction.textContent = '';
      refs.toastAction.onclick = null;
    }
    refs.toast.hidden = false;
    state.toastTimer = window.setTimeout(hideToast, options.duration || 3200);
  }

  /* ----------------------------------------------------------------------
     Persistence + model helpers
     ---------------------------------------------------------------------- */

  function normalizeUsage(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const promptTokens = Number(usage.prompt_tokens);
    const completionTokens = Number(usage.completion_tokens);
    const totalTokens = Number(usage.total_tokens);
    if (![promptTokens, completionTokens, totalTokens].every(Number.isFinite)) return null;
    return { promptTokens, completionTokens, totalTokens };
  }

  function normalizeMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.role !== 'user' && raw.role !== 'assistant') return null;
    if (typeof raw.content !== 'string') return null;
    const content = raw.content.replace(/\u0000/g, '').slice(0, 30000);
    if (raw.role === 'user' && !content.trim()) return null;
    const message = {
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 100) : newId(),
      role: raw.role,
      content,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    };
    if (raw.role === 'assistant') {
      message.model = Object.prototype.hasOwnProperty.call(MODELS, raw.model) ? raw.model : 'deepseek-flash';
      message.thinking = raw.thinking === true;
      if (typeof raw.reasoning === 'string') message.reasoning = raw.reasoning.replace(/\u0000/g, '').slice(0, 60000);
      if (raw.stopped === true) message.stopped = true;
      if (typeof raw.error === 'string' && raw.error.trim()) message.error = raw.error.slice(0, 800);
      if (typeof raw.errorCode === 'string') message.errorCode = raw.errorCode.slice(0, 80);
      const usage = normalizeUsage(raw.usage);
      if (usage) message.usage = usage;
    }
    return message;
  }

  function normalizeConversation(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !Array.isArray(raw.messages)) {
      return null;
    }
    const messages = raw.messages.map(normalizeMessage).filter(Boolean).slice(-160);
    while (messages.length > 0 && messages[0].role !== 'user') messages.shift();
    if (messages.length === 0) return null;
    const firstUser = messages.find((message) => message.role === 'user');
    const title = typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim().slice(0, 60)
      : makeConversationTitle(firstUser ? firstUser.content : '睡眠咨询');
    const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : messages[0].createdAt;
    const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : messages[messages.length - 1].createdAt;
    return {
      id: raw.id.slice(0, 100),
      title,
      createdAt,
      updatedAt,
      messages,
    };
  }

  function loadConversations() {
    const raw = storageGet(window.localStorage, STORAGE_KEYS.conversations);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(normalizeConversation)
        .filter(Boolean)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_STORED_CONVERSATIONS);
    } catch {
      return [];
    }
  }

  function saveConversations() {
    const sorted = [...state.conversations]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_CONVERSATIONS);
    const ok = storageSet(window.localStorage, STORAGE_KEYS.conversations, JSON.stringify(sorted));
    if (!ok) showToast('无法保存对话，浏览器存储可能已满或被禁用');
    return ok;
  }

  function loadPrefs() {
    const fallback = { ...DEFAULT_PREFS };
    const raw = storageGet(window.localStorage, STORAGE_KEYS.prefs);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return {
        model: Object.prototype.hasOwnProperty.call(MODELS, parsed?.model) ? parsed.model : fallback.model,
        thinking: parsed?.thinking === true,
      };
    } catch {
      return fallback;
    }
  }

  function savePrefs() {
    storageSet(window.localStorage, STORAGE_KEYS.prefs, JSON.stringify(state.prefs));
  }

  function loadStoredKey() {
    const localKey = storageGet(window.localStorage, STORAGE_KEYS.apiKey);
    if (localKey) return { key: localKey, remember: true };
    const sessionKey = storageGet(window.sessionStorage, STORAGE_KEYS.apiKey);
    if (sessionKey) return { key: sessionKey, remember: false };
    const preference = storageGet(window.localStorage, STORAGE_KEYS.rememberKey);
    return { key: '', remember: preference !== '0' };
  }

  function persistStoredKey(key, remember) {
    if (remember) {
      window.localStorage.setItem(STORAGE_KEYS.apiKey, key);
      window.sessionStorage.removeItem(STORAGE_KEYS.apiKey);
      window.localStorage.setItem(STORAGE_KEYS.rememberKey, '1');
    } else {
      window.sessionStorage.setItem(STORAGE_KEYS.apiKey, key);
      window.localStorage.removeItem(STORAGE_KEYS.apiKey);
      window.localStorage.setItem(STORAGE_KEYS.rememberKey, '0');
    }
  }

  function removeStoredKey() {
    storageRemove(window.localStorage, STORAGE_KEYS.apiKey);
    storageRemove(window.sessionStorage, STORAGE_KEYS.apiKey);
  }

  function makeConversationTitle(text) {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '新的睡眠咨询';
    return cleaned.length > 22 ? `${cleaned.slice(0, 22)}…` : cleaned;
  }

  function getCurrentConversation() {
    if (!state.currentId) return null;
    return state.conversations.find((conversation) => conversation.id === state.currentId) || null;
  }

  function sortConversations() {
    state.conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /* ----------------------------------------------------------------------
     Theme
     ---------------------------------------------------------------------- */

  function applyTheme(theme, options = {}) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    const isDark = state.theme === 'dark';
    document.documentElement.dataset.theme = state.theme;
    if (options.persist !== false) {
      storageSet(window.localStorage, STORAGE_KEYS.theme, state.theme);
    }
    if (!refs) return;
    const label = isDark ? '切换为浅色主题' : '切换为深色主题';
    refs.themeToggle.setAttribute('aria-label', label);
    refs.themeToggle.title = label;
    refs.themeIcon.setAttribute('href', isDark ? '#i-sun' : '#i-moon');
    refs.themeColorMeta.setAttribute('content', isDark ? '#080d1b' : '#e9eef6');
  }

  /* ----------------------------------------------------------------------
     Safe Markdown renderer
     - All raw HTML is escaped before any formatting is applied.
     - Links are limited to http(s).
     - Every code block gets its own copy button.
     ---------------------------------------------------------------------- */

  function stripNull(value) {
    return String(value ?? '').replace(/\u0000/g, '');
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => {
      switch (character) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        default: return '&#39;';
      }
    });
  }

  function renderInline(source) {
    let text = escapeHtml(stripNull(source));
    const stash = [];
    const hold = (html) => {
      stash.push(html);
      return `\u0000${stash.length - 1}\u0000`;
    };

    text = text.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${code}</code>`));
    text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)<>\u0000]+)\)/g, (_, label, url) => (
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
    ));
    text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');

    return text.replace(/\u0000(\d+)\u0000/g, (_, index) => stash[Number(index)]);
  }

  function isFence(line) {
    return /^\s{0,3}```/.test(line);
  }

  function isHeading(line) {
    return /^\s{0,3}#{1,4}\s+/.test(line);
  }

  function isHr(line) {
    return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
  }

  function isQuote(line) {
    return /^\s{0,3}>\s?/.test(line);
  }

  function isUnorderedList(line) {
    return /^\s*[-*+]\s+/.test(line);
  }

  function isOrderedList(line) {
    return /^\s*\d+[.)]\s+/.test(line);
  }

  function isTableSeparator(line) {
    return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  }

  function splitTableRow(line) {
    let value = line.trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|')) value = value.slice(0, -1);
    return value.split('|').map((cell) => cell.trim());
  }

  function startsBlock(line, nextLine) {
    return (
      isFence(line) ||
      isHeading(line) ||
      isHr(line) ||
      isQuote(line) ||
      isUnorderedList(line) ||
      isOrderedList(line) ||
      (line.includes('|') && typeof nextLine === 'string' && isTableSeparator(nextLine))
    );
  }

  function renderMarkdown(markdown) {
    const source = stripNull(markdown).replace(/\r\n?/g, '\n');
    if (!source.trim()) return '';
    const lines = source.split('\n');
    const output = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];

      if (!line.trim()) {
        index += 1;
        continue;
      }

      if (isFence(line)) {
        const language = line.trim().slice(3).trim().split(/\s+/)[0] || 'text';
        index += 1;
        const codeLines = [];
        while (index < lines.length && !/^\s{0,3}```/.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        output.push(
          `<pre><div class="code-head"><span>${escapeHtml(language)}</span>` +
          `<button type="button" class="code-copy" data-action="copy-code">复制</button></div>` +
          `<code>${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
        continue;
      }

      if (isHeading(line)) {
        const match = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
        if (match) {
          const level = match[1].length;
          const tag = level === 1 ? 'h2' : level === 2 ? 'h3' : 'h4';
          output.push(`<${tag}>${renderInline(match[2])}</${tag}>`);
          index += 1;
          continue;
        }
      }

      if (isHr(line)) {
        output.push('<hr>');
        index += 1;
        continue;
      }

      if (isQuote(line)) {
        const quoteLines = [];
        while (index < lines.length && isQuote(lines[index])) {
          quoteLines.push(lines[index].replace(/^\s{0,3}>\s?/, ''));
          index += 1;
        }
        output.push(`<blockquote>${quoteLines.map(renderInline).join('<br>')}</blockquote>`);
        continue;
      }

      if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
        const headers = splitTableRow(line);
        index += 2;
        const rows = [];
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          if (isTableSeparator(lines[index])) {
            index += 1;
            continue;
          }
          const cells = splitTableRow(lines[index]);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
          index += 1;
        }
        const headHtml = headers.map((cell) => `<th>${renderInline(cell)}</th>`).join('');
        const bodyHtml = rows.map((cells) => (
          `<tr>${cells.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`
        )).join('');
        output.push(
          `<div class="table-wrap"><table><thead><tr>${headHtml}</tr></thead>` +
          `${bodyHtml ? `<tbody>${bodyHtml}</tbody>` : ''}</table></div>`,
        );
        continue;
      }

      // A streamed chunk can end at an incomplete marker such as "1. " or "- ".
      // Require real item content before entering the list branch, otherwise the
      // outer loop would make no progress while the marker is still incomplete.
      const unorderedItem = line.match(/^\s*[-*+]\s+(.+)$/);
      const orderedItem = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (unorderedItem || orderedItem) {
        const ordered = Boolean(orderedItem);
        const itemPattern = ordered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
        const start = ordered ? (Number.parseInt(line.trim(), 10) || 1) : 1;
        const items = [];

        while (index < lines.length && lines[index].trim()) {
          const match = lines[index].match(itemPattern);
          if (!match) break;
          let itemText = match[1];
          itemText = itemText.replace(/^\[([ xX])\]\s+/, (_, mark) => (mark.toLowerCase() === 'x' ? '☑ ' : '☐ '));
          let itemHtml = `<li>${renderInline(itemText)}`;
          index += 1;

          const continuations = [];
          while (
            index < lines.length &&
            lines[index].trim() &&
            /^\s{2,}/.test(lines[index]) &&
            !itemPattern.test(lines[index]) &&
            !startsBlock(lines[index].trim(), lines[index + 1])
          ) {
            continuations.push(lines[index].trim());
            index += 1;
          }
          if (continuations.length > 0) {
            itemHtml += `<br>${continuations.map(renderInline).join('<br>')}`;
          }
          items.push(`${itemHtml}</li>`);
        }

        output.push(ordered
          ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>`
          : `<ul>${items.join('')}</ul>`);
        continue;
      }

      const paragraph = [];
      while (
        index < lines.length &&
        lines[index].trim() &&
        !startsBlock(lines[index], lines[index + 1])
      ) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      if (paragraph.length === 0) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      output.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
    }

    return output.join('');
  }

  function appendStreamCaret(container) {
    const caret = document.createElement('span');
    caret.className = 'stream-caret';
    caret.setAttribute('aria-hidden', 'true');
    let target = container.lastElementChild;
    if (target && (target.tagName === 'UL' || target.tagName === 'OL')) {
      target = target.lastElementChild;
    } else if (target && ['PRE', 'TABLE', 'HR', 'DIV'].includes(target.tagName)) {
      target = null;
    }
    if (target) target.append(caret);
    else container.append(caret);
  }

  /* ----------------------------------------------------------------------
     Messages rendering
     ---------------------------------------------------------------------- */

  function errorTitleFor(code) {
    switch (code) {
      case 'invalid_api_key':
      case 'invalid_api_key_format':
        return 'API Key 需要更新';
      case 'insufficient_balance':
        return 'DeepSeek 账户余额不足';
      case 'rate_limited':
        return '请求有点频繁';
      case 'network_error':
      case 'stream_interrupted':
      case 'stream_error':
        return '回答中断了';
      default:
        return '这条回答没有成功生成';
    }
  }

  function makeErrorCard(message) {
    const card = document.createElement('div');
    card.className = 'error-card';
    card.setAttribute('role', 'alert');
    card.innerHTML = `${icon('circle-alert', 17)}<div><strong></strong><p></p></div>`;
    card.querySelector('strong').textContent = errorTitleFor(message.errorCode || '');
    card.querySelector('p').textContent = message.error || '请稍后重试。';
    return card;
  }

  function paintAssistantMessage(view, message, options = {}) {
    const isStreaming = options.streaming === true;
    const isLast = options.isLast === true;
    const isError = Boolean(message.error);

    view.root.dataset.state = isError ? 'error' : isStreaming ? 'streaming' : 'done';
    view.modelTag.textContent = MODELS[message.model]?.label || 'DeepSeek Flash';
    view.modelTag.title = message.usage?.totalTokens
      ? `深度思考${message.thinking ? '已开启' : '未开启'} · 本次共 ${message.usage.totalTokens.toLocaleString('zh-CN')} tokens`
      : (message.thinking ? '深度思考已开启' : '深度思考未开启');
    const hasReasoning = typeof message.reasoning === 'string' && message.reasoning.trim().length > 0;
    view.reasoning.hidden = !hasReasoning;
    if (hasReasoning) {
      const thinkingNow = isStreaming && !message.content && !isError;
      view.reasoning.classList.toggle('thinking', thinkingNow);
      view.reasoningLabel.textContent = thinkingNow ? '正在深度思考…' : '已深度思考';
      view.reasoningBody.innerHTML = renderMarkdown(message.reasoning);

      let expanded;
      if (view.userToggledReasoning) expanded = view.expanded;
      else if (isStreaming) expanded = !message.content;
      else expanded = false;
      view.expanded = expanded;
      view.reasoning.classList.toggle('expanded', expanded);
      view.reasoningToggle.setAttribute('aria-expanded', String(expanded));
    }

    view.body.replaceChildren();
    view.body.classList.remove('markdown');

    if (message.content) {
      view.body.classList.add('markdown');
      view.body.innerHTML = renderMarkdown(message.content);
      if (isStreaming) appendStreamCaret(view.body);
    } else if (isStreaming && !isError) {
      const waitingForThinkingToFinish = message.thinking && !hasReasoning;
      view.body.innerHTML =
        '<div class="thinking-indicator" role="status">' +
        '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>' +
        `<span class="typing-label">${waitingForThinkingToFinish ? '正在深度思考' : '正在组织回答'}</span></div>`;
    }

    if (isError) {
      view.body.append(makeErrorCard(message));
    } else if (!message.content && !isStreaming) {
      const fallback = document.createElement('p');
      fallback.className = 'muted-text';
      fallback.textContent = message.stopped ? '已停止生成。' : '这次没有收到回答，可以再试一次。';
      view.body.append(fallback);
    }

    view.copyBtn.hidden = !message.content || isStreaming;
    view.regenerateBtn.hidden = !isLast || isStreaming;
    view.regenerateLabel.textContent = isError ? '重试' : '重新生成';
    view.stoppedNote.hidden = !message.stopped || isStreaming || isError;
  }

  function createAssistantElement(message, options = {}) {
    const article = document.createElement('article');
    article.className = 'message assistant';
    article.dataset.id = message.id;

    const avatar = document.createElement('div');
    avatar.className = 'assistant-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.innerHTML = icon('moon', 17);

    const main = document.createElement('div');
    main.className = 'message-main';
    main.innerHTML = [
      '<div class="message-meta">',
      '<span class="message-name">DeepSleep</span>',
      '<span class="model-tag"></span>',
      '</div>',
      '<div class="reasoning" hidden>',
      '<button type="button" class="reasoning-toggle" data-action="toggle-reasoning" aria-expanded="false">',
      icon('sparkles', 14),
      '<span class="reasoning-label">深度思考</span>',
      `<span class="reasoning-chevron">${icon('chevron-down', 14)}</span>`,
      '</button>',
      '<div class="reasoning-body markdown"></div>',
      '</div>',
      '<div class="message-body"></div>',
      '<div class="message-actions">',
      `<button type="button" class="msg-action" data-action="copy">${icon('copy', 14)}<span>复制</span></button>`,
      `<button type="button" class="msg-action" data-action="regenerate">${icon('rotate-ccw', 14)}<span class="regenerate-label">重新生成</span></button>`,
      '<span class="stopped-note" hidden>已停止生成</span>',
      '</div>',
    ].join('');

    article.append(avatar, main);
    const view = {
      root: article,
      body: main.querySelector('.message-body'),
      modelTag: main.querySelector('.model-tag'),
      reasoning: main.querySelector('.reasoning'),
      reasoningToggle: main.querySelector('.reasoning-toggle'),
      reasoningLabel: main.querySelector('.reasoning-label'),
      reasoningBody: main.querySelector('.reasoning-body'),
      copyBtn: main.querySelector('[data-action="copy"]'),
      regenerateBtn: main.querySelector('[data-action="regenerate"]'),
      regenerateLabel: main.querySelector('.regenerate-label'),
      stoppedNote: main.querySelector('.stopped-note'),
      expanded: false,
      userToggledReasoning: false,
    };
    messageViews.set(message.id, view);
    paintAssistantMessage(view, message, {
      streaming: options.streaming === true,
      isLast: options.isLast === true,
    });
    return article;
  }

  function createMessageElement(message, options = {}) {
    if (message.role === 'user') {
      const article = document.createElement('article');
      article.className = 'message user';
      article.dataset.id = message.id;
      const bubble = document.createElement('div');
      bubble.className = 'user-bubble';
      bubble.textContent = message.content;
      article.append(bubble);
      return article;
    }
    return createAssistantElement(message, options);
  }

  function updateHeader(conversation) {
    refs.topbarTitle.textContent = conversation?.title || '新的睡眠咨询';
    let subtitle = '只聊睡眠与作息';
    if (conversation) {
      const latestAssistant = [...conversation.messages].reverse().find((message) => message.role === 'assistant');
      if (latestAssistant) {
        subtitle = `${MODELS[latestAssistant.model]?.label || 'DeepSeek'} · 只聊睡眠与作息`;
      }
    }
    refs.topbarSubtitle.textContent = subtitle;
    document.title = conversation?.title ? `${conversation.title} · DeepSleep` : 'DeepSleep · 只聊睡眠的 AI 伙伴';
  }

  function formatDayKey(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  function relativeDayLabel(timestamp) {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const key = formatDayKey(timestamp);
    if (key === formatDayKey(today.getTime())) return '今天';
    if (key === formatDayKey(yesterday.getTime())) return '昨天';
    return '更早';
  }

  function renderHistory() {
    refs.historyList.replaceChildren();
    const conversations = [...state.conversations].sort((a, b) => b.updatedAt - a.updatedAt);
    refs.historyCount.hidden = conversations.length === 0;
    refs.historyCount.textContent = conversations.length > 0 ? String(conversations.length) : '';

    if (conversations.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.innerHTML =
        `<span class="history-empty-icon" aria-hidden="true">${icon('moon', 18)}</span>` +
        '<strong>还没有对话记录</strong><span>从一个小小的睡眠问题开始吧</span>';
      refs.historyList.append(empty);
      return;
    }

    const groups = [];
    for (const conversation of conversations) {
      const label = relativeDayLabel(conversation.updatedAt);
      let group = groups[groups.length - 1];
      if (!group || group.label !== label) {
        group = { label, conversations: [] };
        groups.push(group);
      }
      group.conversations.push(conversation);
    }

    for (const group of groups) {
      const groupElement = document.createElement('div');
      groupElement.className = 'history-group';
      const label = document.createElement('div');
      label.className = 'history-group-label';
      label.textContent = group.label;
      groupElement.append(label);

      for (const conversation of group.conversations) {
        const isActive = conversation.id === state.currentId;
        const row = document.createElement('div');
        row.className = `history-row${isActive ? ' active' : ''}`;
        row.dataset.id = conversation.id;

        const openButton = document.createElement('button');
        openButton.type = 'button';
        openButton.className = 'history-open';
        openButton.dataset.action = 'open';
        openButton.title = conversation.title;
        if (isActive) openButton.setAttribute('aria-current', 'page');
        openButton.innerHTML = `${icon('message-circle', 15)}<span class="history-title"></span>`;
        openButton.querySelector('.history-title').textContent = conversation.title;

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'history-delete';
        deleteButton.dataset.action = 'delete';
        deleteButton.setAttribute('aria-label', `删除对话：${conversation.title}`);
        deleteButton.title = '删除对话';
        deleteButton.innerHTML = icon('trash-2', 14);

        row.append(openButton, deleteButton);
        groupElement.append(row);
      }
      refs.historyList.append(groupElement);
    }
  }

  function scrollToEnd() {
    refs.chatScroll.scrollTop = refs.chatScroll.scrollHeight;
  }

  function renderAll(options = {}) {
    const conversation = getCurrentConversation();
    const hasMessages = Boolean(conversation && conversation.messages.length > 0);
    refs.chatScroll.classList.toggle('has-messages', hasMessages);
    messageViews.clear();
    refs.messages.replaceChildren();

    if (conversation && hasMessages) {
      const lastId = conversation.messages[conversation.messages.length - 1].id;
      for (const message of conversation.messages) {
        const isStreaming = state.streaming?.msgId === message.id;
        refs.messages.append(createMessageElement(message, {
          isLast: message.id === lastId,
          streaming: isStreaming,
        }));
      }
    }

    updateHeader(conversation);
    renderHistory();
    updateComposerState();

    if (options.scrollToEnd !== false) {
      state.stickToBottom = true;
      window.requestAnimationFrame(() => {
        if (hasMessages) scrollToEnd();
        else refs.chatScroll.scrollTop = 0;
      });
    }
  }

  /* ----------------------------------------------------------------------
     Composer + model picker
     ---------------------------------------------------------------------- */

  function updatePrefsUi() {
    refs.modelButtonLabel.textContent = MODELS[state.prefs.model]?.label || MODELS['deepseek-flash'].label;
    refs.thinkingToggle.setAttribute('aria-checked', String(state.prefs.thinking));
    for (const option of refs.modelMenu.querySelectorAll('.model-option')) {
      option.setAttribute('aria-selected', String(option.dataset.model === state.prefs.model));
    }
  }

  function updateComposerState() {
    const streaming = Boolean(state.streaming);
    const textLength = refs.messageInput.value.length;
    const empty = refs.messageInput.value.trim().length === 0;
    refs.composerShell.classList.toggle('is-streaming', streaming);
    refs.thinkingToggle.disabled = streaming;
    refs.modelBtn.disabled = streaming;
    document.body.dataset.streaming = String(streaming);

    if (streaming) {
      refs.sendBtn.disabled = false;
      refs.sendBtn.setAttribute('aria-label', '停止生成');
      refs.sendBtn.title = '停止生成';
    } else {
      refs.sendBtn.disabled = empty;
      refs.sendBtn.setAttribute('aria-label', '发送消息');
      refs.sendBtn.title = '发送';
    }
    refs.charCount.textContent = textLength >= 3500 ? `${textLength} / ${MAX_INPUT_CHARS}` : '';
  }

  function resizeComposer() {
    const input = refs.messageInput;
    input.style.height = 'auto';
    const maxHeight = 168;
    const nextHeight = Math.max(27, Math.min(input.scrollHeight, maxHeight));
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = input.scrollHeight > maxHeight ? 'auto' : 'hidden';
    updateComposerState();
  }

  function resetComposer() {
    refs.messageInput.value = '';
    resizeComposer();
  }

  function openModelMenu() {
    if (state.streaming) return;
    refs.modelMenu.hidden = false;
    refs.modelBtn.setAttribute('aria-expanded', 'true');
    const selected = refs.modelMenu.querySelector(`.model-option[data-model="${state.prefs.model}"]`);
    window.requestAnimationFrame(() => selected?.focus({ preventScroll: true }));
  }

  function closeModelMenu(options = {}) {
    if (!refs || refs.modelMenu.hidden) return;
    refs.modelMenu.hidden = true;
    refs.modelBtn.setAttribute('aria-expanded', 'false');
    if (options.returnFocus) refs.modelBtn.focus({ preventScroll: true });
  }

  function selectModel(model) {
    if (state.streaming || !Object.prototype.hasOwnProperty.call(MODELS, model)) return;
    state.prefs.model = model;
    savePrefs();
    updatePrefsUi();
    closeModelMenu({ returnFocus: true });
  }

  function toggleThinking() {
    if (state.streaming) return;
    state.prefs.thinking = !state.prefs.thinking;
    savePrefs();
    updatePrefsUi();
  }

  function maybeRestoreInputFocus() {
    if (!refs.onboarding.hidden || !state.apiKey) return;
    const active = document.activeElement;
    if (active === document.body || (refs.composerForm && refs.composerForm.contains(active))) {
      refs.messageInput.focus({ preventScroll: true });
    }
  }

  /* ----------------------------------------------------------------------
     Toast-safe clipboard helper
     ---------------------------------------------------------------------- */

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to the legacy path below.
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-1000px';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      return copied;
    } catch {
      return false;
    }
  }

  /* ----------------------------------------------------------------------
     Streaming
     ---------------------------------------------------------------------- */

  function buildContext(conversation, excludeId) {
    const context = [];
    for (const message of conversation.messages) {
      if (message.id === excludeId) continue;
      if (message.role === 'user') {
        if (message.content.trim()) context.push({ role: 'user', content: message.content });
        continue;
      }
      if (message.error || message.stopped || !message.content.trim()) continue;
      context.push({ role: 'assistant', content: message.content });
    }
    return context;
  }

  function scheduleStreamPaint(stream) {
    if (stream.raf) return;
    stream.raf = window.requestAnimationFrame(() => {
      stream.raf = 0;
      if (state.streaming !== stream) return;
      const conversation = state.conversations.find((item) => item.id === stream.convId);
      const message = conversation?.messages.find((item) => item.id === stream.msgId);
      const view = messageViews.get(stream.msgId);
      if (!message || !view) return;
      paintAssistantMessage(view, message, { streaming: true, isLast: true });
      if (state.stickToBottom) scrollToEnd();
    });
  }

  async function readEventStream(body, stream) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const processBlock = (block) => {
      const dataLines = [];
      for (const rawLine of block.split('\n')) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (!line.startsWith('data:')) continue;
        let value = line.slice(5);
        if (value.startsWith(' ')) value = value.slice(1);
        dataLines.push(value);
      }
      if (dataLines.length === 0) return false;
      const data = dataLines.join('\n').trim();
      if (!data) return false;
      if (data === '[DONE]') {
        stream.sawDone = true;
        return true;
      }

      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        return false;
      }
      if (chunk && chunk.error) {
        const error = new Error('stream error');
        error.code = 'stream_error';
        error.streamError = true;
        throw error;
      }

      const choice = chunk?.choices?.[0];
      const delta = choice?.delta;
      let changed = false;
      if (delta) {
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          stream.reasoning += delta.reasoning_content;
          changed = true;
        }
        if (typeof delta.content === 'string' && delta.content) {
          stream.content += delta.content;
          changed = true;
        }
      }
      if (choice?.finish_reason) stream.finishReason = choice.finish_reason;
      if (chunk?.usage) stream.usage = normalizeUsage(chunk.usage);
      if (changed) {
        const conversation = state.conversations.find((item) => item.id === stream.convId);
        const message = conversation?.messages.find((item) => item.id === stream.msgId);
        if (message) {
          message.reasoning = stream.reasoning;
          message.content = stream.content;
          scheduleStreamPaint(stream);
        }
      }
      return false;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let separator;
      while ((separator = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        if (processBlock(block)) return;
      }
    }

    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, '\n');
    if (buffer.trim()) processBlock(buffer);
  }

  function normalizeClientError(error) {
    if (error?.streamError || error?.code === 'stream_error') {
      return { message: '回答在中途断开了，请稍后重试。', code: 'stream_error' };
    }
    if (error?.name === 'TypeError') {
      return { message: '网络连接中断了，请检查网络后重试。', code: 'network_error' };
    }
    return {
      message: error?.message || '生成回答时出了点问题，请稍后重试。',
      code: error?.code || 'request_failed',
    };
  }

  async function runGeneration(conversation, message, stream, payloadMessages) {
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${state.apiKey}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          messages: payloadMessages,
          model: message.model,
          thinking: message.thinking,
        }),
        signal: stream.controller.signal,
      });

      if (!response.ok) {
        let data = null;
        try {
          data = await response.json();
        } catch {
          // Keep a friendly fallback message below.
        }
        const error = new Error(data?.error?.message || '请求没有成功，请稍后重试。');
        error.code = data?.error?.code || 'request_failed';
        if (error.code === 'invalid_api_key') {
          error.message = 'API Key 无效或已失效，请打开「API Key 设置」检查或更新后重试。';
        }
        throw error;
      }
      if (!response.body) {
        const error = new Error('当前浏览器不支持流式回答，请更换现代浏览器。');
        error.code = 'stream_unsupported';
        throw error;
      }

      await readEventStream(response.body, stream);
      if (state.streaming !== stream) return;
      if (!stream.sawDone && !stream.finishReason) {
        const error = new Error('回答连接提前结束了，请重试。');
        error.code = 'stream_interrupted';
        throw error;
      }
      finishStream(stream, {});
    } catch (error) {
      if (state.streaming !== stream) return;
      if (error?.name === 'AbortError' || stream.controller.signal.aborted) {
        finishStream(stream, { aborted: true });
        return;
      }
      finishStream(stream, { error: normalizeClientError(error) });
    }
  }

  function finishStream(stream, outcome) {
    if (state.streaming !== stream) return;
    if (stream.raf) {
      window.cancelAnimationFrame(stream.raf);
      stream.raf = 0;
    }
    state.streaming = null;

    const conversation = state.conversations.find((item) => item.id === stream.convId);
    const message = conversation?.messages.find((item) => item.id === stream.msgId);
    if (conversation && message) {
      if (outcome.error) {
        message.error = outcome.error.message;
        message.errorCode = outcome.error.code;
        message.stopped = false;
      } else if (outcome.aborted) {
        message.stopped = true;
        message.error = undefined;
        message.errorCode = undefined;
      } else if (!message.content.trim() && !message.reasoning?.trim()) {
        message.error = '这次没有收到回答，请再试一次。';
        message.errorCode = 'empty_response';
      } else if (!message.content.trim()) {
        message.error = '这次只收到了思考过程，没有生成最终回答，请重试。';
        message.errorCode = 'empty_response';
      }
      if (stream.usage) message.usage = stream.usage;
      conversation.updatedAt = Date.now();
      sortConversations();
      saveConversations();
    }

    updateComposerState();
    renderAll({ scrollToEnd: state.stickToBottom });

    if (outcome.error) announce('回答生成遇到问题，可以重试');
    else if (outcome.aborted) announce('已停止生成');
    else announce('回答已完成');
    maybeRestoreInputFocus();
  }

  function stopGeneration() {
    if (!state.streaming) return;
    state.streaming.controller.abort();
  }

  function findView(messageId) {
    return messageViews.get(messageId) || null;
  }

  /* ----------------------------------------------------------------------
     Sending + regenerating
     ---------------------------------------------------------------------- */

  function makeUserMessage(text) {
    return { id: newId(), role: 'user', content: text, createdAt: Date.now() };
  }

  function makeAssistantPlaceholder() {
    return {
      id: newId(),
      role: 'assistant',
      content: '',
      reasoning: '',
      model: state.prefs.model,
      thinking: state.prefs.thinking,
      createdAt: Date.now(),
    };
  }

  function beginStreaming(conversation, message) {
    const stream = {
      convId: conversation.id,
      msgId: message.id,
      controller: new AbortController(),
      raf: 0,
      usage: null,
      sawDone: false,
      finishReason: null,
      content: '',
      reasoning: '',
    };
    state.streaming = stream;
    closeModelMenu();
    updateComposerState();
    return stream;
  }

  async function sendMessage(rawText, options = {}) {
    if (state.streaming) return;
    if (!state.apiKey) {
      openOnboarding({ mode: 'first-run' });
      return;
    }
    const text = String(rawText ?? refs.messageInput.value).trim();
    if (!text) return;
    if (text.length > MAX_INPUT_CHARS) {
      showToast(`一次最多输入 ${MAX_INPUT_CHARS} 个字`);
      return;
    }

    let conversation = getCurrentConversation();
    const isNewConversation = !conversation;
    if (!conversation) {
      conversation = {
        id: newId(),
        title: options.title || makeConversationTitle(text),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      };
      state.conversations.unshift(conversation);
      state.currentId = conversation.id;
    }

    const userMessage = makeUserMessage(text);
    const assistantMessage = makeAssistantPlaceholder();
    conversation.messages.push(userMessage, assistantMessage);
    if (isNewConversation && options.title) conversation.title = options.title;
    conversation.updatedAt = Date.now();
    sortConversations();
    saveConversations();

    const payloadMessages = buildContext(conversation, assistantMessage.id);
    const stream = beginStreaming(conversation, assistantMessage);
    state.stickToBottom = true;
    renderAll({ scrollToEnd: true });
    resetComposer();
    announce('DeepSleep 正在回答');
    void runGeneration(conversation, assistantMessage, stream, payloadMessages);
  }

  function regenerateMessage(messageId) {
    if (state.streaming) return;
    const conversation = getCurrentConversation();
    if (!conversation) return;
    const targetIndex = conversation.messages.findIndex((message) => message.id === messageId);
    if (targetIndex === -1) return;
    const target = conversation.messages[targetIndex];
    if (target.role !== 'assistant') return;
    if (targetIndex !== conversation.messages.length - 1) {
      showToast('只能重新生成最后一条回答');
      return;
    }
    if (!conversation.messages.slice(0, targetIndex).some((message) => message.role === 'user')) {
      showToast('找不到可以继续的提问');
      return;
    }

    conversation.messages.splice(targetIndex, 1);
    const assistantMessage = makeAssistantPlaceholder();
    conversation.messages.push(assistantMessage);
    conversation.updatedAt = Date.now();
    sortConversations();
    saveConversations();

    const payloadMessages = buildContext(conversation, assistantMessage.id);
    const stream = beginStreaming(conversation, assistantMessage);
    state.stickToBottom = true;
    renderAll({ scrollToEnd: true });
    announce('正在重新生成回答');
    void runGeneration(conversation, assistantMessage, stream, payloadMessages);
  }

  function handleComposerSubmit(event) {
    event.preventDefault();
    if (state.streaming) {
      stopGeneration();
      return;
    }
    const text = refs.messageInput.value.trim();
    if (!text) return;
    resetComposer();
    void sendMessage(text);
  }

  /* ----------------------------------------------------------------------
     Conversations + sidebar
     ---------------------------------------------------------------------- */

  function closeSidebar(options = {}) {
    const wasOpen = state.sidebarOpen;
    state.sidebarOpen = false;
    document.body.classList.remove('sidebar-open');
    if (!refs) return;
    refs.sidebarBackdrop.hidden = true;
    refs.menuBtn.setAttribute('aria-expanded', 'false');
    if (mobileQuery.matches) {
      if (options.returnFocus) {
        refs.menuBtn.focus({ preventScroll: true });
      } else if (refs.sidebar.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      refs.sidebar.inert = true;
      refs.sidebar.setAttribute('aria-hidden', 'true');
    }
    if (wasOpen && options.returnFocus && document.activeElement !== refs.menuBtn) {
      refs.menuBtn.focus({ preventScroll: true });
    }
  }

  function openSidebar() {
    if (!mobileQuery.matches) return;
    state.sidebarOpen = true;
    document.body.classList.add('sidebar-open');
    refs.sidebarBackdrop.hidden = false;
    refs.sidebar.inert = false;
    refs.sidebar.removeAttribute('aria-hidden');
    refs.menuBtn.setAttribute('aria-expanded', 'true');
    window.requestAnimationFrame(() => refs.sidebarClose.focus({ preventScroll: true }));
  }

  function syncSidebarForViewport() {
    if (!refs) return;
    if (!mobileQuery.matches) {
      state.sidebarOpen = false;
      document.body.classList.remove('sidebar-open');
      refs.sidebarBackdrop.hidden = true;
      refs.sidebar.inert = false;
      refs.sidebar.removeAttribute('aria-hidden');
      refs.menuBtn.setAttribute('aria-expanded', 'false');
    } else if (!state.sidebarOpen) {
      refs.sidebar.inert = true;
      refs.sidebar.setAttribute('aria-hidden', 'true');
    }
  }

  function startNewChat() {
    if (state.streaming) state.streaming.controller.abort();
    state.currentId = null;
    state.stickToBottom = true;
    closeModelMenu();
    resetComposer();
    closeSidebar({ returnFocus: false });
    renderAll({ scrollToEnd: false });
    refs.messageInput.focus({ preventScroll: true });
  }

  function openConversation(conversationId) {
    if (state.currentId === conversationId) {
      closeSidebar({ returnFocus: false });
      refs.messageInput.focus({ preventScroll: true });
      return;
    }
    const conversation = state.conversations.find((item) => item.id === conversationId);
    if (!conversation) return;
    if (state.streaming) state.streaming.controller.abort();
    closeModelMenu();
    state.currentId = conversationId;
    state.stickToBottom = true;
    resetComposer();
    closeSidebar({ returnFocus: false });
    renderAll({ scrollToEnd: true });
    refs.messageInput.focus({ preventScroll: true });
  }

  function deleteConversation(conversationId) {
    const index = state.conversations.findIndex((conversation) => conversation.id === conversationId);
    if (index === -1) return;
    const conversation = state.conversations[index];
    const wasCurrent = state.currentId === conversationId;
    if (state.streaming?.convId === conversationId) state.streaming.controller.abort();

    state.conversations.splice(index, 1);
    if (wasCurrent) {
      const next = state.conversations[Math.min(index, state.conversations.length - 1)];
      state.currentId = next?.id || null;
    }
    closeModelMenu();
    saveConversations();
    state.stickToBottom = true;
    renderAll({ scrollToEnd: true });

    const snapshot = { conversation, index, wasCurrent, previousCurrentId: conversationId };
    showToast('对话已删除', {
      actionLabel: '撤销',
      duration: 6500,
      onAction: () => {
        if (state.conversations.some((item) => item.id === conversation.id)) return;
        const insertAt = Math.min(snapshot.index, state.conversations.length);
        state.conversations.splice(insertAt, 0, snapshot.conversation);
        sortConversations();
        if (snapshot.wasCurrent) state.currentId = snapshot.conversation.id;
        saveConversations();
        renderAll({ scrollToEnd: true });
        showToast('对话已恢复');
      },
    });
    announce('对话已删除，可以撤销');
  }

  /* ----------------------------------------------------------------------
     Onboarding / API Key dialog
     ---------------------------------------------------------------------- */

  function clearKeyError() {
    refs.keyError.hidden = true;
    refs.keyError.textContent = '';
    refs.apiKeyInput.removeAttribute('aria-invalid');
    refs.keyField.classList.remove('is-invalid');
  }

  function showKeyError(message) {
    refs.keyError.textContent = message;
    refs.keyError.hidden = false;
    refs.apiKeyInput.setAttribute('aria-invalid', 'true');
    refs.keyField.classList.add('is-invalid');
  }

  function setKeyBusy(busy) {
    state.keyBusy = busy;
    const settingsMode = state.onboardingMode === 'settings';
    refs.connectBtn.disabled = busy;
    refs.connectBtn.classList.toggle('is-busy', busy);
    refs.connectBtn.setAttribute('aria-busy', String(busy));
    refs.connectBtnLabel.textContent = busy ? '正在验证…' : (settingsMode ? '保存并验证' : '验证并进入');
    refs.apiKeyInput.readOnly = busy;
    refs.rememberKey.disabled = busy;
    refs.closeSettingsBtn.disabled = busy;
    refs.clearKeyBtn.disabled = busy;
    refs.toggleKeyVisibility.disabled = busy;
  }

  function setKeyVisibility(visible) {
    refs.apiKeyInput.type = visible ? 'text' : 'password';
    refs.keyVisibilityIcon.setAttribute('href', visible ? '#i-eye-off' : '#i-eye');
    refs.toggleKeyVisibility.setAttribute('aria-pressed', String(visible));
    refs.toggleKeyVisibility.setAttribute('aria-label', visible ? '隐藏 API Key' : '显示 API Key');
  }

  function openOnboarding(options = {}) {
    const mode = options.mode === 'settings' ? 'settings' : 'first-run';
    state.onboardingMode = mode;
    if (state.sidebarOpen) closeSidebar({ returnFocus: false });
    closeModelMenu();
    hideToast();
    clearKeyError();
    setKeyBusy(false);

    const settingsMode = mode === 'settings';
    refs.onboarding.dataset.mode = mode;
    refs.onboardingStep.textContent = settingsMode ? '02 · 连接设置' : '01 · 连接 API';
    refs.onboardingTitle.textContent = settingsMode ? '管理你的 API Key' : '开始你的晚安对话';
    refs.onboardingIntro.textContent = settingsMode
      ? '在这里更新你的 DeepSeek API Key。新密钥验证通过后才会替换本机保存的 Key。'
      : '填入你的 DeepSeek API Key，连接专属睡眠助手。密钥保存在这个浏览器里，仅用于调用 DeepSeek API。';
    refs.closeSettingsBtn.hidden = !settingsMode;
    refs.clearKeyBtn.hidden = !settingsMode || !state.apiKey;
    refs.apiKeyInput.value = state.apiKey || '';
    refs.rememberKey.checked = state.rememberKey;
    setKeyVisibility(false);
    refs.app.inert = true;
    refs.app.setAttribute('aria-hidden', 'true');
    refs.onboarding.hidden = false;
    window.requestAnimationFrame(() => {
      refs.apiKeyInput.focus({ preventScroll: true });
      if (state.apiKey) refs.apiKeyInput.select();
    });
  }

  function closeOnboarding() {
    if (state.keyBusy) return;
    if (state.onboardingMode === 'first-run' && !state.apiKey) return;
    refs.onboarding.hidden = true;
    refs.app.inert = false;
    refs.app.removeAttribute('aria-hidden');
    refs.apiKeyInput.value = '';
    setKeyVisibility(false);
    clearKeyError();
    refs.messageInput.focus({ preventScroll: true });
  }

  function updateAccountStatus() {
    if (!refs) return;
    if (!state.apiKey) refs.keyStatus.textContent = '尚未连接';
    else refs.keyStatus.textContent = state.rememberKey ? '已连接 · 本机保存' : '已连接 · 仅本次会话';
  }

  function handleKeySubmit(event) {
    event.preventDefault();
    if (state.keyBusy) return;
    const key = refs.apiKeyInput.value.trim();
    if (!key) {
      showKeyError('请输入你的 DeepSeek API Key。');
      refs.apiKeyInput.focus();
      return;
    }
    if (!/^[\x21-\x7E]{10,300}$/.test(key)) {
      showKeyError('API Key 格式好像不太对，请检查是否复制完整。');
      refs.apiKeyInput.focus();
      return;
    }

    clearKeyError();
    setKeyBusy(true);
    const settingsMode = state.onboardingMode === 'settings';
    const remember = refs.rememberKey.checked;

    (async () => {
      try {
        let response;
        try {
          response = await fetch('/api/verify', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
              Accept: 'application/json',
            },
            body: '{}',
            signal: AbortSignal.timeout(20000),
          });
        } catch (error) {
          if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
            showKeyError('验证超时了，请检查网络后重试。');
          } else {
            showKeyError('无法连接到本机服务，请确认网页服务正在运行。');
          }
          return;
        }

        let data = null;
        try {
          data = await response.json();
        } catch {
          // Handled by the status check below.
        }
        if (!response.ok) {
          showKeyError(data?.error?.message || '验证没有成功，请稍后重试。');
          return;
        }

        try {
          persistStoredKey(key, remember);
        } catch {
          showKeyError('验证成功，但浏览器不允许保存 API Key。请检查隐私设置后重试。');
          return;
        }
        state.apiKey = key;
        state.rememberKey = remember;
        updateAccountStatus();
        refs.onboarding.hidden = true;
        refs.app.inert = false;
        refs.app.removeAttribute('aria-hidden');
        refs.apiKeyInput.value = '';
        setKeyVisibility(false);
        showToast(settingsMode ? 'API Key 已更新' : '连接成功，晚安好梦');
        announce(settingsMode ? 'API Key 已更新' : '连接成功，可以开始聊天了');
        refs.messageInput.focus({ preventScroll: true });
      } finally {
        setKeyBusy(false);
      }
    })();
  }

  function clearSavedKey() {
    if (state.keyBusy) return;
    removeStoredKey();
    state.apiKey = '';
    state.rememberKey = true;
    updateAccountStatus();
    refs.onboarding.hidden = true;
    refs.app.inert = false;
    refs.app.removeAttribute('aria-hidden');
    refs.apiKeyInput.value = '';
    setKeyVisibility(false);
    renderAll({ scrollToEnd: false });
    openOnboarding({ mode: 'first-run' });
    showToast('已清除本机保存的 API Key');
  }

  /* ----------------------------------------------------------------------
     Event handlers
     ---------------------------------------------------------------------- */

  function handleMessagesClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button || !refs.messages.contains(button)) return;
    const action = button.dataset.action;

    if (action === 'copy-code') {
      const code = button.closest('pre')?.querySelector('code');
      if (!code) return;
      void copyText(code.textContent || '').then((copied) => {
        button.textContent = copied ? '已复制' : '复制失败';
        showToast(copied ? '代码已复制' : '复制失败，请手动选择文本');
        window.setTimeout(() => {
          if (button.isConnected) button.textContent = '复制';
        }, 1600);
      });
      return;
    }

    const article = button.closest('.message');
    const conversation = getCurrentConversation();
    const message = conversation?.messages.find((item) => item.id === article?.dataset.id);
    if (!message) return;

    if (action === 'toggle-reasoning') {
      const view = findView(message.id);
      if (!view) return;
      view.expanded = !view.expanded;
      view.userToggledReasoning = true;
      view.reasoning.classList.toggle('expanded', view.expanded);
      view.reasoningToggle.setAttribute('aria-expanded', String(view.expanded));
      return;
    }

    if (action === 'copy') {
      void copyText(message.content).then((copied) => {
        if (!copied) {
          showToast('复制失败，请手动选择文本');
          return;
        }
        button.classList.add('is-copied');
        const label = button.querySelector('span');
        if (label) label.textContent = '已复制';
        showToast('回答已复制');
        window.setTimeout(() => {
          if (!button.isConnected) return;
          button.classList.remove('is-copied');
          if (label) label.textContent = '复制';
        }, 1600);
      });
      return;
    }

    if (action === 'regenerate') {
      regenerateMessage(message.id);
    }
  }

  function handleDocumentPointerDown(event) {
    if (refs.modelMenu.hidden) return;
    if (!event.target.closest('.model-picker-wrap')) closeModelMenu();
  }

  function trapOnboardingFocus(event) {
    if (event.key !== 'Tab') return;
    const candidates = [...refs.onboarding.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href]')]
      .filter((element) => element.getClientRects().length > 0 && element.tabIndex !== -1);
    if (candidates.length === 0) return;
    const first = candidates[0];
    const last = candidates[candidates.length - 1];
    if (event.shiftKey && (document.activeElement === first || !refs.onboarding.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleDocumentKeyDown(event) {
    if (!refs.onboarding.hidden) {
      if (event.key === 'Escape' && state.onboardingMode === 'settings' && !state.keyBusy) {
        event.preventDefault();
        closeOnboarding();
        return;
      }
      trapOnboardingFocus(event);
      return;
    }

    if (event.key === 'Escape') {
      if (!refs.modelMenu.hidden) {
        event.preventDefault();
        closeModelMenu({ returnFocus: true });
        return;
      }
      if (state.sidebarOpen) {
        event.preventDefault();
        closeSidebar({ returnFocus: true });
      }
    }
  }

  function bindEvents() {
    refs.themeToggle.addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    refs.menuBtn.addEventListener('click', openSidebar);
    refs.sidebarClose.addEventListener('click', () => closeSidebar({ returnFocus: true }));
    refs.sidebarBackdrop.addEventListener('click', () => closeSidebar({ returnFocus: true }));
    refs.newChatBtn.addEventListener('click', startNewChat);
    refs.settingsBtn.addEventListener('click', () => {
      if (state.sidebarOpen) closeSidebar({ returnFocus: false });
      openOnboarding({ mode: 'settings' });
    });

    refs.historyList.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      const row = button?.closest('.history-row');
      if (!button || !row) return;
      if (button.dataset.action === 'open') openConversation(row.dataset.id);
      else if (button.dataset.action === 'delete') deleteConversation(row.dataset.id);
    });

    refs.welcomeScreen.addEventListener('click', (event) => {
      const card = event.target.closest('.suggestion-card');
      if (!card || state.streaming) return;
      const prompt = card.dataset.prompt;
      if (!prompt) return;
      resetComposer();
      void sendMessage(prompt, { title: card.dataset.title || '' });
    });

    refs.composerForm.addEventListener('submit', handleComposerSubmit);
    refs.messageInput.addEventListener('input', resizeComposer);
    refs.messageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        if (state.streaming) return;
        event.preventDefault();
        refs.composerForm.requestSubmit();
      }
    });

    refs.thinkingToggle.addEventListener('click', toggleThinking);
    refs.modelBtn.addEventListener('click', () => {
      if (refs.modelMenu.hidden) openModelMenu();
      else closeModelMenu({ returnFocus: true });
    });
    refs.modelBtn.addEventListener('keydown', (event) => {
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && refs.modelMenu.hidden) {
        event.preventDefault();
        openModelMenu();
      }
    });
    refs.modelMenu.addEventListener('click', (event) => {
      const option = event.target.closest('.model-option');
      if (!option || !refs.modelMenu.contains(option)) return;
      selectModel(option.dataset.model);
    });
    refs.modelMenu.addEventListener('keydown', (event) => {
      const options = [...refs.modelMenu.querySelectorAll('.model-option')];
      const currentIndex = options.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = (currentIndex + direction + options.length) % options.length;
        options[nextIndex].focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeModelMenu({ returnFocus: true });
      }
    });

    refs.messages.addEventListener('click', handleMessagesClick);
    refs.chatScroll.addEventListener('scroll', () => {
      const distance = refs.chatScroll.scrollHeight - refs.chatScroll.scrollTop - refs.chatScroll.clientHeight;
      state.stickToBottom = distance < 110;
    }, { passive: true });

    refs.keyForm.addEventListener('submit', handleKeySubmit);
    refs.apiKeyInput.addEventListener('input', () => {
      if (!refs.keyError.hidden) clearKeyError();
    });
    refs.toggleKeyVisibility.addEventListener('click', () => {
      setKeyVisibility(refs.apiKeyInput.type === 'password');
    });
    refs.closeSettingsBtn.addEventListener('click', closeOnboarding);
    refs.clearKeyBtn.addEventListener('click', clearSavedKey);
    refs.onboarding.addEventListener('click', (event) => {
      if (event.target === refs.onboarding && state.onboardingMode === 'settings' && !state.keyBusy) {
        closeOnboarding();
      }
    });

    document.addEventListener('pointerdown', handleDocumentPointerDown);
    document.addEventListener('keydown', handleDocumentKeyDown);
    mobileQuery.addEventListener('change', syncSidebarForViewport);

    // The sidebar brand is a quiet shortcut back to a fresh chat.
    const brandLink = refs.sidebar.querySelector('.brand');
    brandLink?.addEventListener('click', (event) => {
      event.preventDefault();
      startNewChat();
    });
  }

  /* ----------------------------------------------------------------------
     Init
     ---------------------------------------------------------------------- */

  function init() {
    refs = {
      app: $('app'),
      sidebar: $('sidebar'),
      sidebarClose: $('sidebarClose'),
      newChatBtn: $('newChatBtn'),
      historyCount: $('historyCount'),
      historyList: $('historyList'),
      sidebarBackdrop: $('sidebarBackdrop'),
      settingsBtn: $('settingsBtn'),
      keyStatus: $('keyStatus'),
      chatStage: $('chatStage'),
      menuBtn: $('menuBtn'),
      topbarTitle: $('topbarTitle'),
      topbarSubtitle: $('topbarSubtitle'),
      themeToggle: $('themeToggle'),
      themeIcon: $('themeIcon'),
      themeColorMeta: $('themeColorMeta'),
      chatScroll: $('chatScroll'),
      welcomeScreen: $('welcomeScreen'),
      messages: $('messages'),
      composerForm: $('composerForm'),
      composerShell: $('composerShell'),
      messageInput: $('messageInput'),
      thinkingToggle: $('thinkingToggle'),
      modelBtn: $('modelBtn'),
      modelButtonLabel: $('modelButtonLabel'),
      modelMenu: $('modelMenu'),
      charCount: $('charCount'),
      sendBtn: $('sendBtn'),
      toast: $('toast'),
      toastMessage: $('toastMessage'),
      toastAction: $('toastAction'),
      liveStatus: $('liveStatus'),
      onboarding: $('onboarding'),
      onboardingStep: $('onboardingStep'),
      onboardingTitle: $('onboardingTitle'),
      onboardingIntro: $('onboardingIntro'),
      closeSettingsBtn: $('closeSettingsBtn'),
      keyForm: $('keyForm'),
      apiKeyInput: $('apiKeyInput'),
      keyField: $('apiKeyInput').closest('.key-field'),
      toggleKeyVisibility: $('toggleKeyVisibility'),
      keyVisibilityIcon: $('keyVisibilityIcon'),
      rememberKey: $('rememberKey'),
      keyError: $('keyError'),
      connectBtn: $('connectBtn'),
      connectBtnLabel: $('connectBtnLabel'),
      clearKeyBtn: $('clearKeyBtn'),
    };

    state.conversations = loadConversations();
    state.prefs = loadPrefs();
    const storedKey = loadStoredKey();
    state.apiKey = storedKey.key;
    state.rememberKey = storedKey.remember;
    state.currentId = state.apiKey ? (state.conversations[0]?.id || null) : null;
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark', { persist: false });

    bindEvents();
    syncSidebarForViewport();
    updatePrefsUi();
    updateAccountStatus();
    resizeComposer();
    renderAll({ scrollToEnd: true });

    if (!state.apiKey) {
      openOnboarding({ mode: 'first-run' });
    } else {
      refs.onboarding.hidden = true;
      refs.app.inert = false;
      refs.app.removeAttribute('aria-hidden');
    }

    document.documentElement.dataset.ready = 'true';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
