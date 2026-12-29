// ==UserScript==
// @name         Stop Auto Scroll
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      2026.12.29.0954
// @description  读到一半引用提问、回车后，页面停在原阅读位置，不再跳到底部；回复生成时也不强制跟随。只有你本来就停在底部时才照常跟随。Alt+Shift+S 开/关。
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @run-at       document-start
// @grant        none
// @inject-into  page
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-04.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-04.user.js
// ==/UserScript==
// Script version: 2.0.1

(() => {
  'use strict';
  if (window.__asb) return;

  // ───────── 可调参数 ─────────
  const CFG = {
    bottomPx: 48,        // 距底部小于此值 = “在底部”，此时允许站点照常跟随新内容
    minJumpPx: 8,        // 小于此位移的程序滚动直接放行（布局微调）
    navGraceMs: 2500,    // 打开/切换对话后，放行站点自身的定位滚动
    clickGraceMs: 1200,  // 点击“↓ 回到底部”这类按钮后放行
    apiAllowMs: 1000,    // 被放行的程序滚动（含平滑动画）不被兜底逻辑误还原
    wheelIntentMs: 700,
    keyIntentMs: 1000,
    touchIntentMs: 1500,
  };

  const S = {
    enabled: true,
    debug: (() => { try { return localStorage.getItem('asb-debug') === '1'; } catch { return false; } })(),
    stats: { blocked: 0, reverted: 0, allowed: 0 },
    userIntentUntil: 0,
    pointerHeld: false,
    pointerOnScroller: false,
    navGraceUntil: performance.now() + CFG.navGraceMs, // 页面初次加载也放行
    clickGraceUntil: 0,
    apiAllowedUntil: 0,
    restoring: false,
  };
  window.__asb = S; // 调试用：控制台查看 __asb.stats

  const now = () => performance.now();
  const log = (...a) => { if (S.debug) console.log('[防滚动]', ...a); };

  // ───────── 保存原生方法 ─────────
  const EP = Element.prototype;
  const topDesc = Object.getOwnPropertyDescriptor(EP, 'scrollTop');
  const getTop = el => topDesc.get.call(el);
  const setTop = (el, v) => topDesc.set.call(el, v);
  const orig = {
    scrollTo: EP.scrollTo,
    scrollBy: EP.scrollBy,
    scroll: EP.scroll,
    scrollIntoView: EP.scrollIntoView,
    scrollIntoViewIfNeeded: EP.scrollIntoViewIfNeeded,
    wScrollTo: window.scrollTo,
    wScrollBy: window.scrollBy,
    wScroll: window.scroll,
    focus: HTMLElement.prototype.focus,
  };
  const root = () => document.scrollingElement || document.documentElement;
  const SCROLLABLE = /(auto|scroll|overlay)/;

  // ───────── 只管“主对话区”这种大滚动容器 ─────────
  const guardCache = new WeakMap();
  function isGuarded(el) {
    if (!S.enabled || !el || el.nodeType !== 1) return false;
    const t = now();
    const c = guardCache.get(el);
    if (c && t - c.t < 1000) return c.v;
    let v = false;
    try {
      if (el === root()) {
        v = el.scrollHeight > el.clientHeight + 4;
      } else {
        v = SCROLLABLE.test(getComputedStyle(el).overflowY)
          && el.clientHeight >= innerHeight * 0.45
          && el.clientWidth >= innerWidth * 0.3
          && !el.closest('nav, aside, [role="dialog"], [role="listbox"], [role="menu"], textarea, [contenteditable="true"], pre');
      }
    } catch (_) { /* ignore */ }
    guardCache.set(el, { v, t });
    return v;
  }

  // ───────── 每个容器的阅读状态 ─────────
  const states = new WeakMap();
  function st(el) {
    let s = states.get(el);
    if (!s) {
      s = { atBottom: true, lastTop: getTop(el), anchor: null, anchorY: 0 };
      states.set(el, s);
    }
    return s;
  }
  const distToBottom = el => el.scrollHeight - getTop(el) - el.clientHeight;
  function viewRect(el) {
    if (el === root()) return { top: 0, left: 0, width: innerWidth, height: innerHeight };
    return el.getBoundingClientRect();
  }
  // 记录当前位置 + 一个“阅读锚点”元素（视口上部 30% 处的那段内容）
  function record(el) {
    const s = st(el);
    s.lastTop = getTop(el);
    s.atBottom = distToBottom(el) < CFG.bottomPx;
    const r = viewRect(el);
    const x = r.left + r.width / 2;
    const y = Math.max(r.top, 0) + Math.min(r.height * 0.3, 220);
    const a = document.elementFromPoint(x, y);
    if (a && a !== el && (el === root() || el.contains(a))) {
      s.anchor = a;
      s.anchorY = a.getBoundingClientRect().top;
    } else {
      s.anchor = null;
    }
  }

  // ───────── 判断：这次程序滚动要不要拦 ─────────
  function shouldBlock(el, targetTop) {
    if (!isGuarded(el) || S.restoring) return false;
    const t = now();
    if (t < S.navGraceUntil || t < S.clickGraceUntil) return false;
    if (st(el).atBottom) return false; // 本来就在底部 → 照常跟随
    if (targetTop != null && Math.abs(targetTop - getTop(el)) < CFG.minJumpPx) return false;
    return true;
  }
  function guard(el, targetTop, name, fn, self, args) {
    if (shouldBlock(el, targetTop)) {
      S.stats.blocked++;
      log('拦截', name, el);
      return undefined;
    }
    if (isGuarded(el)) { S.apiAllowedUntil = now() + CFG.apiAllowMs; S.stats.allowed++; }
    return fn.apply(self, args);
  }
  function targetOf(el, a, b, relative) {
    let top = (a && typeof a === 'object') ? a.top : b;
    if (top == null || isNaN(top)) return null;
    top = Number(top);
    return relative ? getTop(el) + top : top;
  }
  function scrollerOf(el) {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      try {
        if (SCROLLABLE.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
      } catch (_) { /* ignore */ }
    }
    return root();
  }

  // ───────── 拦截所有程序滚动入口 ─────────
  Object.defineProperty(EP, 'scrollTop', {
    configurable: true,
    enumerable: topDesc.enumerable,
    get() { return topDesc.get.call(this); },
    set(v) {
      if (shouldBlock(this, Number(v))) { S.stats.blocked++; log('拦截 scrollTop', this); return; }
      if (isGuarded(this)) { S.apiAllowedUntil = now() + CFG.apiAllowMs; S.stats.allowed++; }
      topDesc.set.call(this, v);
    },
  });
  EP.scrollTo = function (a, b) { return guard(this, targetOf(this, a, b, false), 'scrollTo', orig.scrollTo, this, arguments); };
  EP.scroll = function (a, b) { return guard(this, targetOf(this, a, b, false), 'scroll', orig.scroll, this, arguments); };
  EP.scrollBy = function (a, b) { return guard(this, targetOf(this, a, b, true), 'scrollBy', orig.scrollBy, this, arguments); };
  EP.scrollIntoView = function () { return guard(scrollerOf(this), null, 'scrollIntoView', orig.scrollIntoView, this, arguments); };
  if (orig.scrollIntoViewIfNeeded) {
    EP.scrollIntoViewIfNeeded = function () { return guard(scrollerOf(this), null, 'scrollIntoViewIfNeeded', orig.scrollIntoViewIfNeeded, this, arguments); };
  }
  window.scrollTo = function (a, b) { const r = root(); return guard(r, targetOf(r, a, b, false), 'window.scrollTo', orig.wScrollTo, window, arguments); };
  window.scroll = function (a, b) { const r = root(); return guard(r, targetOf(r, a, b, false), 'window.scroll', orig.wScroll, window, arguments); };
  window.scrollBy = function (a, b) { const r = root(); return guard(r, targetOf(r, a, b, true), 'window.scrollBy', orig.wScrollBy, window, arguments); };

  // 输入框获得焦点时不顺带滚动页面（输入框本来就在视口内时）
  HTMLElement.prototype.focus = function (opts) {
    if (S.enabled && (this.isContentEditable || this.tagName === 'TEXTAREA' || this.tagName === 'INPUT')) {
      const r = this.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight) {
        return orig.focus.call(this, Object.assign({}, opts, { preventScroll: true }));
      }
    }
    return orig.focus.apply(this, arguments);
  };

  // ───────── 识别“你自己在滚” ─────────
  const isEditable = el => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const intent = ms => { S.userIntentUntil = Math.max(S.userIntentUntil, now() + ms); };
  const cap = { capture: true, passive: true };

  addEventListener('wheel', () => intent(CFG.wheelIntentMs), cap);
  addEventListener('touchstart', () => intent(CFG.touchIntentMs), cap);
  addEventListener('touchmove', () => intent(CFG.touchIntentMs), cap);
  addEventListener('touchend', () => intent(CFG.touchIntentMs), cap);
  addEventListener('pointerdown', e => {
    S.pointerHeld = true;                         // 拖选文字时的边缘自动滚动
    S.pointerOnScroller = isGuarded(e.target);    // 拖动/点击滚动条
  }, cap);
  const pointerEnd = () => {
    if (S.pointerOnScroller) intent(500);
    S.pointerHeld = false;
    S.pointerOnScroller = false;
  };
  addEventListener('pointerup', pointerEnd, cap);
  addEventListener('pointercancel', pointerEnd, cap);

  addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && e.code === 'KeyS') { e.preventDefault(); toggle(); return; }
    if (isEditable(e.target)) return;
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) intent(CFG.keyIntentMs);
  }, true);

  // 点击“↓ 回到底部”之类的按钮 → 短暂放行（引用/回复/发送/停止按钮除外）
  const SCROLL_WORDS = /scroll|bottom|latest|jump|down|底部|最新|向下|滚动|跳转/i;
  const NOT_SCROLL = /quote|reply|ask|send|submit|stop|引用|回复|询问|发送|停止/i;
  addEventListener('click', e => {
    const b = e.target && e.target.closest && e.target.closest('button, [role="button"]');
    if (!b) return;
    const text = (b.textContent || '').trim();
    const label = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), text]
      .filter(Boolean).join(' ');
    if (NOT_SCROLL.test(label)) return;
    if (SCROLL_WORDS.test(label) || !text) {
      S.clickGraceUntil = now() + CFG.clickGraceMs;
      log('放行按钮点击', label || '(图标按钮)');
    }
  }, true);

  // 切换对话时短暂放行，让站点把新对话定位好
  let lastPath = location.pathname;
  const onNav = () => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      S.navGraceUntil = now() + CFG.navGraceMs;
      log('切换对话，暂时放行');
    }
  };
  for (const m of ['pushState', 'replaceState']) {
    const o = history[m];
    history[m] = function () { const r = o.apply(this, arguments); onNav(); return r; };
  }
  addEventListener('popstate', onNav);

  // ───────── 兜底：漏网的“跳到底部”按阅读锚点还原 ─────────
  function revert(el, s) {
    let target = s.lastTop;
    if (s.anchor && s.anchor.isConnected) {
      target = getTop(el) + (s.anchor.getBoundingClientRect().top - s.anchorY);
    }
    S.restoring = true;
    setTop(el, target);
    S.stats.reverted++;
    log('还原阅读位置 →', Math.round(target));
    requestAnimationFrame(() => { S.restoring = false; record(el); });
  }

  addEventListener('scroll', e => {
    let el = e.target;
    if (el === document) el = root();
    if (!isGuarded(el)) return;
    const s = st(el);
    const t = now();
    const legit = S.restoring || S.pointerHeld
      || t < S.userIntentUntil || t < S.apiAllowedUntil
      || t < S.navGraceUntil || t < S.clickGraceUntil
      || s.atBottom || !document.hasFocus(); // 失焦时（如 Ctrl+F 查找栏）不干预
    if (!legit) {
      const cur = getTop(el);
      const movedDown = cur - s.lastTop > 2;
      const nearEnd = distToBottom(el) < el.clientHeight * 1.2;
      if (movedDown && nearEnd) { revert(el, s); return; }
    }
    record(el);
  }, true);

  // ───────── 开关 ─────────
  function toast(msg) {
    const d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;'
      + 'padding:8px 14px;border-radius:8px;background:rgba(40,40,40,.92);color:#fff;'
      + 'font:13px/1.4 system-ui,sans-serif;pointer-events:none;transition:opacity .3s';
    (document.body || document.documentElement).appendChild(d);
    setTimeout(() => { d.style.opacity = '0'; setTimeout(() => d.remove(), 400); }, 1400);
  }
  function toggle() {
    S.enabled = !S.enabled;
    toast(S.enabled ? '防自动滚动：已开启' : '防自动滚动：已关闭');
  }

  log('已启动 v2.0.1');
})();