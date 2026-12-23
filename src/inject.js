/**
 * 运行在 MAIN world（document_start）的网络响应监听器
 * 仅只读拦截 X (Twitter) 的 GraphQL / API JSON 响应，将原始数据转发给隔离世界的 content script 解析
 * 绝不修改或阻塞页面的正常网络请求
 */
(function initXGraphQLInterceptor() {
  'use strict';

  if (window.__X_MEDIA_DOWNLOADER_HOOKED__) {
    return;
  }
  window.__X_MEDIA_DOWNLOADER_HOOKED__ = true;

  const MESSAGE_SOURCE = 'x-media-downloader';

  /**
   * 判断请求 URL 是否属于可能包含推文媒体的 X API
   * @param {string} url - 请求地址
   * @returns {boolean}
   */
  function isTargetApiUrl(url) {
    if (typeof url !== 'string') return false;
    return (
      url.includes('/i/api/graphql/') ||
      url.includes('/i/api/2/') ||
      url.includes('/i/api/1.1/')
    );
  }

  /**
   * 将解析后的 JSON 数据安全投递到 content script
   * @param {object} payload - 响应 JSON
   */
  function dispatchPayload(payload) {
    try {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          type: 'GRAPHQL_PAYLOAD',
          payload
        },
        '*'
      );
    } catch {
      // 忽略极端情况下的序列化异常
    }
  }

  // 1. Hook window.fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function hookedFetch(input, init) {
      const requestUrl = typeof input === 'string' ? input : (input && input.url) || '';
      const responsePromise = originalFetch.apply(this, arguments);

      if (isTargetApiUrl(requestUrl)) {
        responsePromise
          .then((response) => {
            if (!response || !response.ok) return;
            const contentType = response.headers.get('content-type') || '';
            if (!contentType.includes('application/json')) return;
            return response.clone().json().then(dispatchPayload).catch(() => {});
          })
          .catch(() => {});
      }

      return responsePromise;
    };
  }

  // 2. Hook XMLHttpRequest（X 的部分接口仍通过 XHR 发起）
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function hookedOpen(method, url) {
    this.__xmdUrl = typeof url === 'string' ? url : String(url || '');
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function hookedSend() {
    if (isTargetApiUrl(this.__xmdUrl)) {
      this.addEventListener('load', function onLoad() {
        try {
          if (this.status >= 200 && this.status < 300) {
            if (this.responseType === 'json' && this.response) {
              dispatchPayload(this.response);
            } else if ((!this.responseType || this.responseType === 'text') && this.responseText) {
              const parsed = JSON.parse(this.responseText);
              dispatchPayload(parsed);
            }
          }
        } catch {
          // 非 JSON 响应直接忽略
        }
      });
    }
    return originalSend.apply(this, arguments);
  };
})();
