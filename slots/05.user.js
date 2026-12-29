// ==UserScript==
// @name         Turn Off the Light
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      2026.12.29.0954
// @description  Turn off the Bilibili light in one click (press i or I)
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://www.bilibili.com/list/*
// @match        https://www.bilibili.com/festival/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-05.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-05.user.js
// ==/UserScript==
// Script version: 2026-10-24

(function () {
  'use strict';

  // 新旧版播放器里“关灯”开关可能出现的位置，按顺序尝试
  const SELECTORS = [
    '.bpx-player-ctrl-btn.bpx-player-ctrl-lamp',                          // 旧写法：独立的灯泡按钮
    '.bpx-player-ctrl-setting-lightoff input',                            // 新版：设置菜单里的“关灯模式”开关
    '.bpx-player-ctrl-setting-lightoff .bui-switch-input',
    '.bpx-player-ctrl-setting-lightoff .bui-checkbox-input',
    '.bilibili-player-video-btn-setting-right-others-content-lightoff input', // 更早的旧版播放器
  ];

  const findSwitch = () => {
    for (const s of SELECTORS) {
      const el = document.querySelector(s);
      if (el) return el;
    }
    return null;
  };

  // 正在打字时不触发：普通输入框、可编辑区域，以及评论区 Shadow DOM 里的输入框
  const isTyping = (e) => e.composedPath().some((el) =>
    el instanceof HTMLElement &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));

  const toggleLight = () => {
    let sw = findSwitch();
    if (sw) { sw.click(); return; }

    // 设置菜单是懒加载的：先模拟鼠标移到“设置”按钮上，让菜单渲染出来再找
    const setting = document.querySelector('.bpx-player-ctrl-setting');
    if (!setting) { console.warn('[关灯] 没找到播放器设置按钮'); return; }
    setting.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    setting.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    setTimeout(() => {
      sw = findSwitch();
      if (sw) sw.click();
      else console.warn('[关灯] 没找到关灯开关，B站可能又改了页面结构');
      setting.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      setting.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    }, 150);
  };

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyI') return;                       // 按物理按键判断，中文输入法开着也能用
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (isTyping(e)) return;
    e.preventDefault();
    toggleLight();
  }, true);
})();