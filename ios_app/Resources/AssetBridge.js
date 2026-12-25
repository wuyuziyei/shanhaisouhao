/*
 * 山海一点通 · iOS 桥接垫片
 * ---------------------------------------------------------------------------
 * app.js 里的 AndroidUpdate / AndroidNotify / AndroidMD5 / AndroidLogin 是
 * Android WebView 的 addJavascriptInterface 注入对象。iOS 的 WKWebView 没有
 * 同步的 JS -> 原生通道，这里用一份垫片把同名 API 补齐，前端代码一行不用改。
 *
 *  · 同步方法（appVersion / md5 / 本地库读写）：直接在 JS 里实现或用同步
 *    XHR 打到 App 内置的本地服务（127.0.0.1），保持与 Android 一致的同步语义。
 *  · 异步方法（更新 / 公告 / 开关 / 云端包 / 通知）：postMessage 给原生，
 *    原生取完数据再回调 window.WXS_* 全局函数。
 *  · fetch：跨域请求改走本地服务的 /__proxy 代发，绕开 WKWebView 的 CORS。
 */
(function () {
  if (window.__SHYDT_IOS__) return;
  window.__SHYDT_IOS__ = true;

  var CFG = window.__SHYDT_CONFIG__ || {};
  var LOCAL_DB = 'wxs_local_db.json';
  var SEARCH_CACHE = 'wxs_search_cache.json';
  var STORE = '/__store/';

  function log(msg) {
    try { console.log('[shydt] ' + msg); } catch (e) {}
  }

  /* ---------------- 与原生通信 ---------------- */

  function post(op, args) {
    try {
      window.webkit.messageHandlers.shyDT.postMessage({ op: op, args: args || [] });
    } catch (e) {
      log('bridge error ' + op + ': ' + (e && e.message ? e.message : e));
    }
  }

  /* ---------------- 本地存储服务（同步 XHR） ---------------- */

  var SYNC_OK = false;
  try {
    var probe = new XMLHttpRequest();
    probe.open('GET', '/__ping', false);
    probe.send();
    SYNC_OK = (probe.responseText === 'ok');
  } catch (e) {
    SYNC_OK = false;
  }

  function syncRequest(method, url, body) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, false);
    if (body === null || body === undefined) xhr.send();
    else xhr.send(body);
    return xhr.responseText;
  }

  function storeUrl(action, params) {
    var parts = [];
    for (var k in params) {
      if (Object.prototype.hasOwnProperty.call(params, k)) {
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
      }
    }
    return STORE + action + (parts.length ? '?' + parts.join('&') : '');
  }

  function storeGet(action, params) {
    if (!SYNC_OK) return '';
    try { return syncRequest('GET', storeUrl(action, params)); }
    catch (e) { log('store ' + action + ' failed: ' + (e && e.message)); return ''; }
  }

  function storePost(action, params, body) {
    if (!SYNC_OK) return '';
    try { return syncRequest('POST', storeUrl(action, params), body === undefined ? '' : body); }
    catch (e) { log('store ' + action + ' failed: ' + (e && e.message)); return ''; }
  }

  /* ---------------- fetch 代理（跨域） ---------------- */

  var originFetch = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;
  var LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(location.href);

  function base64ToBytes(b64) {
    var binary = atob(b64 || '');
    var len = binary.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function headersToObject(headers) {
    var out = {};
    if (!headers) return out;
    if (typeof headers.forEach === 'function') {
      headers.forEach(function (v, k) { out[k] = v; });
    } else {
      for (var k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k)) out[k] = headers[k];
      }
    }
    return out;
  }

  function proxyFetch(url, init) {
    var o = init || {};
    var desc = JSON.stringify({
      url: url,
      method: String(o.method || 'GET').toUpperCase(),
      headers: headersToObject(o.headers),
      body: (typeof o.body === 'string') ? o.body : null
    });
    var req = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: desc
    };
    if (o.signal) req.signal = o.signal;
    return originFetch('/__proxy', req).then(function (r) {
      if (!r.ok) throw new Error('代理请求失败 HTTP ' + r.status);
      return r.json();
    }).then(function (obj) {
      if (!obj) throw new Error('代理返回为空');
      if (obj.error) throw new Error(obj.error);
      var bytes = base64ToBytes(obj.bodyB64 || '');
      var h = {};
      var src = obj.headers || {};
      for (var k in src) {
        if (Object.prototype.hasOwnProperty.call(src, k)) h[k] = src[k];
      }
      return new Response(bytes, {
        status: obj.status || 200,
        statusText: obj.statusText || '',
        headers: h
      });
    });
  }

  if (originFetch && LOCAL_ORIGIN) {
    window.fetch = function (input, init) {
      var url = '';
      try {
        if (typeof input === 'string') url = input;
        else if (input && typeof input.url === 'string') url = input.url;
      } catch (e) {}
      if (/^https?:\/\//i.test(url) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url)) {
        return proxyFetch(url, init);
      }
      return originFetch(input, init);
    };
  }

  /* ---------------- AndroidUpdate ---------------- */

  var update = {
    checkUpdate: function (url) { post('checkUpdate', [String(url || '')]); },
    fetchNotice: function (url) { post('fetchNotice', [String(url || '')]); },
    fetchControl: function (url) { post('fetchControl', [String(url || '')]); },
    fetchCloudData: function (url) { post('fetchCloudData', [String(url || '')]); },
    downloadApk: function (url, md5) { post('downloadUpdate', [String(url || ''), String(md5 || '')]); },
    exitApp: function () { post('exitApp', []); },
    copyText: function (text) { post('copyText', [String(text === undefined || text === null ? '' : text)]); },
    openExternal: function (url) { post('openExternal', [String(url || '')]); },
    openDetailWithLogin: function (url, openid, token, appid, acctype) {
      post('openDetailWithLogin', [
        String(url || ''), String(openid || ''), String(token || ''),
        String(appid || ''), String(acctype || '')
      ]);
    },
    appVersion: function () { return String(CFG.version || '16.0') + '|' + String(CFG.code || 160); }
  };

  if (SYNC_OK) {
    update.localDbLen = function () { return Number(storeGet('len', { name: LOCAL_DB }) || 0); };
    update.localDbRead = function (off, len) {
      return storeGet('read', { name: LOCAL_DB, off: Number(off) || 0, len: Number(len) || 0 });
    };
    update.localDbSaveStart = function () { storePost('save_start', { name: LOCAL_DB }); };
    update.localDbSaveChunk = function (chunk) {
      storePost('save_chunk', { name: LOCAL_DB }, chunk === undefined || chunk === null ? '' : String(chunk));
    };
    update.localDbSaveEnd = function () { return storeGet('save_end', { name: LOCAL_DB }) === '1'; };
    update.localDbClear = function () { return storeGet('clear', { name: LOCAL_DB }) === '1'; };
    update.localDbReadAllStart = function () { storeGet('readall_start', { name: LOCAL_DB }); };
    update.localDbReadAllChunk = function () { return storeGet('readall_chunk', { name: LOCAL_DB }); };

    update.searchCacheLen = function () { return Number(storeGet('len', { name: SEARCH_CACHE }) || 0); };
    update.searchCacheRead = function (off, len) {
      return storeGet('read', { name: SEARCH_CACHE, off: Number(off) || 0, len: Number(len) || 0 });
    };
    update.searchCacheSaveStart = function () { storePost('save_start', { name: SEARCH_CACHE }); };
    update.searchCacheSaveChunk = function (chunk) {
      storePost('save_chunk', { name: SEARCH_CACHE }, chunk === undefined || chunk === null ? '' : String(chunk));
    };
    update.searchCacheSaveEnd = function () { return storeGet('save_end', { name: SEARCH_CACHE }) === '1'; };
    update.searchCacheClear = function () { return storeGet('clear', { name: SEARCH_CACHE }) === '1'; };
  }

  /* ---------------- AndroidNotify ---------------- */

  var notify = {
    start: function (title, text) { post('notify.start', [String(title || ''), String(text || '')]); },
    update: function (title, text, progress, max) {
      post('notify.update', [
        String(title || ''), String(text || ''),
        Number(progress) || 0, Number(max) || 0
      ]);
    },
    stop: function () { post('notify.stop', []); }
  };

  /* ---------------- AndroidMD5（复用 app.js 自带的 md5 实现） ---------------- */

  var md5 = {
    md5: function (text) {
      try {
        if (typeof window.md5 === 'function') return window.md5(String(text));
      } catch (e) {
        log('md5 failed: ' + (e && e.message));
      }
      return '';
    }
  };

  /* ---------------- AndroidLogin ---------------- */

  var login = {
    openLogin: function (url) { post('openLogin', [String(url || '')]); },
    qrReady: function (dataUrl, pollUrl) { post('qrReady', [String(dataUrl || ''), String(pollUrl || '')]); },
    qrError: function (msg) { post('qrError', [String(msg || '')]); },
    refreshQr: function () { post('refreshQr', []); },
    saveQr: function () { post('saveQr', []); },
    loginResult: function (json) {
      post('loginResult', [typeof json === 'string' ? json : JSON.stringify(json)]);
    },
    closeLogin: function () { post('closeLogin', []); }
  };

  window.AndroidUpdate = update;
  window.AndroidNotify = notify;
  window.AndroidMD5 = md5;
  window.AndroidLogin = login;

  /* ---------------- iOS 专属样式修正 ----------------
   * 首次启动的条款弹窗在 iOS 上会错位：
   *   1) .modal 是 flex 纵向容器，万字条款把 .modal-body 撑爆后，
   *      .modal-tabs / .modal-h 会被一起压缩，标签文字上半截被裁掉；
   *   2) position:fixed 的遮罩高度没锁死，弹窗被顶到屏幕中下方，
   *      底部的「同意并使用」按钮跑到屏幕外点不到。
   * 这里用一段 iOS 专属 CSS 覆盖，Android 端完全不受影响。
   */
  var IOS_CSS = [
    '.modal-mask{top:0!important;left:0!important;right:0!important;bottom:0!important;',
    'width:100%!important;height:100vh!important;max-height:100vh!important;',
    'padding-top:calc(20px + env(safe-area-inset-top,0px))!important;',
    'padding-bottom:calc(20px + env(safe-area-inset-bottom,0px))!important;}',
    '.first-mask{padding-top:calc(12px + env(safe-area-inset-top,0px))!important;',
    'padding-bottom:calc(12px + env(safe-area-inset-bottom,0px))!important;',
    'align-items:stretch!important;}',
    '.first-mask .modal{max-height:none!important;}',
    '.modal-h,.modal-tabs,.modal-f{flex:0 0 auto!important;}',
    '.modal-body{flex:1 1 auto!important;min-height:0!important;}'
  ].join('');

  function injectIOSStyle() {
    try {
      if (document.getElementById('shydt-ios-style')) return;
      var st = document.createElement('style');
      st.id = 'shydt-ios-style';
      st.type = 'text/css';
      st.appendChild(document.createTextNode(IOS_CSS));
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {
      log('ios style inject failed: ' + (e && e.message ? e.message : e));
    }
  }
  injectIOSStyle();
  if (document.readyState === 'loading') {
    // style.css 是 <link> 引入的，必须等它解析完再追加，否则会被它覆盖
    document.addEventListener('DOMContentLoaded', injectIOSStyle);
  }

  /* 一次性重置「已同意条款」标记：用于验证条款弹窗的布局修正。
   * 自己带标记位，只重置一次，同意之后就再也不会弹了。 */
  try {
    if (!localStorage.getItem('shydt_terms_layout_v1')) {
      localStorage.removeItem('wxs_first_agreed');
      localStorage.setItem('shydt_terms_layout_v1', '1');
    }
  } catch (e) {}

  log('bridge ready, store=' + SYNC_OK + ', origin=' + location.origin);
})();
