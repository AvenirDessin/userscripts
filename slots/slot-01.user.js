// ==UserScript==
// @name         Bilibili Audio Only
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      2026.12.29.0954
// @description  哔哩哔哩直播只听声音：在画质菜单里选「纯音频」，弹幕和聊天照常；断线自动续上。
// @author       天冰致琴（原作者）；Allen（修改）
// @license      MIT
// @match        https://live.bilibili.com/*
// @require      https://cdn.jsdelivr.net/npm/mpegts.js@1.8.2/dist/mpegts.js#sha256=bda31748736a69cb610c2edf4623e633f1f4f47b5bda83668c8d287e51b0c3a8
// @run-at       document-end
// @grant        unsafeWindow
// @noframes
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-01.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/slot-01.user.js
// ==/UserScript==
// Script version: 1.2.1

// 改自 Bilibili Live Audio Only 1.3.0（MIT，作者 天冰致琴）
// https://greasyfork.org/zh-CN/scripts/596883-bilibili-live-audio-only

(() => {
  'use strict';

  const CONFIG = Object.freeze({
    apiTimeoutMs: 10000,
    playerWaitMs: 6000,
    bufferTimeoutMs: 12000,
    watchdogMs: 1500,
    refreshStreamMs: 45 * 60 * 1000,
    refreshRetryMs: 5 * 60 * 1000,
    // 重连间隔逐次拉长，之后一直保持最后一档，不设次数上限
    reconnectDelaysMs: [1000, 2000, 5000, 10000, 20000, 30000],
    // 连续播放这么久才算恢复，重连间隔回到第一档
    stableMs: 30000,
    // 播放进度停住这么久，算断流
    frozenMs: 8000,
    // 下播后继续等这么久，主播没回来就关闭
    offlineGraceMs: 10 * 60 * 1000,
  });

  const state = {
    roomId: getRoomId(),
    enabled: false,
    connecting: false,
    waitingGesture: false,
    pipe: null,
    hostIndex: 0,
    offlineSince: 0,
    recovering: false,
    livePlayer: null,
    nativeStopped: false,
    volume: 1,
    muted: false,
    coverUrl: '',
    watchdogTimer: null,
    refreshTimer: null,
    recoverTimer: null,
    recoverCount: 0,
    generation: 0,
    statusTimer: null,
    shownPlaying: false,
  };

  if (!state.roomId) return;

  // 重试也没用、要按类型处理的错误
  class StreamError extends Error {
    constructor(kind, message) {
      super(message);
      this.kind = kind;
    }
  }

  const isCurrent = generation => generation === state.generation;

  function getRoomId() {
    const m = location.pathname.match(/^\/(?:blanc\/)?(\d+)(?:\/|$)/);
    return m ? m[1] : '';
  }

  function getLivePlayer() {
    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    return pageWindow.livePlayer || null;
  }

  function getNativeVideo() {
    return document.querySelector('#live-player video');
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function waitForLivePlayer() {
    const deadline = Date.now() + CONFIG.playerWaitMs;

    while (Date.now() < deadline) {
      const player = getLivePlayer();
      if (player && typeof player.pause === 'function') {
        return player;
      }
      await sleep(100);
    }

    const player = getLivePlayer();
    if (player && typeof player.pause === 'function') return player;

    throw new Error('B站播放器尚未就绪，请稍后再试');
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = CONFIG.apiTimeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await fetch(url, {
        ...options,
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildAudioApiUrl(roomId) {
    const p = new URLSearchParams({
      appkey: 'iVGUTjsxvpLeuDCf',
      build: '6215200',
      c_locale: 'zh_CN',
      channel: 'bili',
      codec: '0',
      device: 'android',
      device_name: 'VTR-AL00',
      dolby: '1',
      format: '0,2',
      free_type: '0',
      http: '1',
      mask: '0',
      mobi_app: 'android',
      network: 'wifi',
      no_playurl: '0',
      only_audio: '1',
      only_video: '0',
      platform: 'android',
      play_type: '0',
      protocol: '0,1',
      qn: '10000',
      s_locale: 'zh_CN',
      statistics: '{"appId":1,"platform":3,"version":"6.21.5","abtest":""}',
      ts: String(Math.floor(Date.now() / 1000)),
      room_id: String(roomId),
    });

    return `https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?${p}`;
  }

  async function getAudioOnlyUrls(roomId) {
    let response;

    try {
      response = await fetchWithTimeout(buildAudioApiUrl(roomId), {
        credentials: 'include',
        headers: {
          Accept: 'application/json, text/plain, */*',
        },
      });
    } catch (err) {
      throw new Error(`获取纯音频地址失败：${err?.message || err}`);
    }

    if (!response.ok) {
      throw new Error(`取流接口 HTTP ${response.status}`);
    }

    const json = await response.json();

    if (json.code !== 0) {
      throw new Error(`Bilibili 接口错误：${json.code} ${json.message || ''}`);
    }

    if (json.data?.live_status !== 1) {
      throw new StreamError('offline', '直播间当前未开播');
    }

    const streams = json.data?.playurl_info?.playurl?.stream || [];

    for (const stream of streams) {
      if (stream.protocol_name !== 'http_stream') continue;

      for (const format of stream.format || []) {
        if (format.format_name !== 'flv') continue;

        for (const codec of format.codec || []) {
          if (!codec?.base_url ||
              !Array.isArray(codec.url_info) ||
              codec.url_info.length === 0 ||
              codec.is_pushing === false) {
            continue;
          }

          const named = codec.url_info.filter(item =>
            item?.host && !/^https?:\/\/\d{1,3}(?:\.\d{1,3}){3}/i.test(item.host)
          );
          const usable = named.length ? named : codec.url_info.filter(item => item?.host);
          if (!usable.length) continue;

          // JSON 里的清晰度、码率、编码字段描述的是原视频流，不能用来判断是否纯音频
          return usable.map(info =>
            `${info.host}${codec.base_url}${info.extra || ''}`.replace(/^http:\/\//i, 'https://')
          );
        }
      }
    }

    // 只有 HLS 线路的房间，only_audio 参数不起作用
    throw new StreamError('unsupported', '这个直播间没有纯音频线路');
  }

  function getCoverFromPage() {
    const candidates = [
      document.querySelector('meta[property="og:image"]')?.content,
      document.querySelector('meta[name="twitter:image"]')?.content,
      document.querySelector('link[rel="image_src"]')?.href,
    ];

    return candidates.find(v => /^https?:\/\//i.test(v || '')) || '';
  }

  async function fetchRoomCover(roomId) {
    try {
      const url =
        `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`;
      const response = await fetchWithTimeout(url, {
        credentials: 'include',
        headers: { Accept: 'application/json, text/plain, */*' },
      }, 4000);

      if (!response.ok) return '';

      const json = await response.json();
      if (json.code !== 0 || !json.data) return '';

      return json.data.user_cover ||
        json.data.keyframe ||
        json.data.background ||
        '';
    } catch {
      return '';
    }
  }

  function applyCover() {
    const container = document.querySelector('#live-player');
    if (!container) return;

    container.classList.toggle('blao-active', state.enabled || state.connecting);

    if (state.coverUrl) {
      container.style.setProperty('--blao-cover', `url("${state.coverUrl.replace(/"/g, '\\"')}")`);
    } else {
      container.style.removeProperty('--blao-cover');
    }

  }

  function loadCoverInBackground(roomId, generation) {
    if (!state.coverUrl) {
      state.coverUrl = getCoverFromPage();
      applyCover();
    }

    fetchRoomCover(roomId).then(url => {
      if (!url || generation !== state.generation) return;
      state.coverUrl = url;
      applyCover();
    });
  }

  function captureNativeVolume() {
    const player = getLivePlayer();

    try {
      const info = player?.getPlayerInfo?.();
      const value = info?.volume?.value;
      const disabled = info?.volume?.disabled;

      if (typeof value === 'number' && Number.isFinite(value)) {
        state.volume = Math.max(0, Math.min(1, value / 100));
      }
      if (typeof disabled === 'boolean') {
        state.muted = disabled;
      }
    } catch {
      // Fallback below.
    }

    const video = getNativeVideo();
    if (video) {
      if (Number.isFinite(video.volume)) state.volume = video.volume;
      state.muted = video.muted;
    }
  }

  // 用暂停而不是 stopPlayback()：两者都会停止下载，但后者会让控制栏整条消失
  function stopNativePlayer() {
    state.livePlayer.pause();
    state.nativeStopped = true;
    state.shownPlaying = false;
  }

  // 控制栏的播放/暂停图标跟着原视频的 playing、pause 事件变，补发事件就能让它跟着纯音频走；
  // 原视频本身仍是暂停的，不会恢复下载
  function showPlaying(playing) {
    if (!state.enabled || state.shownPlaying === playing) return;
    const video = getNativeVideo();
    if (!video) return;
    state.shownPlaying = playing;
    for (const type of playing ? ['play', 'playing'] : ['pause']) {
      video.dispatchEvent(new Event(type));
    }
  }

  function destroyPipe(pipe) {
    if (!pipe || pipe.destroyed) return;
    pipe.destroyed = true;
    try { pipe.player.destroy(); } catch {}
    pipe.media.remove();
  }

  function createPipe(url) {
    const lib = typeof mpegts !== 'undefined' ? mpegts : window.mpegts;
    if (!lib?.createPlayer) throw new StreamError('fatal', '播放库 mpegts.js 未加载');
    if (!lib.isSupported()) throw new StreamError('fatal', '当前浏览器不支持播放');

    const media = document.createElement('video');
    media.className = 'blao-audio-media';
    media.style.display = 'none';
    media.preload = 'auto';
    media.volume = state.volume;
    media.muted = state.muted;
    document.body.appendChild(media);

    const player = lib.createPlayer({
      type: 'flv',
      isLive: true,
      hasVideo: false,
      hasAudio: true,
      url,
    }, {
      enableStashBuffer: false,
      lazyLoad: false,
      deferLoadAfterSourceOpen: false,
      autoCleanupSourceBuffer: true,
      autoCleanupMaxBackwardDuration: 30,
      autoCleanupMinBackwardDuration: 15,
      // 卡顿会让声音越来越落后于聊天；落后超过 10 秒就跳回最新
      liveBufferLatencyChasing: true,
      liveBufferLatencyMaxLatency: 10,
      liveBufferLatencyMinRemain: 3,
    });

    const pipe = {
      media,
      player,
      broken: '',
      destroyed: false,
      lastTime: 0,
      lastMoveAt: Date.now(),
      startedAt: 0,
    };

    const onBroken = reason => {
      if (pipe.destroyed || pipe.broken) return;
      pipe.broken = reason;
      if (pipe === state.pipe) scheduleRecover(reason);
    };

    player.on(lib.Events.ERROR, () => onBroken('音频流中断'));
    // 服务器正常关闭连接时不报 ERROR，只有这个事件
    player.on(lib.Events.LOADING_COMPLETE, () => onBroken('音频流结束'));

    // 控制栏或键盘媒体键按下的暂停：不当作断流，等用户继续
    media.addEventListener('pause', () => {
      if (pipe !== state.pipe || pipe.destroyed || media.ended || !state.enabled) return;
      state.waitingGesture = true;
      clearRecover();
      setStatus('');
      showPlaying(false);
      updateButton();
    });
    media.addEventListener('playing', () => {
      if (pipe !== state.pipe || pipe.destroyed || !state.enabled) return;
      pipe.lastMoveAt = Date.now();
      showPlaying(true);
      if (!state.waitingGesture) return;
      state.waitingGesture = false;
      setStatus('');
      updateButton();
    });

    player.attachMediaElement(media);
    player.load();
    return pipe;
  }

  // 取地址、建立播放器并等到有声音可放；期间不影响正在播放的内容
  async function openPipe(generation) {
    const urls = await getAudioOnlyUrls(state.roomId);
    if (!isCurrent(generation)) return null;

    // 接口通常给两个服务器，连不上就当场换下一个
    let lastError = null;
    for (let i = 0; i < urls.length; i += 1) {
      const pipe = createPipe(urls[state.hostIndex % urls.length]);
      try {
        await waitForAudioBuffer(pipe, generation);
        if (isCurrent(generation)) return pipe;
        destroyPipe(pipe);
        return null;
      } catch (err) {
        destroyPipe(pipe);
        state.hostIndex += 1;
        lastError = err;
      }
    }
    throw lastError;
  }

  // 新流开始出声后才拆掉旧流
  async function switchTo(pipe, generation) {
    const old = state.pipe;
    if (old) {
      pipe.media.volume = old.media.volume;
      pipe.media.muted = old.media.muted;
    }
    state.pipe = pipe;
    try {
      await playPipe(pipe, generation);
    } finally {
      destroyPipe(old);
      if (!isCurrent(generation)) destroyPipe(pipe);
    }
    // 等待出声期间流已经断了
    if (pipe.broken && isCurrent(generation)) throw new Error(pipe.broken);
  }

  function getBufferedSeconds(media) {
    try {
      if (!media?.buffered || media.buffered.length === 0) return 0;

      let total = 0;
      for (let i = 0; i < media.buffered.length; i += 1) {
        total += Math.max(0, media.buffered.end(i) - media.buffered.start(i));
      }
      return total;
    } catch {
      return 0;
    }
  }

  async function waitForAudioBuffer(pipe, generation) {
    const started = Date.now();

    while (Date.now() - started < CONFIG.bufferTimeoutMs) {
      if (!isCurrent(generation)) return;
      if (pipe.broken) throw new Error(pipe.broken);
      if (pipe.media.readyState >= 2 || getBufferedSeconds(pipe.media) >= 0.5) return;
      await sleep(200);
    }

    throw new Error('纯音频缓冲超时');
  }

  async function playPipe(pipe, generation) {
    // play() 与播放库初始化抢跑时会报 AbortError，重试即可
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!isCurrent(generation)) return;

      try {
        await Promise.race([
          pipe.media.play(),
          sleep(CONFIG.bufferTimeoutMs).then(() => { throw new Error('播放启动超时'); }),
        ]);
        if (!isCurrent(generation)) return;

        pipe.startedAt = pipe.lastMoveAt = Date.now();
        state.waitingGesture = false;
        state.offlineSince = 0;
        showPlaying(true);
        setStatus('纯音频播放中', 'success');
        updateButton();
        return;
      } catch (err) {
        if (!isCurrent(generation)) return;

        if (err?.name === 'NotAllowedError') {
          state.waitingGesture = true;
          showPlaying(false);
          setStatus('浏览器阻止了自动播放，点这里播放', 'warning');
          updateButton();
          return;
        }
        if (err?.name !== 'AbortError') throw err;
        await sleep(180 + attempt * 180);
      }
    }

    throw new Error('播放启动失败');
  }

  function startWatchdog() {
    stopWatchdog();

    state.watchdogTimer = setInterval(() => {
      if (!state.enabled) return;

      checkProgress();

      const video = getNativeVideo();
      if (video && !video.paused) onNativePlay();
    }, CONFIG.watchdogMs);
  }

  function stopWatchdog() {
    if (state.watchdogTimer) {
      clearInterval(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  }

  // 连接还在、但不再有声音时，播放库不会报错，只能看播放进度
  function checkProgress() {
    const pipe = state.pipe;
    if (!pipe || pipe.broken || state.waitingGesture || state.recovering || state.recoverTimer) return;

    const now = Date.now();
    if (pipe.media.currentTime !== pipe.lastTime) {
      pipe.lastTime = pipe.media.currentTime;
      pipe.lastMoveAt = now;
      if (state.recoverCount && now - pipe.startedAt > CONFIG.stableMs) state.recoverCount = 0;
    } else if (now - pipe.lastMoveAt > CONFIG.frozenMs) {
      pipe.broken = '声音卡住';
      state.hostIndex += 1;
      scheduleRecover(pipe.broken);
    }
  }

  // 地址约 1 小时过期，提前换新；失败时旧流照常播放，过几分钟再试
  function scheduleRefresh(generation, delay = CONFIG.refreshStreamMs) {
    clearTimeout(state.refreshTimer);

    state.refreshTimer = setTimeout(async () => {
      if (!state.enabled || !isCurrent(generation)) return;
      if (state.waitingGesture || state.recovering || state.recoverTimer) {
        scheduleRefresh(generation, CONFIG.refreshRetryMs);
        return;
      }

      state.recovering = true;
      let next = CONFIG.refreshRetryMs;
      try {
        const pipe = await openPipe(generation);
        if (!pipe) return;
        // 准备新流期间用户按了暂停：不替用户恢复播放
        if (state.waitingGesture) {
          destroyPipe(pipe);
        } else {
          await switchTo(pipe, generation);
          next = CONFIG.refreshStreamMs;
        }
      } catch (err) {
        console.warn('[Bilibili Audio Only] 换新地址失败', err);
      } finally {
        if (isCurrent(generation)) {
          state.recovering = false;
          scheduleRefresh(generation, next);
          if (state.pipe?.broken) scheduleRecover(state.pipe.broken);
        }
      }
    }, delay);
  }

  function clearRecover() {
    clearTimeout(state.recoverTimer);
    state.recoverTimer = null;
  }

  function scheduleRecover(reason) {
    // 暂停中断流不重连，等用户点继续
    if (!state.enabled || state.recovering || state.recoverTimer || state.waitingGesture) return;

    const delays = CONFIG.reconnectDelaysMs;
    const delay = delays[Math.min(state.recoverCount, delays.length - 1)];
    state.recoverCount += 1;

    setStatus(`${reason}，${delay / 1000} 秒后重连（第 ${state.recoverCount} 次）`, 'warning');
    const generation = state.generation;
    state.recoverTimer = setTimeout(() => {
      state.recoverTimer = null;
      recover(generation);
    }, delay);
  }

  async function recover(generation) {
    if (!state.enabled || !isCurrent(generation) || state.recovering) return;

    state.recovering = true;
    let failure = '';
    try {
      const pipe = await openPipe(generation);
      if (!pipe) return;
      // 重连期间用户按了暂停：等用户点继续时再连
      if (state.waitingGesture) {
        destroyPipe(pipe);
        return;
      }
      await switchTo(pipe, generation);
      if (isCurrent(generation)) scheduleRefresh(generation);
    } catch (err) {
      if (!isCurrent(generation)) return;

      if (err.kind === 'unsupported' || err.kind === 'fatal') {
        disableAudioOnly(`${err.message}，已恢复视频`);
        return;
      }
      if (err.kind === 'offline') {
        state.offlineSince ||= Date.now();
        if (Date.now() - state.offlineSince > CONFIG.offlineGraceMs) {
          disableAudioOnly('主播已下播，纯音频已关闭');
          return;
        }
      }
      failure = err.kind === 'offline' ? '主播可能已下播' : (err?.message || String(err));
    } finally {
      if (isCurrent(generation)) state.recovering = false;
    }

    if (failure && isCurrent(generation)) scheduleRecover(failure);
  }

  // 网络恢复时不等倒计时
  window.addEventListener('online', () => {
    if (!state.recoverTimer) return;
    clearRecover();
    state.recoverCount = 0;
    recover(state.generation);
  });

  async function enableAudioOnly() {
    if (state.connecting || state.enabled) return;

    state.connecting = true;
    state.generation += 1;
    const generation = state.generation;
    updateButton();
    setStatus('正在获取纯音频地址…', 'warning');

    state.coverUrl = getCoverFromPage();
    loadCoverInBackground(state.roomId, generation);

    try {
      const livePlayer = await waitForLivePlayer();
      if (!isCurrent(generation)) return;

      state.livePlayer = livePlayer;
      captureNativeVolume();

      // 音频缓冲好之后才停原视频，失败时视频不受影响
      setStatus('正在缓冲纯音频…', 'warning');
      const pipe = await openPipe(generation);
      if (!pipe) return;

      stopNativePlayer();
      state.enabled = true;
      state.connecting = false;
      applyCover();

      await switchTo(pipe, generation);
      if (!isCurrent(generation)) return;

      startWatchdog();
      scheduleRefresh(generation);
      updateButton();
    } catch (err) {
      // 等待期间用户已经关闭或换了房间
      if (!isCurrent(generation)) return;

      disableAudioOnly(`开启失败：${err?.message || err}`);
      console.error('[Bilibili Audio Only]', err);
    }
  }

  async function resumeAfterGesture() {
    const pipe = state.pipe;
    const generation = state.generation;

    if (!pipe || pipe.broken) {
      state.waitingGesture = false;
      updateButton();
      await recover(generation);
      return;
    }

    try {
      await playPipe(pipe, generation);
    } catch (err) {
      state.waitingGesture = false;
      pipe.broken ||= '播放失败';
      scheduleRecover(pipe.broken);
    }
  }

  // 控制栏的暂停键：停的是纯音频
  function togglePause() {
    if (state.waitingGesture) {
      resumeAfterGesture();
    } else if (state.pipe) {
      state.pipe.media.pause();
    } else {
      // 正在重连、还没有声音：先停下，等用户继续
      state.waitingGesture = true;
      clearRecover();
      setStatus('');
      showPlaying(false);
      updateButton();
    }
  }

  // 控制栏的刷新键：重新连接纯音频，暂停中也会开始播放
  function reloadAudio() {
    if (state.recovering) return;
    clearRecover();
    state.recoverCount = 0;
    state.waitingGesture = false;
    setStatus('');
    recover(state.generation);
  }

  function disableAudioOnly(message = '') {
    state.generation += 1;
    state.enabled = false;
    state.connecting = false;
    state.waitingGesture = false;
    state.recovering = false;
    state.recoverCount = 0;
    state.offlineSince = 0;

    clearRecover();
    stopWatchdog();
    clearTimeout(state.refreshTimer);

    destroyPipe(state.pipe);
    state.pipe = null;

    const player = state.livePlayer || getLivePlayer();

    if (state.nativeStopped && player && typeof player.reload === 'function') {
      try {
        player.reload();
        setStatus(message || '已恢复视频', message ? 'error' : 'success');
      } catch {
        setStatus('恢复视频失败，请刷新页面', 'error');
      }
    } else {
      setStatus(message || '已关闭纯音频', message ? 'error' : '');
    }

    state.nativeStopped = false;
    state.shownPlaying = false;
    state.livePlayer = null;
    applyCover();
    updateButton();
  }

  // ---------- 界面：画质菜单里的「纯音频」 ----------
  const LABEL = '纯音频';
  const QUALITY_TEXT = /自动|原画|蓝光|超清|高清|流畅|杜比|4K|2K|\d{3,4}P/;

  const getContainer = () => document.querySelector('#live-player');
  const isOn = () => state.enabled || state.connecting;

  const status = document.createElement('div');
  status.id = 'blao-status';
  status.hidden = true;

  function injectStyle() {
    if (document.getElementById('blao-style')) return;

    const style = document.createElement('style');
    style.id = 'blao-style';
    style.textContent = `
      #live-player.blao-active {
        position: relative !important;
        background: #000 var(--blao-cover, none) center / contain no-repeat !important;
      }

      #live-player.blao-active video {
        visibility: hidden !important;
      }

      /* 选中「纯音频」时，原来那一档不再显示为选中 */
      #live-player.blao-active .quality-wrap .selected:not(.blao-item):not(:hover) {
        color: rgba(255, 255, 255, .9) !important;
      }

      /* 按钮文字：原文字留在原处占位、只是变透明，新文字按同样的行高叠在上面，
         所以按钮的大小和位置都不变，也不会和页面自己的更新冲突 */
      #live-player.blao-active [data-blao-label] {
        position: relative;
        color: transparent !important;
      }
      #live-player.blao-active [data-blao-label]::after {
        content: "${LABEL}";
        position: absolute;
        inset: 0;
        color: rgba(255, 255, 255, .9);
      }

      #blao-status {
        position: absolute;
        z-index: 1000;
        border-radius: 6px;
        background: rgba(20, 20, 20, .85);
        color: #fff;
        font: 14px/20px system-ui, "Microsoft YaHei", sans-serif;
        left: 50%;
        bottom: 64px;
        max-width: 80%;
        padding: 6px 12px;
        transform: translateX(-50%);
      }
      #blao-status[hidden] {
        display: none;
      }
      #blao-status[data-action] {
        cursor: pointer;
      }
    `;

    (document.head || document.documentElement).appendChild(style);
  }

  // 提示显示在播放器内。正常播放时不显示；需要用户知道的持续显示，结果类几秒后消失
  function setStatus(text, kind = '') {
    clearTimeout(state.statusTimer);
    status.textContent = text;
    status.hidden = !text || kind === 'success' || kind === '';
    if (kind === 'error') {
      state.statusTimer = setTimeout(() => { status.hidden = true; }, 6000);
    }
  }

  function findQualityItems(wrap) {
    return [...wrap.querySelectorAll('.list-it:not(.blao-item)')]
      .filter(el => QUALITY_TEXT.test(el.textContent));
  }

  function syncMenu() {
    const container = getContainer();
    if (!container) return;

    const wrap = container.querySelector('.quality-wrap');
    if (!wrap) return;

    const items = findQualityItems(wrap);
    const last = items.at(-1);
    if (last && !last.parentElement.querySelector('.blao-item')) {
      // 只复制所有画质项共有的样式类，「选中」那一项多出来的不要
      const item = last.cloneNode(false);
      item.className = [...last.classList]
        .filter(name => items.length === 1 || items.every(el => el.classList.contains(name)))
        .concat('blao-item')
        .join(' ');
      item.textContent = LABEL;
      last.after(item);
    }

    // 用 B 站自己的「选中」样式
    wrap.querySelector('.blao-item')?.classList.toggle('selected', isOn());

    if (!wrap.querySelector('[data-blao-label]')) {
      const label = [...wrap.querySelectorAll('*'), wrap].find(el =>
        !el.children.length && !el.closest('.list-it') && QUALITY_TEXT.test(el.textContent)
      );
      label?.setAttribute('data-blao-label', '');
    }
  }

  // 菜单每次打开都会重新生成，统一在上层接收点击
  document.addEventListener('click', event => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest('.blao-item')) {
      event.preventDefault();
      event.stopPropagation();
      if (state.waitingGesture) resumeAfterGesture();
      else if (!isOn()) enableAudioOnly();
      return;
    }

    // 控制栏左侧依次是播放/暂停、刷新：纯音频开着时改为控制纯音频
    // 图标会随状态重画，点到的元素可能已不在页面里，所以不限定在 #live-player 内
    const icon = target.closest('.left-area > .icon');
    if (icon && state.enabled) {
      const index = [...icon.parentElement.children]
        .filter(el => el.matches('.icon'))
        .indexOf(icon);
      if (index === 0 || index === 1) {
        event.preventDefault();
        event.stopPropagation();
        if (index === 0) togglePause();
        else reloadAudio();
        return;
      }
    }

    // 选了某个画质：回到视频，画面出来后再切过去（重新加载会把画质重置为自动）
    const native = target.closest('#live-player .quality-wrap .list-it');
    if (!native || !isOn() || !QUALITY_TEXT.test(native.textContent)) return;

    const player = state.livePlayer || getLivePlayer();
    const quality = player?.getPlayerInfo?.().qualityCandidates
      ?.find(item => item.desc.trim() === native.textContent.trim());
    if (!quality) {
      disableAudioOnly();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    disableAudioOnly();
    if (String(quality.qn) !== '-1') switchQualityWhenPlaying(player, quality.qn);
  }, true);

  async function switchQualityWhenPlaying(player, qn) {
    const generation = state.generation;
    for (let i = 0; i < 50; i += 1) {
      await sleep(200);
      if (!isCurrent(generation)) return;
      const video = getNativeVideo();
      if (video && !video.paused && video.readyState >= 3) {
        player.switchQuality(qn);
        return;
      }
    }
  }

  // 原视频又播放了：是页面自己恢复的，再停掉。回到视频只走画质菜单
  function onNativePlay() {
    if (!state.enabled) return;
    try { (state.livePlayer || getLivePlayer())?.pause(); } catch {}
  }

  // 只看真的播放、暂停；showPlaying() 补发的事件不算
  document.addEventListener('play', event => {
    if (event.isTrusted && event.target === getNativeVideo()) setTimeout(onNativePlay);
  }, true);

  // 原视频真的暂停后图标会变成「播放」，按纯音频的状态改回来
  document.addEventListener('pause', event => {
    if (!event.isTrusted || event.target !== getNativeVideo() || !state.enabled) return;
    state.shownPlaying = false;
    setTimeout(() => {
      if (state.pipe && !state.pipe.media.paused) showPlaying(true);
    });
  }, true);

  // 音量跟随播放器自己的音量条
  document.addEventListener('volumechange', event => {
    const video = event.target;
    if (!isOn() || video !== getNativeVideo()) return;
    state.volume = video.volume;
    state.muted = video.muted;
    if (state.pipe) {
      state.pipe.media.volume = video.volume;
      state.pipe.media.muted = video.muted;
    }
  }, true);

  status.addEventListener('click', () => {
    if (state.waitingGesture) resumeAfterGesture();
  });

  function updateButton() {
    status.toggleAttribute('data-action', state.waitingGesture);
    applyCover();
    syncMenu();
  }

  let observed = null;
  let syncQueued = false;
  const observer = new MutationObserver(() => {
    if (syncQueued) return;
    syncQueued = true;
    requestAnimationFrame(() => {
      syncQueued = false;
      syncMenu();
    });
  });

  function mountUi() {
    injectStyle();

    const container = getContainer();
    if (!container) return;

    if (observed !== container) {
      observer.disconnect();
      observer.observe(container, { childList: true, subtree: true });
      observed = container;
    }
    if (status.parentElement !== container) container.append(status);

    updateButton();
  }

  mountUi();

  // B 站可能整个替换播放器节点
  setInterval(mountUi, 3000);

  // Detect navigation to another live room.
  let lastRoomId = state.roomId;
  setInterval(() => {
    const nextRoomId = getRoomId();
    if (!nextRoomId || nextRoomId === lastRoomId) return;

    lastRoomId = nextRoomId;

    if (state.enabled || state.connecting) {
      disableAudioOnly();
    }

    state.roomId = nextRoomId;
    state.coverUrl = '';
    setStatus('');
    applyCover();
  }, 1000);

  window.addEventListener('pagehide', () => {
    if (state.enabled || state.connecting) disableAudioOnly();
  });
})();