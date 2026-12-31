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
  /* v18.6：登录态独立文件（对齐安卓 getFilesDir()/login_state.json） */
  var LOGIN_STATE = 'login_state.json';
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

    function unwrap(obj) {
      if (!obj) { var e0 = new Error('代理返回为空'); e0.shydtNative = true; throw e0; }
      if (obj.error) { var e1 = new Error(obj.error); e1.shydtNative = true; throw e1; }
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
    }

    function once() {
      return originFetch('/__proxy', req).then(function (r) {
        if (!r.ok) { var e = new Error('代理请求失败 HTTP ' + r.status); e.shydtNative = true; throw e; }
        return r.json();
      }).then(unwrap);
    }

    /* iOS 高版本（WebKit 会复用长连接）偶发拿到已被服务端关掉的旧连接，
     * 而 /__proxy 用的是 POST —— WebKit 不会自动重试 POST，
     * fetch 于是直接以「Load failed」失败。这里手动重试一次：
     * 首次失败后 WebKit 会把坏连接踢出连接池，重试即落在新连接上。 */
    return once().catch(function (e) {
      if (e && e.shydtNative) throw e;
      try {
        if (window.__shydtSetDiag) {
          window.__shydtSetDiag('本地代理失败，重试一次：' + (e && e.message ? e.message : e));
        }
      } catch (e2) {}
      return once().catch(function (e3) {
        var msg = (e3 && e3.message ? e3.message : String(e3));
        try {
          if (window.__shydtSetDiag) {
            originFetch('/__diag').then(function (r) { return r.text(); }).then(function (t) {
              if (window.__shydtSetDiag) {
                window.__shydtSetDiag('本地代理仍无响应：' + msg + '\n--- 服务端日志 ---\n' + String(t).slice(-1200));
              }
            }).catch(function () {});
          }
        } catch (e4) {}
        throw new Error('本地代理无响应：' + msg);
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
    /* 设置页「导出日志」：把收集好的文本交给原生，原生写文件并弹系统分享面板 */
    exportLog: function (text) { post('exportLog', [String(text === undefined || text === null ? '' : text)]); },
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

  /* ---------------- AndroidMD5 ----------------
   * app.js 里自带的那份 md5() 算错了：F 值是在寄存器轮转之后才求的，
   * 用了错位的 B/C/D，导致每个结果都不对（md5("abc") 得 64f48ab2…）。
   * Android 端走的是原生 Java MD5，所以只有 iOS 会算错；
   * 接口签名 sign 对不上 → 服务端判定「登录态无效或接口数据为空」。
   * 下面这份是按 RFC 1321 写的正确实现（F 先算、再轮转），
   * 已用 12 组向量（含中文 / 55,56,63,64,119,120 字节边界）与 .NET MD5 逐条比对通过。
   */
  /* 正确实现的 MD5（app.js 里那份 F 值算在寄存器轮转之后，结果全错） */
  function md5Hex(str) {
    function add(x, y) { return (x + y) | 0; }
    function rol(x, n) { return (x << n) | (x >>> (32 - n)); }
    var K = [];
    for (var i = 0; i < 64; i++) K[i] = (Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    var S1 = [7, 12, 17, 22], S2 = [5, 9, 14, 20], S3 = [4, 11, 16, 23], S4 = [6, 10, 15, 21];
    var raw = unescape(encodeURIComponent(String(str)));
    var len = raw.length;
    var paddedLen = (((len + 8) >> 6) + 1) * 64;
    var bytes = new Uint8Array(paddedLen);
    for (var i = 0; i < len; i++) bytes[i] = raw.charCodeAt(i) & 0xff;
    bytes[len] = 0x80;
    var bitLen = len * 8;
    bytes[paddedLen - 8] = bitLen & 0xff;
    bytes[paddedLen - 7] = (bitLen >>> 8) & 0xff;
    bytes[paddedLen - 6] = (bitLen >>> 16) & 0xff;
    bytes[paddedLen - 5] = (bitLen >>> 24) & 0xff;
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    var A, B, C, D, F, tmp, x, i, j, chunk;
    for (chunk = 0; chunk < paddedLen; chunk += 64) {
      x = new Int32Array(16);
      for (j = 0; j < 16; j++) {
        x[j] = bytes[chunk + j * 4] | (bytes[chunk + j * 4 + 1] << 8)
             | (bytes[chunk + j * 4 + 2] << 16) | (bytes[chunk + j * 4 + 3] << 24);
      }
      A = a0; B = b0; C = c0; D = d0;
      for (i = 0; i < 16; i++) {
        F = (B & C) | (~B & D);
        tmp = D; D = C; C = B;
        B = add(B, rol(add(add(A, F), add(x[i], K[i])), S1[i & 3]));
        A = tmp;
      }
      for (i = 0; i < 16; i++) {
        F = (B & D) | (C & ~D);
        tmp = D; D = C; C = B;
        B = add(B, rol(add(add(A, F), add(x[(5 * i + 1) & 15], K[16 + i])), S2[i & 3]));
        A = tmp;
      }
      for (i = 0; i < 16; i++) {
        F = B ^ C ^ D;
        tmp = D; D = C; C = B;
        B = add(B, rol(add(add(A, F), add(x[(3 * i + 5) & 15], K[32 + i])), S3[i & 3]));
        A = tmp;
      }
      for (i = 0; i < 16; i++) {
        F = C ^ (B | ~D);
        tmp = D; D = C; C = B;
        B = add(B, rol(add(add(A, F), add(x[(7 * i) & 15], K[48 + i])), S4[i & 3]));
        A = tmp;
      }
      a0 = add(a0, A); b0 = add(b0, B); c0 = add(c0, C); d0 = add(d0, D);
    }
    var out = '';
    var arr = [a0, b0, c0, d0];
    for (i = 0; i < 4; i++) {
      for (j = 0; j < 4; j++) {
        out += (((arr[i] >>> (j * 8)) & 0xff).toString(16)).padStart(2, '0');
      }
    }
    return out;
  }


  var md5 = {
    md5: function (text) {
      try {
        return md5Hex(String(text));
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
    closeLogin: function () { post('closeLogin', []); },

    /* v18.6：登录态独立文件 —— 覆盖安装 / 更新后免重新扫码。
     * readLoginState 必须同步返回（安卓是同步读文件），所以走本地服务同步 XHR。 */
    saveLoginState: function (json) {
      if (!SYNC_OK) return;
      var text = (typeof json === 'string') ? json : JSON.stringify(json || {});
      storePost('save_start', { name: LOGIN_STATE });
      storePost('save_chunk', { name: LOGIN_STATE }, text);
      storePost('save_end', { name: LOGIN_STATE });
    },
    readLoginState: function () {
      if (!SYNC_OK) return '';
      return storeGet('readall_start', { name: LOGIN_STATE }) || '';
    },
    clearLoginState: function () {
      if (!SYNC_OK) return;
      storeGet('clear', { name: LOGIN_STATE });
    }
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
    '.modal-body{flex:1 1 auto!important;min-height:0!important;}',
    /* v18.6 iOS 13 兼容：折叠标题栏改用自带 flex 行容器（WebKit 的 summary 当 flex 容器会把子元素竖排） */
    '.shydt-fold-row{display:flex;align-items:center;width:100%;}',
    '.shydt-fold-row>.blk-ic{margin-right:8px;}',
    '.shydt-fold-row>.fold-arrow{margin-left:8px;}',
    '.shydt-fold-row>.sb-arrow{margin-left:8px;}'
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

  /* app.js 执行后，它的 md5() 函数声明会覆盖 window.md5（那份是错的），
   * 这里在 DOMContentLoaded 之后把全局 md5 换回正确实现。 */
  function fixGlobalMd5() {
    try {
      window.md5 = md5Hex;
    } catch (e) {
      log('fix global md5 failed: ' + (e && e.message));
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fixGlobalMd5);
  } else {
    fixGlobalMd5();
  }

  /* ---------------- iOS 云更新：只提示，不下载 ----------------
   * 云更新包是安卓 .apk，iOS 装不了（原生侧也已把下载地址从清单里剥离）。
   * 这里接管版本清单回调：发现新版本时只提示，不弹「是否立即下载安装」，
   * 不触发全屏强更拦截，也不下载任何包。 */
  function iosUpdateHint() {
    try {
      var orig = window.WXS_MANIFEST;
      if (typeof orig !== 'function') return false;
      window.WXS_MANIFEST = function (text) {
        var v = null;
        try { v = JSON.parse(text); } catch (e) { return; }
        if (!v) return;
        var cur = 0, curName = '';
        try {
          if (typeof CUR_VERSION !== 'undefined' && CUR_VERSION) {
            cur = Number(CUR_VERSION.code || 0);
            curName = String(CUR_VERSION.name || '');
          }
        } catch (e) {}
        var vc = Number(v.versionCode || 0);
        var vs = String(v.versionName || '');
        var isNew = vc > cur || (vc === cur && vs && curName && vs !== curName);
        if (!isNew) { return orig.apply(this, arguments); }
        var msg = '检测到新版本 ' + (vs || vc) + '，iOS 版需单独安装新包（不自动下载）';
        try { var el = document.getElementById('update-status'); if (el) el.textContent = msg; } catch (e) {}
        try { if (window.toast) window.toast(msg); } catch (e) {}
        try {
          if (window.__shydtSetDiag) {
            window.__shydtSetDiag('云端版本 ' + (vs || vc) + '（本机 ' + (curName || cur) + '）\niOS 不做云更新下载，请等待新版安装包');
          }
        } catch (e) {}
        return;
      };
      return true;
    } catch (e) {
      log('ios update hint failed: ' + (e && e.message));
      return false;
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iosUpdateHint);
  } else {
    iosUpdateHint();
  }

  /* 一次性重置「已同意条款」标记：用于验证条款弹窗的布局修正。
   * 自己带标记位，只重置一次，同意之后就再也不会弹了。 */
  try {
    if (!localStorage.getItem('shydt_terms_layout_v1')) {
      localStorage.removeItem('wxs_first_agreed');
      localStorage.setItem('shydt_terms_layout_v1', '1');
    }
  } catch (e) {}

  /* ---------------- 接口诊断面板（iOS 专用，点一下收起/展开） ----------------
   * 把最近一次游戏接口 / 登录接口的原始响应直接显示在屏幕上：
   * 手机上读不到日志文件，截这张图就能定位「登录态无效」到底是谁拒的。 */
  var DIAG_ID = 'shydt-diag';

  function diagLoginState() {
    try {
      var c = JSON.parse(localStorage.getItem('wxs_cfg') || '{}');
      if (!c || !c.openid) return '未登录';
      return 'openid=' + String(c.openid).slice(0, 8) + '…  token=' + String(c.token || '').length + '位  appid=' + (c.appid || '-');
    } catch (e) {
      return '登录态读取失败';
    }
  }

  function diagPaint() {
    try {
      // 只在 App 自己的页面（本地服务）显示；QQ 登录页/详情页不要糊一层
      if (!LOCAL_ORIGIN) return;
      var el = document.getElementById(DIAG_ID);
      if (!el) {
        el = document.createElement('div');
        el.id = DIAG_ID;
        el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483000;'
          + 'background:rgba(0,0,0,.86);color:#7CFC7C;font:11px/1.5 Menlo,monospace;'
          + 'padding:6px 8px;white-space:pre-wrap;word-break:break-all;'
          + 'max-height:26vh;overflow:auto;';
        (document.body || document.documentElement).appendChild(el);
        el.addEventListener('click', function () {
          el.style.display = (el.style.display === 'none') ? 'block' : 'none';
        });
      }
      el.textContent = window.__shydtDiag || '';
    } catch (e) {}
  }

  window.__shydtSetDiag = function (text) {
    try {
      if (!LOCAL_ORIGIN) return;
      window.__shydtDiag = diagLoginState() + '\n' + String(text == null ? '' : text);
      diagPaint();
    } catch (e) {}
  };

  function diagHookFetch() {
    try {
      if (!window.fetch || window.__shydtFetchHooked) return;
      if (!LOCAL_ORIGIN) return;
      var of = window.fetch.bind(window);
      window.fetch = function (input, init) {
        var url = '';
        try { url = (typeof input === 'string') ? input : ((input && input.url) || ''); } catch (e) {}
        return of(input, init).then(function (res) {
          try {
            if (/vip_qzproxy|userLoginSvr/.test(url)) {
              res.clone().text().then(function (t) {
                window.__shydtSetDiag('接口 HTTP ' + res.status + '\n' + String(t).slice(0, 300));
              }).catch(function () {});
            }
          } catch (e) {}
          return res;
        });
      };
      window.__shydtFetchHooked = true;
    } catch (e) {
      log('fetch hook failed: ' + (e && e.message));
    }
  }
  diagHookFetch();

  /* ---------------- 设置页「导出日志」（v18.6 iOS 端自研） ----------------
   * 安卓 v18.6 还没有这个功能，iOS 侧自己加：
   *   设置页注入「导出日志」按钮 → 收集前端诊断 + 本地服务端日志
   *   → postMessage 给原生 → 原生写 txt 文件并弹系统分享面板（可存「文件」/直接发送）。
   * 日志里不含明文 token（只记位数），openid 只留前 8 位。 */
  var SHYDT_NL = String.fromCharCode(10);

  function shydtExportHeader() {
    var out = [];
    function put(k, v) { out.push(k + ': ' + v); }
    try { put('导出时间', new Date().toLocaleString()); } catch (e) {}
    try { put('App 版本', (window.AndroidUpdate && window.AndroidUpdate.appVersion) ? window.AndroidUpdate.appVersion() : '?'); } catch (e) {}
    try { put('前端版本', (typeof CUR_VERSION !== 'undefined' && CUR_VERSION) ? (String(CUR_VERSION.name) + ' / ' + String(CUR_VERSION.code)) : '?'); } catch (e) {}
    try { put('页面地址', location.href); } catch (e) {}
    try { put('UA', navigator.userAgent); } catch (e) {}
    try { put('登录态', diagLoginState()); } catch (e) {}
    try { put('本地服务', SYNC_OK ? '可用' : '不可用'); } catch (e) {}
    return out.join(SHYDT_NL);
  }

  function shydtExportBody(serverLog) {
    var text = '==== 前端信息 ====' + SHYDT_NL + shydtExportHeader();
    text += SHYDT_NL + SHYDT_NL + '==== 接口诊断面板 ====' + SHYDT_NL + String(window.__shydtDiag || '(空)');
    text += SHYDT_NL + SHYDT_NL + '==== 本地服务端日志 ====' + SHYDT_NL + String(serverLog || '(空)');
    return text;
  }

  function shydtDoExport(btn, st) {
    if (btn) btn.disabled = true;
    if (st) st.textContent = '正在收集日志…';
    function done(serverLog) {
      var body = shydtExportBody(serverLog);
      if (window.AndroidUpdate && window.AndroidUpdate.exportLog) window.AndroidUpdate.exportLog(body);
      else post('exportLog', [body]);
      if (btn) btn.disabled = false;
    }
    try {
      originFetch('/__diag').then(function (r) { return r.text(); }).then(function (t) {
        done(String(t || ''));
      }).catch(function (e) {
        done('(读取失败: ' + (e && e.message ? e.message : e) + ')');
      });
    } catch (e) {
      done('(读取失败)');
    }
    try { if (window.__shydtSetDiag) window.__shydtSetDiag('已请求导出日志'); } catch (e) {}
  }

  window.__shydtExportLogDone = function (name) {
    try {
      var st = document.getElementById('export-log-status');
      if (st) st.textContent = '日志已生成：' + name + '（在分享面板里保存或发送）';
    } catch (e) {}
  };
  window.__shydtExportLogFail = function () {
    try {
      var st = document.getElementById('export-log-status');
      if (st) st.textContent = '日志生成失败，请看提示';
    } catch (e) {}
  };

  /* 把「日志与诊断」卡片插进设置页（云更新卡片之后） */
  function shydtInjectExportCard() {
    try {
      if (!LOCAL_ORIGIN) return false;
      var page = document.getElementById('page-settings');
      if (!page) return false;
      if (document.getElementById('shydt-export-card')) return true;
      var card = document.createElement('div');
      card.className = 'card';
      card.id = 'shydt-export-card';
      var h = document.createElement('h2');
      h.textContent = '日志与诊断';
      var row = document.createElement('div');
      row.className = 'row';
      var btn = document.createElement('button');
      btn.className = 'btn';
      btn.id = 'btn-export-log';
      btn.textContent = '导出日志';
      var st = document.createElement('div');
      st.id = 'export-log-status';
      st.style.cssText = 'font-size:11px;color:var(--m-ink3,var(--muted));margin-top:8px;line-height:1.6';
      st.textContent = '把本机运行日志、接口诊断与设备信息导出成文本文件，方便反馈问题。';
      row.appendChild(btn);
      card.appendChild(h);
      card.appendChild(row);
      card.appendChild(st);
      var anchor = document.getElementById('btn-check-update');
      var host = (anchor && anchor.closest) ? anchor.closest('.card') : null;
      if (host && host.parentNode) host.parentNode.insertBefore(card, host.nextSibling);
      else page.appendChild(card);
      btn.addEventListener('click', function () { shydtDoExport(btn, st); });
      return true;
    } catch (e) {
      log('inject export card failed: ' + (e && e.message ? e.message : e));
      return false;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', shydtInjectExportCard);
  } else {
    shydtInjectExportCard();
  }

  /* ---------------- iOS 13 兼容：折叠块标题栏排版 ----------------
   * v18.6 把「数值区间」「更多条件」「神兵等级」改成了 <details>/<summary>，
   * 标题栏靠 summary { display:flex } 横排。但 iOS 13 的 WebKit 里 summary 作为
   * flex 容器会把子元素竖排（图标、标题、箭头各占一行），且 iOS 13.4 还不支持
   * flex 的 gap —— 标题栏在 iPhone 上就错位了。
   * 这里不动上游 HTML：把 summary 里的子元素包进一个自己的 flex 行容器，
   * 行容器是普通元素，flex 在任何 WebKit 上都正常，间距用 margin 补。
   */
  function shydtFixFoldHeaders() {
    try {
      var sums = document.querySelectorAll('summary.blk-hd, summary.sb-fold-btn');
      for (var i = 0; i < sums.length; i++) {
        var sum = sums[i];
        var first = sum.firstElementChild;
        if (first && first.className && String(first.className).indexOf('shydt-fold-row') >= 0) continue;
        var row = document.createElement('span');
        row.className = 'shydt-fold-row';
        while (sum.firstChild) row.appendChild(sum.firstChild);
        sum.appendChild(row);
      }
    } catch (e) {
      log('fix fold headers failed: ' + (e && e.message ? e.message : e));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', shydtFixFoldHeaders);
  } else {
    shydtFixFoldHeaders();
  }

  log('bridge ready, store=' + SYNC_OK + ', origin=' + location.origin);
})();
