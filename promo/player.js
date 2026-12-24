(function () {
  'use strict';

  const TOTAL = 56.0;
  const W = 1920;
  const H = 1080;
  const TAU = Math.PI * 2;

  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOutQuint = (t) => 1 - Math.pow(1 - t, 5);

  function mulberry32(seed) {
    let state = seed >>> 0;
    return () => {
      state += 0x6D2B79F5;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const byId = (id) => document.getElementById(id);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  const sceneNight = byId('scene-night');
  const sceneAwake = byId('scene-awake');
  const sceneMeet = byId('scene-meet');
  const sceneChat = byId('scene-chat');
  const sceneScope = byId('scene-scope');
  const scenePrivacy = byId('scene-privacy');
  const sceneGoodnight = byId('scene-goodnight');
  const subtitle = byId('subtitle');
  const fade = byId('fade');
  const grain = byId('grain');

  const starsCanvas = byId('stars');
  const starsContext = starsCanvas.getContext('2d');

  const SUBTITLES = [
    { start: 0.50, end: 5.40, text: '夜深了。身体很累，大脑却还在开会。' },
    { start: 6.50, end: 9.40, text: '越想睡，越清醒？' },
    { start: 10.50, end: 17.30, text: '认识 DeepSleep。一个只聊睡眠的 AI 伙伴。' },
    { start: 18.50, end: 27.30, text: '把入睡困扰说出来。它会给出今晚就能试试的方法，也会用深度思考，拆解更复杂的问题。' },
    { start: 28.50, end: 37.30, text: '它不跑题。不是睡眠的问题，会被温柔地拒绝。只聊睡眠，才更专注。' },
    { start: 38.50, end: 45.30, text: '你的 DeepSeek 密钥，只保存在浏览器里。历史记录，也只留在本机。' },
    { start: 46.50, end: 49.95, text: 'DeepSleep。把夜晚，还给睡眠。现在，开始你的晚安对话。' },
  ];

  function reveal(element, local, start, options = {}) {
    if (!element) return 0;
    const duration = options.duration ?? 0.6;
    const distance = options.distance ?? 26;
    const blurAmount = options.blur ?? 10;
    const fromScale = options.fromScale ?? 1;
    const progress = clamp01((local - start) / duration);
    const eased = easeOutCubic(progress);
    const scale = lerp(fromScale, 1, eased);
    element.style.opacity = String(eased);
    element.style.transform = `translate3d(0, ${(1 - eased) * distance}px, 0) scale(${scale})`;
    element.style.filter = progress >= 1 ? 'none' : `blur(${(1 - eased) * blurAmount}px)`;
    return eased;
  }

  function prepareChars() {
    for (const element of qsa('.chars')) {
      const text = element.textContent;
      element.setAttribute('aria-label', text);
      const fragment = document.createDocumentFragment();
      for (const character of Array.from(text)) {
        const span = document.createElement('span');
        span.className = 'char';
        span.textContent = character === ' ' ? '\u00A0' : character;
        fragment.append(span);
      }
      element.replaceChildren(fragment);
    }
  }

  function updateChars(scene, local) {
    for (const element of qsa('.chars', scene)) {
      const start = Number.parseFloat(element.dataset.start || '0');
      const stagger = Number.parseFloat(element.dataset.stagger || '0.06');
      const duration = Number.parseFloat(element.dataset.dur || '0.55');
      const characters = element.querySelectorAll('.char');
      for (let index = 0; index < characters.length; index += 1) {
        const character = characters[index];
        const progress = clamp01((local - start - index * stagger) / duration);
        const eased = easeOutCubic(progress);
        character.style.opacity = String(progress <= 0 ? 0 : eased);
        character.style.transform = `translate3d(0, ${(1 - eased) * 0.38}em, 0)`;
        character.style.filter = progress >= 1 ? 'none' : `blur(${(1 - eased) * 8}px)`;
      }
    }
  }

  /* ----------------------------------------------------------------------
     Starfield / atmosphere
     ---------------------------------------------------------------------- */

  const random = mulberry32(20261223);
  const stars = Array.from({ length: 280 }, () => {
    const bigger = random() < 0.12;
    return {
      x: random() * W,
      y: random() * H,
      radius: bigger ? 1.6 + random() * 1.15 : 0.55 + random() * 0.9,
      alpha: 0.25 + random() * 0.58,
      twinkle: 0.35 + random() * 0.8,
      phase: random() * TAU,
      warm: random() < 0.16,
      big: bigger,
    };
  });

  function drawShootingStar(t, spec) {
    const progress = clamp01((t - spec.start) / spec.duration);
    if (progress <= 0 || progress >= 1) return;
    const eased = easeOutCubic(progress);
    const x = spec.x + spec.dx * eased;
    const y = spec.y + spec.dy * eased;
    const lengthX = spec.dx * 0.1 * (0.45 + 0.55 * progress);
    const lengthY = spec.dy * 0.1 * (0.45 + 0.55 * progress);
    const alpha = Math.sin(progress * Math.PI);
    const gradient = starsContext.createLinearGradient(x, y, x - lengthX, y - lengthY);
    gradient.addColorStop(0, `rgba(239, 245, 255, ${alpha * 0.95})`);
    gradient.addColorStop(0.35, `rgba(190, 209, 255, ${alpha * 0.55})`);
    gradient.addColorStop(1, 'rgba(170, 192, 255, 0)');
    starsContext.save();
    starsContext.globalCompositeOperation = 'lighter';
    starsContext.strokeStyle = gradient;
    starsContext.lineWidth = 2.2;
    starsContext.lineCap = 'round';
    starsContext.beginPath();
    starsContext.moveTo(x, y);
    starsContext.lineTo(x - lengthX, y - lengthY);
    starsContext.stroke();
    starsContext.restore();
  }

  function drawStars(t) {
    starsContext.clearRect(0, 0, W, H);
    for (const star of stars) {
      const pulse = 0.64 + 0.36 * Math.sin(t * star.twinkle + star.phase);
      const alpha = star.alpha * pulse;
      starsContext.beginPath();
      starsContext.fillStyle = star.warm
        ? `rgba(255, 226, 177, ${alpha})`
        : `rgba(197, 216, 255, ${alpha})`;
      starsContext.arc(star.x, star.y, star.radius, 0, TAU);
      starsContext.fill();
      if (star.big) {
        starsContext.beginPath();
        starsContext.fillStyle = `rgba(165, 192, 255, ${alpha * 0.105})`;
        starsContext.arc(star.x, star.y, star.radius * 4.2, 0, TAU);
        starsContext.fill();
      }
    }
    drawShootingStar(t, { start: 1.05, duration: 0.92, x: 1670, y: 92, dx: -430, dy: 220 });
    drawShootingStar(t, { start: 49.15, duration: 1.0, x: 320, y: 132, dx: 420, dy: -70 });
  }

  function buildGrain() {
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    const image = context.createImageData(180, 180);
    const rng = mulberry32(77123);
    for (let i = 0; i < image.data.length; i += 4) {
      const value = 160 + Math.floor(rng() * 95);
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = Math.floor(rng() * 58);
    }
    context.putImageData(image, 0, 0);
    grain.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;
  }

  /* ----------------------------------------------------------------------
     Scene 01 — 夜深了
     ---------------------------------------------------------------------- */

  const nightKicker = byId('night-kicker');
  const nightSub = byId('night-sub');
  const nightMoon = byId('night-moon');
  const nightIndex = byId('night-index');
  const nightThoughts = qsa('#night-thoughts .thought');
  const thoughtRotations = [-4, 4, -2.5, 3];

  function updateNight(local) {
    updateChars(sceneNight, local);
    reveal(nightKicker, local, 0.3, { duration: 0.65, distance: 15, blur: 6 });

    const moonProgress = easeOutCubic(clamp01((local - 0.12) / 1.75));
    const moonFloat = Math.sin(local * 0.55 + 0.5) * 4.5;
    nightMoon.style.opacity = String(moonProgress);
    nightMoon.style.transform = `translate3d(0, ${lerp(66, 0, moonProgress) + moonFloat}px, 0) scale(${lerp(0.935, 1, moonProgress) + local * 0.0022}) rotate(${Math.sin(local * 0.42) * 0.45}deg)`;

    reveal(nightSub, local, 2.14, { duration: 0.72, distance: 20, blur: 7 });
    reveal(nightIndex, local, 1.3, { duration: 0.65, distance: 8, blur: 3 });

    nightThoughts.forEach((thought, index) => {
      const start = Number.parseFloat(thought.dataset.start || '2.6');
      const drift = Number.parseFloat(thought.dataset.drift || '1');
      const progress = clamp01((local - start) / 0.58);
      const eased = easeOutCubic(progress);
      const floatY = Math.sin(local * 0.78 * drift + index * 1.7) * 6;
      const floatX = Math.cos(local * 0.42 * drift + index) * 3;
      thought.style.opacity = String(progress <= 0 ? 0 : eased);
      thought.style.transform = `translate3d(${(1 - eased) * 24 + floatX}px, ${(1 - eased) * 16 + floatY}px, 0) rotate(${thoughtRotations[index]}deg) scale(${lerp(0.93, 1, eased)})`;
      thought.style.filter = progress >= 1 ? 'none' : `blur(${(1 - eased) * 7}px)`;
    });
  }

  /* ----------------------------------------------------------------------
     Scene 02 — 越想睡，越清醒？
     ---------------------------------------------------------------------- */

  const awakeKicker = byId('awake-kicker');
  const awakeNote = byId('awake-note');
  const awakeClock = byId('awake-clock');
  const clockTicks = byId('clock-ticks');
  const clockTime = byId('clock-time');
  const awakeIndex = byId('awake-index');

  function updateAwake(local) {
    updateChars(sceneAwake, local);
    reveal(awakeKicker, local, 0.2, { duration: 0.6, distance: 14, blur: 5 });
    reveal(awakeNote, local, 2.5, { duration: 0.7, distance: 20, blur: 6 });
    reveal(awakeIndex, local, 1.35, { duration: 0.65, distance: 8, blur: 3 });

    const clockProgress = easeOutCubic(clamp01((local - 0.16) / 0.9));
    awakeClock.style.opacity = String(clockProgress);
    awakeClock.style.transform = `translate3d(${(1 - clockProgress) * 58}px, 0, 0) scale(${lerp(0.92, 1, clockProgress)})`;
    clockTicks.style.transform = `rotate(${local * 3.2}deg)`;
    const timePulse = 1 + Math.sin(local * 2.3) * 0.008;
    clockTime.style.transform = `scale(${timePulse})`;
    clockTime.style.opacity = String(clockProgress * (0.9 + Math.sin(local * 2.3 + 0.6) * 0.08));
  }

  /* ----------------------------------------------------------------------
     Scene 03 — Meet DeepSleep
     ---------------------------------------------------------------------- */

  const meetEyebrow = byId('meet-eyebrow');
  const meetLockup = byId('meet-lockup');
  const meetRule = byId('meet-rule');
  const meetPills = qsa('#meet-pills .meet-pill');
  const meetFootnote = byId('meet-footnote');
  const meetOrbitOne = byId('meet-orbit-one');
  const meetOrbitTwo = byId('meet-orbit-two');

  function updateMeet(local) {
    updateChars(sceneMeet, local);
    reveal(meetEyebrow, local, 0.26, { duration: 0.65, distance: 12, blur: 5 });

    const lockupProgress = easeOutCubic(clamp01((local - 0.38) / 0.9));
    meetLockup.style.opacity = String(lockupProgress);
    meetLockup.style.transform = `translate3d(0, ${(1 - lockupProgress) * 38}px, 0) scale(${lerp(0.92, 1, lockupProgress)})`;
    meetLockup.style.filter = lockupProgress >= 1 ? 'none' : `blur(${(1 - lockupProgress) * 9}px)`;

    meetOrbitOne.style.transform = `rotate(${local * 2.0}deg)`;
    meetOrbitTwo.style.transform = `rotate(${local * -1.15}deg)`;

    const ruleProgress = easeOutCubic(clamp01((local - 3.2) / 0.72));
    meetRule.style.opacity = String(ruleProgress);
    meetRule.style.transform = `scaleX(${lerp(0.18, 1, ruleProgress)})`;

    meetPills.forEach((pill, index) => {
      reveal(pill, local, 3.62 + index * 0.21, { duration: 0.55, distance: 16, blur: 7 });
    });
    reveal(meetFootnote, local, 5.05, { duration: 0.65, distance: 12, blur: 5 });
  }

  /* ----------------------------------------------------------------------
     Scene 04 — Real app UI
     ---------------------------------------------------------------------- */

  const chatKicker = byId('chat-kicker');
  const chatSteps = qsa('#chat-steps .chat-step');
  const chatFrame = byId('chat-frame');
  const chatShotA = byId('chat-shot-a');
  const chatShotB = byId('chat-shot-b');
  const chatBadge = byId('chat-badge');
  const chatStepStarts = [0.95, 2.35, 5.05];

  function updateChat(local) {
    updateChars(sceneChat, local);
    reveal(chatKicker, local, 0.18, { duration: 0.6, distance: 14, blur: 5 });

    const frameProgress = easeOutCubic(clamp01((local - 0.06) / 0.82));
    chatFrame.style.opacity = String(frameProgress);
    chatFrame.style.transform = `translate3d(0, ${(1 - frameProgress) * 68}px, 0) scale(${lerp(0.955, 1, frameProgress)})`;
    chatFrame.style.filter = frameProgress >= 1 ? 'none' : `blur(${(1 - frameProgress) * 7}px)`;

    reveal(chatBadge, local, 0.7, { duration: 0.55, distance: 10, blur: 5, fromScale: 0.92 });

    chatSteps.forEach((step, index) => {
      const start = chatStepStarts[index];
      const nextStart = chatStepStarts[index + 1] ?? Infinity;
      const progress = clamp01((local - start) / 0.56);
      const eased = easeOutCubic(progress);
      const active = local >= start && local < nextStart;
      step.classList.toggle('active', active);
      step.style.opacity = String(progress <= 0 ? 0 : eased * (active ? 1 : 0.7));
      step.style.transform = `translate3d(${(1 - eased) * -20}px, 0, 0)`;
      step.style.filter = progress >= 1 ? 'none' : `blur(${(1 - eased) * 5}px)`;
    });

    const switchProgress = easeInOutCubic(clamp01((local - 5.32) / 0.86));
    chatShotA.style.opacity = String(1 - switchProgress);
    chatShotB.style.opacity = String(switchProgress);
    const zoomA = 1 + 0.024 * easeInOutCubic(clamp01((local - 0.85) / 4.6));
    const zoomB = 1 + 0.06 * easeInOutCubic(clamp01((local - 5.55) / 5.3));
    chatShotA.style.transform = `scale(${zoomA})`;
    chatShotB.style.transform = `scale(${zoomB})`;
  }

  /* ----------------------------------------------------------------------
     Scene 05 — Scope guard
     ---------------------------------------------------------------------- */

  const scopeKicker = byId('scope-kicker');
  const scopeNote = byId('scope-note');
  const scopeBadges = qsa('#scope-badges .scope-badge');
  const scopeChat = byId('scope-chat');
  const scopeUser = byId('scope-user');
  const scopeTyping = byId('scope-typing');
  const scopeTypingDots = qsa('#scope-typing i');
  const scopeAssistant = byId('scope-assistant');
  const scopeChip = byId('scope-chip');
  const scopeFoot = byId('scope-foot');
  const scopeGuard = byId('scope-guard');

  function updateScope(local) {
    updateChars(sceneScope, local);
    reveal(scopeKicker, local, 0.2, { duration: 0.6, distance: 14, blur: 5 });
    reveal(scopeNote, local, 2.0, { duration: 0.7, distance: 18, blur: 6 });
    scopeBadges.forEach((badge, index) => {
      reveal(badge, local, 4.92 + index * 0.22, { duration: 0.55, distance: 16, blur: 7 });
    });

    const cardProgress = easeOutCubic(clamp01((local - 0.22) / 0.84));
    scopeChat.style.opacity = String(cardProgress);
    scopeChat.style.transform = `translate3d(${(1 - cardProgress) * 64}px, 0, 0) scale(${lerp(0.95, 1, cardProgress)})`;
    scopeChat.style.filter = cardProgress >= 1 ? 'none' : `blur(${(1 - cardProgress) * 7}px)`;

    const userProgress = easeOutCubic(clamp01((local - 1.15) / 0.52));
    scopeUser.style.opacity = String(userProgress);
    scopeUser.style.transform = `translate3d(${(1 - userProgress) * 28}px, 0, 0) scale(${lerp(0.92, 1, userProgress)})`;

    const typingIn = easeOutCubic(clamp01((local - 2.28) / 0.25));
    const typingOut = 1 - clamp01((local - 3.02) / 0.25);
    scopeTyping.style.opacity = String(typingIn * typingOut);
    scopeTypingDots.forEach((dot, index) => {
      const bounce = 0.5 + 0.5 * Math.sin(local * 8.2 - index * 0.95);
      dot.style.transform = `translateY(${-3 * bounce}px)`;
      dot.style.opacity = String(0.45 + 0.5 * bounce);
    });

    const assistantProgress = easeOutCubic(clamp01((local - 3.08) / 0.58));
    scopeAssistant.style.opacity = String(assistantProgress);
    scopeAssistant.style.transform = `translate3d(0, ${(1 - assistantProgress) * 20}px, 0)`;
    reveal(scopeChip, local, 3.82, { duration: 0.52, distance: 12, blur: 5 });
    reveal(scopeFoot, local, 4.25, { duration: 0.6, distance: 10, blur: 4 });

    const guardProgress = easeOutCubic(clamp01((local - 3.55) / 0.6));
    scopeGuard.style.opacity = String(guardProgress);
    scopeGuard.style.transform = `translate3d(0, ${(1 - guardProgress) * -16}px, 0) rotate(${guardProgress * 2}deg) scale(${lerp(0.92, 1, guardProgress)})`;
    scopeGuard.style.filter = guardProgress >= 1 ? 'none' : `blur(${(1 - guardProgress) * 6}px)`;
  }

  /* ----------------------------------------------------------------------
     Scene 06 — Privacy
     ---------------------------------------------------------------------- */

  const privacyKicker = byId('privacy-kicker');
  const privacyLede = byId('privacy-lede');
  const privacyPoints = qsa('#privacy-points .privacy-point');
  const privacyCard = byId('privacy-card');
  const privacyInput = byId('privacy-input');
  const privacyHistory = byId('privacy-history');
  const privacyFootnote = byId('privacy-footnote');

  function updatePrivacy(local) {
    updateChars(scenePrivacy, local);
    reveal(privacyKicker, local, 0.2, { duration: 0.6, distance: 14, blur: 5 });
    reveal(privacyLede, local, 2.0, { duration: 0.72, distance: 20, blur: 7 });

    privacyPoints.forEach((point) => {
      const start = Number.parseFloat(point.dataset.start || '1.2');
      reveal(point, local, start, { duration: 0.55, distance: 16, blur: 7 });
    });

    const cardProgress = easeOutCubic(clamp01((local - 0.2) / 0.84));
    privacyCard.style.opacity = String(cardProgress);
    privacyCard.style.transform = `translate3d(0, ${(1 - cardProgress) * 52}px, 0) scale(${lerp(0.96, 1, cardProgress)})`;
    privacyCard.style.filter = cardProgress >= 1 ? 'none' : `blur(${(1 - cardProgress) * 7}px)`;

    const focusWindow = clamp01((local - 1.22) / 1.55);
    const focusPulse = Math.sin(focusWindow * Math.PI);
    privacyInput.style.boxShadow = `0 0 0 ${4 + focusPulse * 6}px rgba(99, 127, 255, ${0.055 + focusPulse * 0.09}), 0 0 ${18 + focusPulse * 22}px rgba(86, 114, 255, ${0.05 + focusPulse * 0.1}), inset 0 1px 0 rgba(255,255,255,.035)`;
    privacyInput.style.borderColor = `rgba(${Math.round(lerp(154, 181, focusPulse))}, ${Math.round(lerp(177, 198, focusPulse))}, ${Math.round(lerp(255, 255, focusPulse))}, ${lerp(0.31, 0.56, focusPulse)})`;

    const historyProgress = easeOutCubic(clamp01((local - 4.15) / 0.68));
    privacyHistory.style.opacity = String(historyProgress);
    privacyHistory.style.transform = `translate3d(0, ${(1 - historyProgress) * 18}px, 0)`;

    reveal(privacyFootnote, local, 4.95, { duration: 0.65, distance: 12, blur: 5 });
  }

  /* ----------------------------------------------------------------------
     Scene 07 — Goodnight (end card)
     ---------------------------------------------------------------------- */

  const finalLockup = byId('final-lockup');
  const finalOrbitA = byId('final-orbit-a');
  const finalOrbitB = byId('final-orbit-b');
  const finalTagline = byId('final-tagline');
  const finalWebsite = byId('final-website');
  const finalUrl = byId('final-url');
  const finalSmall = byId('final-small');
  const finalGoodnight = byId('final-goodnight');

  function updateGoodnight(local) {
    updateChars(sceneGoodnight, local);
    const lockupProgress = easeOutCubic(clamp01((local - 0.22) / 0.95));
    finalLockup.style.opacity = String(lockupProgress);
    finalLockup.style.transform = `translate3d(0, ${(1 - lockupProgress) * 38}px, 0) scale(${lerp(0.93, 1, lockupProgress)})`;
    finalLockup.style.filter = lockupProgress >= 1 ? 'none' : `blur(${(1 - lockupProgress) * 9}px)`;

    finalOrbitA.style.transform = `rotate(${local * 1.4}deg)`;
    finalOrbitB.style.transform = `rotate(${local * -0.85}deg)`;

    // The five CTA beats line up with the 120 BPM score at 50.0 / 50.5 / 51.0 / 51.5 / 52.0 s.
    reveal(finalTagline, local, 4.0, { duration: 0.72, distance: 18, blur: 6 });
    reveal(finalWebsite, local, 4.5, { duration: 0.72, distance: 20, blur: 7, fromScale: 0.93 });
    reveal(finalUrl, local, 5.0, { duration: 0.72, distance: 18, blur: 7, fromScale: 0.95 });
    reveal(finalSmall, local, 5.5, { duration: 0.65, distance: 12, blur: 5 });
    reveal(finalGoodnight, local, 6.0, { duration: 0.72, distance: 10, blur: 4 });
  }

  /* ----------------------------------------------------------------------
     Timeline
     ---------------------------------------------------------------------- */

  const SCENES = [
    // 120 BPM / 2 s per bar: every cut lands on a bar line (0, 6, 10, 18, 28, 38, 46, 56 s).
    { key: 'night', start: 0.0, end: 6.0, fin: 0.82, fout: 0.52, update: updateNight },
    { key: 'awake', start: 6.0, end: 10.0, fin: 0.5, fout: 0.48, update: updateAwake },
    { key: 'meet', start: 10.0, end: 18.0, fin: 0.52, fout: 0.5, update: updateMeet },
    { key: 'chat', start: 18.0, end: 28.0, fin: 0.52, fout: 0.5, update: updateChat },
    { key: 'scope', start: 28.0, end: 38.0, fin: 0.52, fout: 0.5, update: updateScope },
    { key: 'privacy', start: 38.0, end: 46.0, fin: 0.52, fout: 0.5, update: updatePrivacy },
    { key: 'goodnight', start: 46.0, end: 56.0, fin: 0.74, fout: 0.96, update: updateGoodnight },
  ];
  const sceneElements = {
    night: sceneNight,
    awake: sceneAwake,
    meet: sceneMeet,
    chat: sceneChat,
    scope: sceneScope,
    privacy: scenePrivacy,
    goodnight: sceneGoodnight,
  };

  function updateSubtitle(t) {
    const current = SUBTITLES.find((item) => t >= item.start && t <= item.end);
    if (!current) {
      subtitle.textContent = '';
      subtitle.style.opacity = '0';
      return;
    }
    const fadeIn = clamp01((t - current.start) / 0.24);
    const fadeOut = clamp01((current.end - t) / 0.24);
    subtitle.textContent = current.text;
    subtitle.style.opacity = String(easeOutCubic(Math.min(fadeIn, fadeOut)));
  }

  function renderAt(milliseconds) {
    const t = Math.max(0, Math.min(milliseconds / 1000, TOTAL - 0.0001));
    drawStars(t);

    for (const scene of SCENES) {
      const element = sceneElements[scene.key];
      const duration = scene.end - scene.start;
      const local = t - scene.start;
      const active = local >= 0 && local < duration;
      if (!active) {
        element.style.visibility = 'hidden';
        element.style.opacity = '0';
        continue;
      }
      const fadeIn = easeOutCubic(clamp01(local / scene.fin));
      const fadeOut = 1 - easeInOutCubic(clamp01((local - (duration - scene.fout)) / scene.fout));
      element.style.visibility = 'visible';
      element.style.opacity = String(fadeIn * fadeOut);
      element.style.transform = `translate3d(0, ${(1 - fadeIn) * 12 - (1 - fadeOut) * 16}px, 0) scale(${1.013 - 0.013 * fadeIn})`;
      scene.update(local, duration);
    }

    updateSubtitle(t);

    const startFade = 1 - easeOutCubic(clamp01(t / 0.78));
    const endFade = easeInOutCubic(clamp01((t - (TOTAL - 0.95)) / 0.95));
    fade.style.opacity = String(Math.max(startFade, endFade));
    grain.style.backgroundPosition = `${(t * 19) % 200}px ${(t * 13) % 200}px`;
  }

  function prepare() {
    prepareChars();
    buildGrain();
    renderAt(0);

    const captureMode = new URLSearchParams(window.location.search).has('capture');
    if (captureMode) {
      window.renderAt = renderAt;
      window.PROMO_DURATION = TOTAL;
      document.documentElement.dataset.ready = 'true';
      return;
    }

    window.renderAt = renderAt;
    window.PROMO_DURATION = TOTAL;
    let startTime = null;
    const initialSeconds = Number.parseFloat(new URLSearchParams(window.location.search).get('t') || '0');
    function tick(now) {
      if (startTime === null) startTime = now - initialSeconds * 1000;
      const elapsed = now - startTime;
      renderAt(elapsed >= TOTAL * 1000 ? TOTAL * 1000 - 1 : elapsed);
      window.requestAnimationFrame(tick);
    }
    window.requestAnimationFrame(tick);
    document.documentElement.dataset.ready = 'true';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', prepare, { once: true });
  } else {
    prepare();
  }
})();
