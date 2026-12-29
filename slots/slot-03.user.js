// ==UserScript==
// @name         Dictation Hotkey
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      2026.12.29.0954
// @description  在 claude.ai 和 chatgpt.com 网页版用 右Alt+右Ctrl 开始 / 结束语音听写（等同于点击输入框里的听写按钮）
// @match        https://claude.ai/*
// @match        https://chatgpt.com/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-03.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-03.user.js
// ==/UserScript==
// Script version: 1.1

(() => {
  'use strict';

  // ---------- 各网站的目标按钮（按真实 aria-label 精确匹配，均已实测）----------
  // start：空闲时点它，开始听写
  // finish：听写中点它，结束并把文字放进输入框（不发送）
  //
  // Claude（英文界面）
  //   空闲：  Dictate            → 开始
  //   听写中：Finish dictation   → 结束
  //           Cancel dictation   → 永远不点
  //
  // ChatGPT（中文界面 / 英文界面）
  //   空闲：  听写 / Dictate                    → 开始
  //   听写中：停止听写 / Stop dictation         → 结束
  //           转录并发送 / Transcribe and send  → 永远不点（会直接发出去）
  //           取消听写 / Cancel dictation       → 永远不点
  const SITES = {
    'claude.ai': {
      start: ['Dictate'],
      finish: ['Finish dictation'],
    },
    'chatgpt.com': {
      start: ['听写', 'Dictate'],
      finish: ['停止听写', 'Stop dictation'],
    },
  };

  const site = SITES[location.hostname];
  if (!site) return;

  // 只认用户真正点得到的按钮。
  // Claude 录音时会在同一位置叠放一个隐藏的“Finish dictation”副本（inert、不可见），必须排除。
  function isClickable(el) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    if (el.disabled || el.getAttribute('aria-busy') === 'true') return false;
    if (el.closest('[inert]')) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.pointerEvents !== 'none';
  }

  function findButton(labels) {
    return [...document.querySelectorAll('button[aria-label]')].find((b) =>
      labels.includes(b.getAttribute('aria-label')) && isClickable(b));
  }

  // 听写中优先找“结束”；找不到再找“开始”。都找不到（例如正在转写）就不动作。
  function findTarget() {
    return findButton(site.finish) || findButton(site.start);
  }

  // 模拟一次完整的鼠标点击，兼容只监听 pointer 事件的按钮
  function realClick(el) {
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
    };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
  }

  // ---------- 快捷键：右 Alt + 右 Ctrl（只按这两个键，不加其他键）----------
  // e.code 报告的是物理键位：AltRight / ControlRight，和左边的键、键盘布局、输入法都无关。
  // 规则：只有这两个键同时按下、期间没按过任何别的键，松开时才触发。
  const TARGET = new Set(['AltRight', 'ControlRight']);
  const held = new Set();
  let armed = false;    // 两个键都已按下
  let polluted = false; // 期间按过别的键

  function reset() { held.clear(); armed = false; polluted = false; }

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    held.add(e.code);
    if (!TARGET.has(e.code)) {
      if (held.has('AltRight') || held.has('ControlRight')) polluted = true;
      return;
    }
    if (held.size === 2 && held.has('AltRight') && held.has('ControlRight')) {
      armed = true;
      e.preventDefault();
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (armed && TARGET.has(e.code)) {
      e.preventDefault(); // 避免松开 Alt 时激活浏览器菜单
      e.stopPropagation();
      if (!polluted) {
        const btn = findTarget();
        if (btn) realClick(btn); // 第一次开始听写，第二次结束并转成文字
      }
      armed = false;
    }
    held.delete(e.code);
    if (held.size === 0) polluted = false;
  }, true);

  // 切出窗口时收不到松开事件，回来时清零，避免按键状态卡住
  window.addEventListener('blur', reset);
})();