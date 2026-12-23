/**
 * X (Twitter) 媒体原图 & GIF 快捷下载助手 - Service Worker
 * 负责：文件下载调度、跨域 MP4 拉取（供离线 GIF 转码）、设置与历史记录管理、右键菜单
 */
'use strict';

importScripts('utils/media.js');

const DEFAULT_SETTINGS = {
  rootFolder: 'X-Media',
  groupByAuthor: true,
  imageFormat: 'keep',
  gifMode: 'gif',
  gifFps: 15,
  gifMaxWidth: 480,
  deduplicate: true,
  showGifBadge: true
};

const MAX_HISTORY_ITEMS = 60;
const MAX_DEDUP_KEYS = 2000;

/**
 * 读取并合并默认设置
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
async function getSettings() {
  const data = await chrome.storage.local.get('settings');
  return Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
}

/**
 * 读取统计信息、历史记录与去重集合
 * @returns {Promise<{ stats: object, history: Array, downloadedKeys: Array<string> }>}
 */
async function getState() {
  const data = await chrome.storage.local.get(['stats', 'history', 'downloadedKeys']);
  return {
    stats: Object.assign({ totalDownloaded: 0, gifConverted: 0 }, data.stats || {}),
    history: Array.isArray(data.history) ? data.history : [],
    downloadedKeys: Array.isArray(data.downloadedKeys) ? data.downloadedKeys : []
  };
}

/**
 * 将 ArrayBuffer 安全转换为 Base64 字符串（分块处理，避免堆栈溢出）
 * @param {ArrayBuffer} buffer - 二进制数据
 * @returns {string} Base64 字符串
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode.apply(null, sub));
  }
  return btoa(chunks.join(''));
}

/**
 * 触发单个文件下载
 * @param {string} url - 文件链接或 Data URL
 * @param {string} filename - 相对保存路径
 * @returns {Promise<number>} Chrome downloadId
 */
function triggerDownload(url, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(downloadId);
        }
      }
    );
  });
}

/**
 * 批量下载媒体条目并记录历史与去重
 * @param {Array<object>} items - 待下载条目列表
 * @returns {Promise<{ downloaded: number, skipped: number, failed: number }>}
 */
async function handleDownloadItems(items) {
  const settings = await getSettings();
  const state = await getState();
  const dedupSet = new Set(state.downloadedKeys);

  let downloaded = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of items) {
    const dedupKey = item.dedupKey || `${item.tweetId || ''}:${item.filename}`;
    if (settings.deduplicate && !item.force && dedupSet.has(dedupKey)) {
      skipped++;
      continue;
    }

    try {
      await triggerDownload(item.url, item.filename);
      downloaded++;
      state.stats.totalDownloaded += 1;
      if (item.convertedGif) {
        state.stats.gifConverted += 1;
      }

      dedupSet.add(dedupKey);
      state.history.unshift({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        authorHandle: item.authorHandle || 'unknown',
        tweetId: item.tweetId || '',
        mediaType: item.mediaType || 'photo',
        ext: item.ext || '',
        filename: item.filename,
        convertedGif: Boolean(item.convertedGif),
        timestamp: Date.now()
      });
    } catch (err) {
      console.error('[X-Media-Downloader] 下载失败:', item.filename, err);
      failed++;
    }
  }

  const trimmedHistory = state.history.slice(0, MAX_HISTORY_ITEMS);
  const trimmedKeys = Array.from(dedupSet).slice(-MAX_DEDUP_KEYS);

  await chrome.storage.local.set({
    stats: state.stats,
    history: trimmedHistory,
    downloadedKeys: trimmedKeys
  });

  return { downloaded, skipped, failed };
}

/**
 * 安装或更新时注册右键菜单与初始化默认设置
 */
chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get('settings');
  if (!existing.settings) {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  }

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'xmd-save-orig-image',
      title: '保存 X 无损原图 (orig)',
      contexts: ['image'],
      documentUrlPatterns: [
        'https://x.com/*',
        'https://twitter.com/*',
        'https://mobile.x.com/*',
        'https://mobile.twitter.com/*',
        'https://pbs.twimg.com/*'
      ]
    });
  });
});

/**
 * 响应右键菜单：一键保存无损原图
 */
chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== 'xmd-save-orig-image' || !info.srcUrl) {
    return;
  }

  const settings = await getSettings();
  const upgraded = self.XMediaUtils.upgradeImageUrl(info.srcUrl, settings.imageFormat);
  if (!upgraded.url) return;

  const mediaIdMatch = upgraded.url.match(/\/media\/([^/?]+)/);
  const mediaId = mediaIdMatch ? mediaIdMatch[1] : String(Date.now());
  const filename = self.XMediaUtils.buildDownloadFilename(
    {
      authorHandle: 'context_menu',
      tweetId: mediaId,
      index: 1,
      ext: upgraded.ext,
      mediaType: 'photo'
    },
    settings
  );

  await handleDownloadItems([
    {
      url: upgraded.url,
      filename,
      authorHandle: 'context_menu',
      tweetId: mediaId,
      mediaType: 'photo',
      ext: upgraded.ext,
      force: true
    }
  ]);
});

/**
 * 统一消息总线
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'GET_SETTINGS': {
          const settings = await getSettings();
          sendResponse({ ok: true, settings });
          break;
        }
        case 'SAVE_SETTINGS': {
          const current = await getSettings();
          const merged = Object.assign({}, current, message.settings || {});
          await chrome.storage.local.set({ settings: merged });
          sendResponse({ ok: true, settings: merged });
          break;
        }
        case 'GET_STATS': {
          const state = await getState();
          sendResponse({ ok: true, stats: state.stats, history: state.history });
          break;
        }
        case 'CLEAR_HISTORY': {
          await chrome.storage.local.set({
            history: [],
            downloadedKeys: [],
            stats: { totalDownloaded: 0, gifConverted: 0 }
          });
          sendResponse({ ok: true });
          break;
        }
        case 'DOWNLOAD_ITEMS': {
          const result = await handleDownloadItems(message.items || []);
          sendResponse({ ok: true, ...result });
          break;
        }
        case 'FETCH_MEDIA_BASE64': {
          const targetUrl = message.url;
          if (!targetUrl || typeof targetUrl !== 'string') {
            throw new Error('无效的媒体地址');
          }
          const resp = await fetch(targetUrl, { credentials: 'omit' });
          if (!resp.ok) {
            throw new Error(`拉取媒体失败（HTTP ${resp.status}）`);
          }
          const contentType = resp.headers.get('content-type') || 'video/mp4';
          const buffer = await resp.arrayBuffer();
          const base64 = arrayBufferToBase64(buffer);
          sendResponse({ ok: true, base64, contentType });
          break;
        }
        default:
          sendResponse({ ok: false, error: `未知消息类型: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  })();

  return true;
});
