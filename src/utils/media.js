/**
 * X (Twitter) 媒体解析、原图升级与文件名构造工具库
 * 同时兼容浏览器 Content Script 全局挂载与 Node.js 自动化测试
 */
(function initXMediaUtils(globalScope) {
  'use strict';

  const ALLOWED_IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp']);

  /**
   * 清洗单个文件名或目录名片段，移除操作系统非法字符
   * @param {string} raw - 原始字符串
   * @param {string} fallback - 清洗后为空时的默认值
   * @returns {string} 安全的路径片段
   */
  function sanitizePathSegment(raw, fallback = 'unknown') {
    if (typeof raw !== 'string') {
      return fallback;
    }
    const cleaned = raw
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^\.+|\.+$/g, '')
      .replace(/_+/g, '_')
      .slice(0, 80);
    return cleaned || fallback;
  }

  /**
   * 将 pbs.twimg.com 媒体图片链接升级为无损最高画质（name=orig）
   * @param {string} rawUrl - 原始图片 URL
   * @param {'keep'|'jpg'|'png'} preferredFormat - 目标格式偏好
   * @returns {{ url: string, ext: string }} 升级后的 URL 与文件扩展名
   */
  function upgradeImageUrl(rawUrl, preferredFormat = 'keep') {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { url: '', ext: 'jpg' };
    }

    try {
      const parsed = new URL(rawUrl);
      const isTwimgMedia = parsed.hostname === 'pbs.twimg.com' && parsed.pathname.includes('/media/');
      if (!isTwimgMedia) {
        const extMatch = parsed.pathname.match(/\.([a-zA-Z0-9]+)$/);
        const fallbackExt = extMatch ? extMatch[1].toLowerCase() : 'jpg';
        return { url: rawUrl, ext: fallbackExt };
      }

      // 处理旧版路径后缀如 /media/xxxx.jpg:large 或 /media/xxxx.png
      let detectedFormat = (parsed.searchParams.get('format') || '').toLowerCase();
      const pathMatch = parsed.pathname.match(/^(\/media\/[^.:/]+)(?:\.([a-zA-Z0-9]+))?(?::[a-zA-Z0-9_-]+)?$/);
      if (pathMatch) {
        parsed.pathname = pathMatch[1];
        if (!detectedFormat && pathMatch[2]) {
          detectedFormat = pathMatch[2].toLowerCase();
        }
      }

      if (!ALLOWED_IMAGE_FORMATS.has(detectedFormat)) {
        detectedFormat = 'jpg';
      }
      if (detectedFormat === 'jpeg') {
        detectedFormat = 'jpg';
      }

      let finalFormat = detectedFormat;
      if (preferredFormat === 'jpg' || preferredFormat === 'png') {
        finalFormat = preferredFormat;
      }

      parsed.searchParams.set('format', finalFormat);
      parsed.searchParams.set('name', 'orig');

      return {
        url: parsed.toString(),
        ext: finalFormat
      };
    } catch {
      return { url: rawUrl, ext: 'jpg' };
    }
  }

  /**
   * 从 video_info.variants 中挑选最高码率的 MP4 变体
   * @param {Array<object>} variants - X 接口返回的媒体变体数组
   * @returns {{ url: string, bitrate: number } | null} 最佳 MP4 链接与码率
   */
  function pickBestMp4Variant(variants) {
    if (!Array.isArray(variants) || variants.length === 0) {
      return null;
    }

    const mp4List = variants
      .filter((item) => item && item.content_type === 'video/mp4' && typeof item.url === 'string')
      .map((item) => ({
        url: item.url,
        bitrate: typeof item.bitrate === 'number' ? item.bitrate : 0
      }))
      .sort((a, b) => b.bitrate - a.bitrate);

    return mp4List[0] || null;
  }

  /**
   * 解包 X GraphQL 中可能嵌套的 TweetWithVisibilityResults
   * @param {object} node - 候选推文节点
   * @returns {object | null} 真实推文对象
   */
  function unwrapTweetNode(node) {
    if (!node || typeof node !== 'object') {
      return null;
    }
    if (node.__typename === 'TweetWithVisibilityResults' && node.tweet) {
      return node.tweet;
    }
    return node;
  }

  /**
   * 从单个推文对象中解析媒体条目
   * @param {object} rawTweet - 推文 JSON 对象
   * @returns {object | null} 标准化后的推文媒体元数据
   */
  function parseSingleTweet(rawTweet) {
    const tweet = unwrapTweetNode(rawTweet);
    if (!tweet || typeof tweet !== 'object') {
      return null;
    }

    const legacy = tweet.legacy;
    if (!legacy || typeof legacy !== 'object') {
      return null;
    }

    const tweetId = String(tweet.rest_id || legacy.id_str || '');
    if (!tweetId) {
      return null;
    }

    const rawMedia =
      (legacy.extended_entities && Array.isArray(legacy.extended_entities.media) && legacy.extended_entities.media) ||
      (legacy.entities && Array.isArray(legacy.entities.media) && legacy.entities.media) ||
      [];

    if (rawMedia.length === 0) {
      return null;
    }

    // 解析作者信息（兼容 core.user_results.result.legacy 与 core.user_results.result.core）
    const userResult = tweet.core && tweet.core.user_results && tweet.core.user_results.result;
    const userLegacy = (userResult && userResult.legacy) || {};
    const userCore = (userResult && userResult.core) || {};
    const authorHandle = userCore.screen_name || userLegacy.screen_name || 'unknown';
    const authorName = userCore.name || userLegacy.name || authorHandle;

    const mediaItems = [];
    for (let i = 0; i < rawMedia.length; i++) {
      const m = rawMedia[i];
      if (!m || typeof m !== 'object') continue;

      const mediaType = m.type || 'photo';
      const baseId = String(m.id_str || `${tweetId}_${i + 1}`);
      const originalInfo = m.original_info || {};

      if (mediaType === 'photo') {
        const upgraded = upgradeImageUrl(m.media_url_https || m.media_url || '');
        if (!upgraded.url) continue;
        mediaItems.push({
          id: baseId,
          type: 'photo',
          url: upgraded.url,
          previewUrl: m.media_url_https || upgraded.url,
          ext: upgraded.ext,
          width: originalInfo.width || 0,
          height: originalInfo.height || 0,
          bitrate: 0
        });
      } else if (mediaType === 'animated_gif' || mediaType === 'video') {
        const bestVariant = pickBestMp4Variant(m.video_info && m.video_info.variants);
        if (!bestVariant) continue;
        mediaItems.push({
          id: baseId,
          type: mediaType,
          url: bestVariant.url,
          previewUrl: m.media_url_https || '',
          ext: 'mp4',
          width: originalInfo.width || 0,
          height: originalInfo.height || 0,
          bitrate: bestVariant.bitrate
        });
      }
    }

    if (mediaItems.length === 0) {
      return null;
    }

    return {
      tweetId,
      authorHandle: sanitizePathSegment(authorHandle, 'unknown'),
      authorName: String(authorName || authorHandle),
      createdAt: legacy.created_at || '',
      media: mediaItems
    };
  }

  /**
   * 递归扫描 X GraphQL 响应体，提取所有含媒体的推文（包括转推与引用推文）
   * @param {any} payload - GraphQL JSON 数据
   * @returns {Array<object>} 提取出的推文媒体信息列表（已按 tweetId 去重）
   */
  function extractTweetsFromGraphQL(payload) {
    const resultMap = new Map();
    const visited = new Set();

    function walk(node) {
      if (!node || typeof node !== 'object') {
        return;
      }
      if (visited.has(node)) {
        return;
      }
      visited.add(node);

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          walk(node[i]);
        }
        return;
      }

      // 若当前节点具备推文特征则尝试解析
      if (node.legacy && (node.rest_id || node.legacy.id_str)) {
        const parsed = parseSingleTweet(node);
        if (parsed) {
          const existing = resultMap.get(parsed.tweetId);
          // 优先保留包含更多媒体项或已知作者信息的记录
          if (
            !existing ||
            parsed.media.length > existing.media.length ||
            (existing.authorHandle === 'unknown' && parsed.authorHandle !== 'unknown')
          ) {
            resultMap.set(parsed.tweetId, parsed);
          }
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        walk(node[keys[i]]);
      }
    }

    walk(payload);
    return Array.from(resultMap.values());
  }

  /**
   * 生成 Chrome downloads API 可用的规范化相对文件名
   * @param {object} params - 媒体文件元信息
   * @param {string} params.authorHandle - 画师/作者账号名
   * @param {string} params.tweetId - 推文 ID
   * @param {number} params.index - 推文内媒体序号（从 1 开始）
   * @param {string} params.ext - 文件扩展名（不含点号）
   * @param {string} [params.mediaType] - 媒体类型（photo / animated_gif / video）
   * @param {object} [options] - 路径配置项
   * @param {string} [options.rootFolder='X-Media'] - 根下载目录
   * @param {boolean} [options.groupByAuthor=true] - 是否按画师 @handle 分文件夹
   * @returns {string} 相对保存路径
   */
  function buildDownloadFilename(params, options = {}) {
    const rootFolder = sanitizePathSegment(options.rootFolder || 'X-Media', 'X-Media');
    const groupByAuthor = options.groupByAuthor !== false;
    const handle = sanitizePathSegment(params.authorHandle || 'unknown', 'unknown');
    const tweetId = sanitizePathSegment(String(params.tweetId || Date.now()), 'tweet');
    const indexStr = String(params.index || 1).padStart(2, '0');
    const ext = sanitizePathSegment(String(params.ext || 'jpg').replace(/^\./, '').toLowerCase(), 'bin');
    const typeTag = params.mediaType === 'animated_gif' ? '_gif' : '';

    const filename = `${handle}_${tweetId}_${indexStr}${typeTag}.${ext}`;
    if (groupByAuthor) {
      return `${rootFolder}/${handle}/${filename}`;
    }
    return `${rootFolder}/${filename}`;
  }

  const exported = {
    sanitizePathSegment,
    upgradeImageUrl,
    pickBestMp4Variant,
    extractTweetsFromGraphQL,
    buildDownloadFilename
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.XMediaUtils = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
