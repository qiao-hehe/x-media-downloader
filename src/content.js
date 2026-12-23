/**
 * X (Twitter) 媒体原图 & GIF 快捷下载助手 - Content Script
 * 负责：接收 GraphQL 媒体缓存、向推文操作栏注入一键下载按钮、DOM 兜底抓取、以及离线真 .gif 转码
 */
(function initXMediaContentScript() {
  'use strict';

  const MESSAGE_SOURCE = 'x-media-downloader';
  const MAX_CACHE_SIZE = 1500;
  const MAX_GIF_FRAMES = 220;

  /** @type {Map<string, object>} tweetId -> 推文媒体元数据 */
  const tweetMediaCache = new Map();

  let cachedSettings = {
    rootFolder: 'X-Media',
    groupByAuthor: true,
    imageFormat: 'keep',
    gifMode: 'gif',
    gifFps: 15,
    gifMaxWidth: 480,
    deduplicate: true,
    showGifBadge: true
  };

  /**
   * 从后台同步最新设置
   */
  async function refreshSettings() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (resp && resp.ok && resp.settings) {
        cachedSettings = resp.settings;
      }
    } catch {
      // 扩展热重载后可能暂时失联，沿用内存默认值
    }
  }

  /**
   * 监听存储变更，实时更新设置
   */
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.settings && changes.settings.newValue) {
        cachedSettings = Object.assign({}, cachedSettings, changes.settings.newValue);
      }
    });
  }

  /**
   * 写入推文媒体缓存并控制内存上限
   * @param {object} tweetInfo - 解析后的推文媒体元数据
   */
  function cacheTweetMedia(tweetInfo) {
    if (!tweetInfo || !tweetInfo.tweetId) return;
    const existing = tweetMediaCache.get(tweetInfo.tweetId);
    if (
      !existing ||
      tweetInfo.media.length >= existing.media.length ||
      (existing.authorHandle === 'unknown' && tweetInfo.authorHandle !== 'unknown')
    ) {
      tweetMediaCache.set(tweetInfo.tweetId, tweetInfo);
    }

    if (tweetMediaCache.size > MAX_CACHE_SIZE) {
      const oldestKey = tweetMediaCache.keys().next().value;
      if (oldestKey) tweetMediaCache.delete(oldestKey);
    }
  }

  /**
   * 接收来自 MAIN world（inject.js）的 GraphQL 响应数据
   */
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.source !== MESSAGE_SOURCE || event.data.type !== 'GRAPHQL_PAYLOAD') return;

    try {
      const tweets = window.XMediaUtils.extractTweetsFromGraphQL(event.data.payload);
      if (tweets.length > 0) {
        for (const item of tweets) {
          cacheTweetMedia(item);
        }
        scheduleScan();
      }
    } catch (err) {
      console.warn('[X-Media-Downloader] GraphQL 解析异常:', err);
    }
  });

  // ---------------- Toast 提示组件 ----------------

  let toastContainer = null;

  function ensureToastContainer() {
    if (toastContainer && document.body.contains(toastContainer)) {
      return toastContainer;
    }
    toastContainer = document.createElement('div');
    toastContainer.className = 'xmd-toast-container';
    document.body.appendChild(toastContainer);
    return toastContainer;
  }

  /**
   * 创建可动态更新文字与进度的 Toast 提示条
   * @param {string} text - 初始文案
   * @param {'info'|'success'|'error'} [variant='info'] - 样式类型
   */
  function createToast(text, variant = 'info') {
    const container = ensureToastContainer();
    const el = document.createElement('div');
    el.className = `xmd-toast xmd-toast--${variant}`;
    el.textContent = text;
    container.appendChild(el);

    let dismissTimer = null;

    return {
      update(nextText, nextVariant) {
        el.textContent = nextText;
        if (nextVariant) {
          el.className = `xmd-toast xmd-toast--${nextVariant}`;
        }
      },
      dismiss(delayMs = 2400) {
        if (dismissTimer) clearTimeout(dismissTimer);
        dismissTimer = setTimeout(() => {
          el.classList.add('xmd-toast--hide');
          setTimeout(() => el.remove(), 220);
        }, delayMs);
      }
    };
  }

  // ---------------- DOM 解析与推文信息提取 ----------------

  /**
   * 从推文 DOM 节点提取 tweetId 与 authorHandle
   * @param {HTMLElement} article - article[data-testid="tweet"]
   * @returns {{ tweetId: string, authorHandle: string }}
   */
  function extractTweetMetaFromDom(article) {
    const statusLinks = article.querySelectorAll('a[href*="/status/"]');
    for (const link of statusLinks) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/^\/([^/]+)\/status\/(\d+)/);
      if (match) {
        return {
          authorHandle: match[1],
          tweetId: match[2]
        };
      }
    }

    // 详情页兜底：从当前地址栏解析
    const urlMatch = window.location.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (urlMatch) {
      return {
        authorHandle: urlMatch[1],
        tweetId: urlMatch[2]
      };
    }

    return { authorHandle: 'unknown', tweetId: '' };
  }

  /**
   * 判断推文 DOM 是否带有 GIF 徽章或 tweet_video 标签
   * @param {HTMLElement} article
   * @returns {boolean}
   */
  function hasGifIndicatorInDom(article) {
    const videoEl = article.querySelector('video');
    if (videoEl) {
      const src = videoEl.getAttribute('src') || '';
      const poster = videoEl.getAttribute('poster') || '';
      if (src.includes('tweet_video') || poster.includes('tweet_video_thumb')) {
        return true;
      }
    }
    const spans = article.querySelectorAll('span');
    for (const span of spans) {
      if (span.textContent && span.textContent.trim() === 'GIF') {
        return true;
      }
    }
    return false;
  }

  /**
   * 当 GraphQL 缓存未命中时，通过 DOM 兜底采集当前推文的媒体条目
   * @param {HTMLElement} article
   * @param {string} tweetId
   * @param {string} authorHandle
   * @returns {object}
   */
  function extractMediaFromDomFallback(article, tweetId, authorHandle) {
    const media = [];
    const seen = new Set();

    // 1. 抓取图片（忽略头像与表情）
    const imgs = article.querySelectorAll('div[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media/"]');
    imgs.forEach((img, idx) => {
      const rawSrc = img.getAttribute('src') || '';
      if (!rawSrc.includes('pbs.twimg.com/media/')) return;
      const upgraded = window.XMediaUtils.upgradeImageUrl(rawSrc, cachedSettings.imageFormat);
      if (!upgraded.url || seen.has(upgraded.url)) return;
      seen.add(upgraded.url);
      media.push({
        id: `${tweetId || 'dom'}_img_${idx + 1}`,
        type: 'photo',
        url: upgraded.url,
        ext: upgraded.ext
      });
    });

    // 2. 抓取直接暴露 MP4 的 GIF / 视频（如 tweet_video）
    const videos = article.querySelectorAll('video');
    videos.forEach((video, idx) => {
      const src = video.getAttribute('src') || (video.querySelector('source') && video.querySelector('source').getAttribute('src')) || '';
      if (src && src.startsWith('https://video.twimg.com/')) {
        const isGif = src.includes('tweet_video') || hasGifIndicatorInDom(article);
        if (!seen.has(src)) {
          seen.add(src);
          media.push({
            id: `${tweetId || 'dom'}_vid_${idx + 1}`,
            type: isGif ? 'animated_gif' : 'video',
            url: src,
            ext: 'mp4'
          });
        }
      }
    });

    return {
      tweetId: tweetId || String(Date.now()),
      authorHandle: window.XMediaUtils.sanitizePathSegment(authorHandle || 'unknown'),
      media
    };
  }

  // ---------------- 离线 MP4 -> 真 .gif 转码流水线 ----------------

  /**
   * 将 Base64 字符串还原为 Blob
   * @param {string} base64 - Base64 内容
   * @param {string} mimeType - MIME 类型
   * @returns {Blob}
   */
  function base64ToBlob(base64, mimeType) {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }

  /**
   * 将 Uint8Array 转为 Data URL
   * @param {Uint8Array} bytes - 字节数组
   * @param {string} mimeType - MIME 类型
   * @returns {string}
   */
  function uint8ArrayToDataUrl(bytes, mimeType) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, i + chunkSize);
      chunks.push(String.fromCharCode.apply(null, sub));
    }
    return `data:${mimeType};base64,${btoa(chunks.join(''))}`;
  }

  /**
   * 精确 Seek 视频到目标时间点并等待解码完成
   * @param {HTMLVideoElement} video
   * @param {number} targetTime
   * @returns {Promise<void>}
   */
  function seekVideo(video, targetTime) {
    return new Promise((resolve, reject) => {
      const clamped = Math.min(Math.max(0, targetTime), Math.max(0, (video.duration || 0) - 0.001));
      if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState >= 2) {
        resolve();
        return;
      }

      const onSeeked = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('视频抽帧 Seek 失败'));
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, 3000);

      function cleanup() {
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
      }

      video.addEventListener('seeked', onSeeked, { once: true });
      video.addEventListener('error', onError, { once: true });
      video.currentTime = clamped;
    });
  }

  /**
   * 通过后台拉取 X 的 tweet_video MP4，在本地离线抽帧并编码为真正的 GIF89a 动图
   * @param {string} mp4Url - video.twimg.com MP4 直链
   * @param {object} settings - 当前用户设置
   * @param {(progressPercent: number) => void} onProgress - 进度回调
   * @returns {Promise<string>} data:image/gif;base64,... 字符串
   */
  async function convertMp4UrlToGifDataUrl(mp4Url, settings, onProgress) {
    const fetchResp = await chrome.runtime.sendMessage({
      type: 'FETCH_MEDIA_BASE64',
      url: mp4Url
    });
    if (!fetchResp || !fetchResp.ok || !fetchResp.base64) {
      throw new Error((fetchResp && fetchResp.error) || '无法拉取 GIF 源视频');
    }

    const blob = base64ToBlob(fetchResp.base64, fetchResp.contentType || 'video/mp4');
    const objectUrl = URL.createObjectURL(blob);

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = objectUrl;

    try {
      await new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('视频解码初始化失败')), { once: true });
      });

      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 2;
      const srcWidth = video.videoWidth || 320;
      const srcHeight = video.videoHeight || 240;

      const maxWidth = Math.max(160, Math.min(720, Number(settings.gifMaxWidth) || 480));
      const scale = srcWidth > maxWidth ? maxWidth / srcWidth : 1;
      const width = Math.max(16, Math.round(srcWidth * scale));
      const height = Math.max(16, Math.round(srcHeight * scale));

      const targetFps = Math.max(6, Math.min(24, Number(settings.gifFps) || 15));
      const rawFrames = Math.max(1, Math.round(duration * targetFps));
      const frameCount = Math.min(MAX_GIF_FRAMES, rawFrames);
      const stepSec = duration / frameCount;
      const delayMs = Math.round(stepSec * 1000);

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const encoder = new window.XMediaGifEncoder.GifEncoder(width, height, { repeat: 0 });
      encoder.start();

      for (let i = 0; i < frameCount; i++) {
        await seekVideo(video, i * stepSec);
        ctx.drawImage(video, 0, 0, width, height);
        const frameData = ctx.getImageData(0, 0, width, height).data;
        encoder.addFrame(frameData, delayMs);

        if (typeof onProgress === 'function') {
          onProgress(Math.round(((i + 1) / frameCount) * 100));
        }
        // 每处理 4 帧让出一次主线程，避免滚动页面卡顿
        if (i % 4 === 3) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      const gifBytes = encoder.finish();
      return uint8ArrayToDataUrl(gifBytes, 'image/gif');
    } finally {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    }
  }

  // ---------------- 下载执行入口 ----------------

  /**
   * 点击推文下载按钮后的完整执行流程
   * @param {HTMLElement} article - 推文 DOM
   * @param {HTMLButtonElement} btn - 触发按钮
   */
  async function handleTweetDownloadClick(article, btn) {
    if (btn.dataset.loading === '1') return;
    btn.dataset.loading = '1';
    btn.classList.add('xmd-btn--loading');

    const toast = createToast('正在解析推文媒体…', 'info');

    try {
      await refreshSettings();
      const { tweetId, authorHandle } = extractTweetMetaFromDom(article);

      let tweetInfo = tweetId ? tweetMediaCache.get(tweetId) : null;
      if (!tweetInfo || !tweetInfo.media || tweetInfo.media.length === 0) {
        tweetInfo = extractMediaFromDomFallback(article, tweetId, authorHandle);
      }

      if (!tweetInfo.media || tweetInfo.media.length === 0) {
        toast.update('未捕获到媒体直链：若是视频请点击进入推文详情页后再试', 'error');
        toast.dismiss(3200);
        return;
      }

      const downloadItems = [];
      const effectiveHandle =
        tweetInfo.authorHandle && tweetInfo.authorHandle !== 'unknown'
          ? tweetInfo.authorHandle
          : authorHandle || 'unknown';

      for (let i = 0; i < tweetInfo.media.length; i++) {
        const item = tweetInfo.media[i];
        const index = i + 1;

        if (item.type === 'photo') {
          const upgraded = window.XMediaUtils.upgradeImageUrl(item.url, cachedSettings.imageFormat);
          const filename = window.XMediaUtils.buildDownloadFilename(
            {
              authorHandle: effectiveHandle,
              tweetId: tweetInfo.tweetId,
              index,
              ext: upgraded.ext,
              mediaType: 'photo'
            },
            cachedSettings
          );
          downloadItems.push({
            url: upgraded.url,
            filename,
            authorHandle: effectiveHandle,
            tweetId: tweetInfo.tweetId,
            mediaType: 'photo',
            ext: upgraded.ext,
            dedupKey: `${tweetInfo.tweetId}:photo:${index}:${upgraded.ext}`
          });
        } else if (item.type === 'animated_gif') {
          const gifMode = cachedSettings.gifMode || 'gif';

          // 若用户选择真 .gif 或双份下载，执行本地离线转码
          if (gifMode === 'gif' || gifMode === 'both') {
            toast.update('正在离线转码真 .gif 动图 0%…', 'info');
            try {
              const gifDataUrl = await convertMp4UrlToGifDataUrl(item.url, cachedSettings, (pct) => {
                toast.update(`正在离线转码真 .gif 动图 ${pct}%…`, 'info');
              });
              const gifFilename = window.XMediaUtils.buildDownloadFilename(
                {
                  authorHandle: effectiveHandle,
                  tweetId: tweetInfo.tweetId,
                  index,
                  ext: 'gif',
                  mediaType: 'animated_gif'
                },
                cachedSettings
              );
              downloadItems.push({
                url: gifDataUrl,
                filename: gifFilename,
                authorHandle: effectiveHandle,
                tweetId: tweetInfo.tweetId,
                mediaType: 'animated_gif',
                ext: 'gif',
                convertedGif: true,
                dedupKey: `${tweetInfo.tweetId}:gif:${index}:gif`
              });
            } catch (gifErr) {
              console.warn('[X-Media-Downloader] GIF 转码失败，自动回退为原始 MP4:', gifErr);
              toast.update('GIF 转码失败，自动回退保存原版 MP4…', 'info');
              const fallbackFilename = window.XMediaUtils.buildDownloadFilename(
                {
                  authorHandle: effectiveHandle,
                  tweetId: tweetInfo.tweetId,
                  index,
                  ext: 'mp4',
                  mediaType: 'animated_gif'
                },
                cachedSettings
              );
              downloadItems.push({
                url: item.url,
                filename: fallbackFilename,
                authorHandle: effectiveHandle,
                tweetId: tweetInfo.tweetId,
                mediaType: 'animated_gif',
                ext: 'mp4',
                dedupKey: `${tweetInfo.tweetId}:gif:${index}:mp4`
              });
            }
          }

          if (gifMode === 'mp4' || gifMode === 'both') {
            const mp4Filename = window.XMediaUtils.buildDownloadFilename(
              {
                authorHandle: effectiveHandle,
                tweetId: tweetInfo.tweetId,
                index,
                ext: 'mp4',
                mediaType: 'animated_gif'
              },
              cachedSettings
            );
            downloadItems.push({
              url: item.url,
              filename: mp4Filename,
              authorHandle: effectiveHandle,
              tweetId: tweetInfo.tweetId,
              mediaType: 'animated_gif',
              ext: 'mp4',
              dedupKey: `${tweetInfo.tweetId}:gif:${index}:mp4`
            });
          }
        } else {
          // 高清视频
          const videoFilename = window.XMediaUtils.buildDownloadFilename(
            {
              authorHandle: effectiveHandle,
              tweetId: tweetInfo.tweetId,
              index,
              ext: 'mp4',
              mediaType: 'video'
            },
            cachedSettings
          );
          downloadItems.push({
            url: item.url,
            filename: videoFilename,
            authorHandle: effectiveHandle,
            tweetId: tweetInfo.tweetId,
            mediaType: 'video',
            ext: 'mp4',
            dedupKey: `${tweetInfo.tweetId}:video:${index}:mp4`
          });
        }
      }

      if (downloadItems.length === 0) {
        toast.update('没有可下载的媒体文件', 'error');
        toast.dismiss();
        return;
      }

      const resp = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_ITEMS',
        items: downloadItems
      });

      if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || '后台下载调度失败');
      }

      if (resp.downloaded > 0) {
        btn.classList.add('xmd-btn--done');
        const extra = resp.skipped > 0 ? `（跳过 ${resp.skipped} 个已下载）` : '';
        toast.update(`已开始保存 ${resp.downloaded} 个文件${extra}`, 'success');
      } else if (resp.skipped > 0) {
        btn.classList.add('xmd-btn--done');
        toast.update(`这 ${resp.skipped} 个媒体你已经下过啦（已自动去重）`, 'info');
      } else {
        toast.update('下载未成功，请检查浏览器下载权限', 'error');
      }
      toast.dismiss(2800);
    } catch (err) {
      console.error('[X-Media-Downloader] 下载过程异常:', err);
      toast.update(`下载失败：${err.message || '未知错误'}`, 'error');
      toast.dismiss(3400);
    } finally {
      btn.dataset.loading = '0';
      btn.classList.remove('xmd-btn--loading');
    }
  }

  // ---------------- 推文按钮注入与 DOM 观察 ----------------

  const DOWNLOAD_SVG = `
    <svg viewBox="0 0 24 24" aria-hidden="true" class="xmd-icon">
      <path d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1zm-7 15a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1z" fill="currentColor"></path>
    </svg>
  `;

  /**
   * 检查单条推文是否包含可下载媒体，并按需注入按钮
   * @param {HTMLElement} article
   */
  function processTweetArticle(article) {
    if (!article || article.dataset.xmdProcessed === '1') {
      // 如果已注入按钮但之前未识别出 GIF，缓存补齐后更新 GIF 徽章
      const existingBtn = article && article.querySelector('.xmd-download-btn');
      if (existingBtn && cachedSettings.showGifBadge && !existingBtn.classList.contains('xmd-btn--gif')) {
        const { tweetId } = extractTweetMetaFromDom(article);
        const cached = tweetId ? tweetMediaCache.get(tweetId) : null;
        const isGif =
          (cached && cached.media.some((m) => m.type === 'animated_gif')) ||
          hasGifIndicatorInDom(article);
        if (isGif) {
          existingBtn.classList.add('xmd-btn--gif');
          const badge = existingBtn.querySelector('.xmd-gif-tag');
          if (badge) badge.textContent = 'GIF';
          existingBtn.title = '一键下载 GIF（支持离线转真 .gif / MP4）';
        }
      }
      return;
    }

    const { tweetId } = extractTweetMetaFromDom(article);
    const cached = tweetId ? tweetMediaCache.get(tweetId) : null;

    const hasMediaInDom = Boolean(
      article.querySelector('div[data-testid="tweetPhoto"], div[data-testid="videoPlayer"], video, img[src*="pbs.twimg.com/media/"]')
    );

    if (!cached && !hasMediaInDom) {
      return;
    }

    const actionBar = article.querySelector('div[role="group"]');
    if (!actionBar) return;

    article.dataset.xmdProcessed = '1';

    const isGif =
      (cached && cached.media.some((m) => m.type === 'animated_gif')) ||
      hasGifIndicatorInDom(article);

    const wrapper = document.createElement('div');
    wrapper.className = 'xmd-btn-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isGif && cachedSettings.showGifBadge ? 'xmd-download-btn xmd-btn--gif' : 'xmd-download-btn';
    btn.title = isGif
      ? '一键下载 GIF（支持离线转真 .gif / MP4）'
      : '一键下载原图 / 高清视频';
    btn.innerHTML = `${DOWNLOAD_SVG}<span class="xmd-gif-tag">${isGif && cachedSettings.showGifBadge ? 'GIF' : ''}</span>`;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleTweetDownloadClick(article, btn);
    });

    wrapper.appendChild(btn);
    actionBar.appendChild(wrapper);
  }

  let scanTimer = null;

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      const articles = document.querySelectorAll('article[data-testid="tweet"]');
      for (const article of articles) {
        processTweetArticle(article);
      }
    }, 180);
  }

  // 启动监听
  refreshSettings().then(() => {
    scheduleScan();
  });

  const observer = new MutationObserver(() => {
    scheduleScan();
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
      scheduleScan();
    });
  }
})();
