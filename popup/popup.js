/**
 * Popup 设置面板与下载历史交互脚本
 */
'use strict';

const elements = {
  statTotal: document.getElementById('statTotal'),
  statGif: document.getElementById('statGif'),
  gifMode: document.getElementById('gifMode'),
  gifFps: document.getElementById('gifFps'),
  gifMaxWidth: document.getElementById('gifMaxWidth'),
  rootFolder: document.getElementById('rootFolder'),
  imageFormat: document.getElementById('imageFormat'),
  groupByAuthor: document.getElementById('groupByAuthor'),
  deduplicate: document.getElementById('deduplicate'),
  showGifBadge: document.getElementById('showGifBadge'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  saveTip: document.getElementById('saveTip')
};

let tipTimer = null;

function showSaveTip(text) {
  elements.saveTip.textContent = text;
  if (tipTimer) clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    elements.saveTip.textContent = '';
  }, 1600);
}

/**
 * 格式化时间戳为简短中文时间
 * @param {number} ts
 * @returns {string}
 */
function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 渲染最近下载记录列表
 * @param {Array<object>} history
 */
function renderHistory(history) {
  elements.historyList.innerHTML = '';

  if (!Array.isArray(history) || history.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'history-empty';
    empty.textContent = '还没有下载记录，去 X 逛逛点一下推文右下角按钮吧~';
    elements.historyList.appendChild(empty);
    return;
  }

  for (const item of history.slice(0, 20)) {
    const li = document.createElement('li');
    li.className = 'history-item';

    const main = document.createElement('div');
    main.className = 'history-main';

    const name = document.createElement('div');
    name.className = 'history-name';
    name.textContent = item.filename || item.tweetId || '未命名文件';
    name.title = item.filename || '';

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    meta.textContent = `@${item.authorHandle || 'unknown'} · ${formatTime(item.timestamp)}`;

    main.appendChild(name);
    main.appendChild(meta);

    const badge = document.createElement('span');
    if (item.mediaType === 'animated_gif') {
      badge.className = 'badge badge--gif';
      badge.textContent = item.convertedGif ? 'GIF' : 'GIF·MP4';
    } else if (item.mediaType === 'video') {
      badge.className = 'badge badge--video';
      badge.textContent = 'MP4';
    } else {
      badge.className = 'badge badge--photo';
      badge.textContent = (item.ext || 'IMG').toUpperCase();
    }

    li.appendChild(main);
    li.appendChild(badge);
    elements.historyList.appendChild(li);
  }
}

/**
 * 读取并回填设置与统计数据
 */
async function loadPopupData() {
  const [settingsResp, statsResp] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }),
    chrome.runtime.sendMessage({ type: 'GET_STATS' })
  ]);

  if (settingsResp && settingsResp.ok && settingsResp.settings) {
    const s = settingsResp.settings;
    elements.gifMode.value = s.gifMode || 'gif';
    elements.gifFps.value = String(s.gifFps || 15);
    elements.gifMaxWidth.value = String(s.gifMaxWidth || 480);
    elements.rootFolder.value = s.rootFolder || 'X-Media';
    elements.imageFormat.value = s.imageFormat || 'keep';
    elements.groupByAuthor.checked = s.groupByAuthor !== false;
    elements.deduplicate.checked = s.deduplicate !== false;
    elements.showGifBadge.checked = s.showGifBadge !== false;
  }

  if (statsResp && statsResp.ok) {
    elements.statTotal.textContent = String((statsResp.stats && statsResp.stats.totalDownloaded) || 0);
    elements.statGif.textContent = String((statsResp.stats && statsResp.stats.gifConverted) || 0);
    renderHistory(statsResp.history || []);
  }
}

/**
 * 收集表单并持久化设置
 */
async function saveCurrentSettings() {
  const nextSettings = {
    gifMode: elements.gifMode.value,
    gifFps: Number(elements.gifFps.value) || 15,
    gifMaxWidth: Number(elements.gifMaxWidth.value) || 480,
    rootFolder: elements.rootFolder.value.trim() || 'X-Media',
    imageFormat: elements.imageFormat.value,
    groupByAuthor: elements.groupByAuthor.checked,
    deduplicate: elements.deduplicate.checked,
    showGifBadge: elements.showGifBadge.checked
  };

  const resp = await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    settings: nextSettings
  });

  if (resp && resp.ok) {
    showSaveTip('设置已自动保存');
  }
}

// 绑定事件
[
  elements.gifMode,
  elements.gifFps,
  elements.gifMaxWidth,
  elements.imageFormat,
  elements.groupByAuthor,
  elements.deduplicate,
  elements.showGifBadge
].forEach((el) => {
  el.addEventListener('change', saveCurrentSettings);
});

elements.rootFolder.addEventListener('blur', saveCurrentSettings);

elements.clearHistoryBtn.addEventListener('click', async () => {
  const resp = await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  if (resp && resp.ok) {
    elements.statTotal.textContent = '0';
    elements.statGif.textContent = '0';
    renderHistory([]);
    showSaveTip('历史与去重记录已清空');
  }
});

loadPopupData();
