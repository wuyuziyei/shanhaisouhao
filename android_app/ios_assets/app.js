/* 山海一点通 · Android WebView 移动端 */
const DEFAULT_CFG = {
  openid: "",
  token: "",
  appid: "101478665",
  acct_type: "qc",
  workers: 32, pages: 0, show_abnormal: false, show_sn: false, custom_kw: false, noFx: false, matchMode: "all", theme: "mori",
  qq_offset: 500, wx_offset: 100, discount_div: 4500, priceMinDefault: 101,
  splashMode: "never", attrConds: [],
  fastMode: true,
  cloudUrl: "https://gitee.com/wutongmeimei/shanhaisouhao/raw/master/accounts.json.gz",
  cloudMode: false,
  updateUrl: "https://gitee.com/wutongmeimei/shanhaisouhao/raw/master/version.json"
};
const LEGACY_OPENID = "0DD664FEE6C6218EB4646540E030E3F3";
const LEGACY_TOKEN = "17174776362BDD6B7300A0AC29E91D37";
const HOST = "https://capiv2.xinyue.qq.com/cgi-bin/vip_qzproxy.fcgi?cmd=jjsonrouter";
const MERCHANT_URL = "https://bgw.xinyue.qq.com/xytradeplatform.Tradeplatform/QueryMerchantLimitationsWithSession";
const GAMEID = "1396";
const RESULT_CACHE_KEY = "wxs_result_cache_v2";   // v2: 情绪映射表重建后废弃旧缓存（v1 里的情绪是错表算的）
const SHOW_EMOTION = true;   // 个人版：恢复结果卡片显示情绪数量
const $ = id => document.getElementById(id);
let cfg = {...DEFAULT_CFG, ...JSON.parse(localStorage.getItem("wxs_cfg") || "{}")};
// 云端数据地址固定用官方默认，界面不再提供自定义入口
cfg.cloudUrl = DEFAULT_CFG.cloudUrl;
// 云端搜索禁用：一次性把老用户缓存里的 cloudMode:true 强制重置为 false
try {
  if (localStorage.getItem("wxs_cloud_disabled_v67") !== "1") {
    cfg.cloudMode = false;
    localStorage.setItem("wxs_cloud_disabled_v67", "1");
    localStorage.setItem("wxs_cfg", JSON.stringify(cfg));
  }
} catch(e) {}
let keywords = [], optional = [], mode = (cfg && cfg.matchMode === "any") ? "any" : "all", results = [], searching = false, cancel = false, paused = false;
let sessionFullSyncAt = 0;   // 本次启动内最近一次完整拉到列表的时间（跨重启不复用，保证首次点击一定会同步）
let sessionAutoFullAt = 0;   // 本次启动内自动全量补全的时间（本地库不足 4000 时触发，避免反复全量）
const LOCAL_DB_AUTO_FULL_MIN = 4000;  // 本地库低于此数 → 搜索时自动全量获取公示账号
let collected = [];
let favSet = new Set(), favResults = [], favsReady = Promise.resolve(), favoritesLoading = false;
let sortDir = "desc";
let petMap = {}, itemMap = {}, gemMap = {}, weaponSkinMap = {}, frameMap = {}, titleMap = {}, catalog = {}, grade = "", cat = "pet", slot = "must";
let mapsReady = Promise.resolve();
let selected = {must: [], opt: []};
let kwKinds = {};   // v13.5：关键词来源分类（title/frame/normal/emotion），避免「刑天」这类重名把宠物与头像框混在一起
try { kwKinds = JSON.parse(localStorage.getItem("wxs_kw_kinds") || "{}") || {}; } catch(e) { kwKinds = {}; }

function setStatus(main, hits) {
  $("status").textContent = main;
  if (hits === undefined || hits === null || hits === "") $("hit-count").textContent = "";
  else {
    const raw = String(hits).replace(/^找到了\s*/, "").replace(/^命中\s*/, "").replace(/\s*个账号\s*$/, "").trim();
    $("hit-count").textContent = raw ? `找到了 ${raw} 个账号` : "";
  }
}
/* v16.8：关键词搜到的账号数 + 过滤筛掉的账号数统计 */
function keywordHitCount() {
  return results.filter(r => !recordExpired(r) && (cfg.show_abnormal || r.supplier_ok) && keywordOkFor(r)).length;
}
function updateFilterStatus(prefix, shown) {
  const kw = keywordHitCount();
  const n = shown === undefined ? filtered().length : shown;
  const dropped = Math.max(0, kw - n);
  const base = prefix ? prefix + " · " : "";
  setStatus(`${base}关键词搜到 ${kw} 个` + (dropped > 0 ? ` · 过滤掉 ${dropped} 个` : ""), n);
}
let resultsCleared = false;
/* v17.9：是否已经搜过一次——空结果提示要区分「还没搜过」和「搜过了但没搜到」 */
let searchedOnce = false;
/* v17.9：上次搜完是 0 条（条件已恢复、但还没重新搜） */
let restoredEmpty = false;
function refreshSbCount() {
  const el = $("sb-count"); if (!el) return;
  const n = SHENBING_FIELDS.filter(([k]) =>
    ($("sb_"+k+"_min") && String($("sb_"+k+"_min").value||"").trim() !== "") ||
    ($("sb_"+k+"_max") && String($("sb_"+k+"_max").value||"").trim() !== "")).length;
  el.textContent = n ? ` · ${n}项` : "";
  el.style.display = n ? "" : "none";
}
function setQQLoginStatus(msg) { const el = $("qq-login-status"); if (el) el.textContent = msg; }
function isLoggedIn() { return !!(cfg && cfg.openid && cfg.token); }
function refreshQQLoginStatus() {
  // 已登录时也必须主动写入状态，否则 index.html 的默认文案会一直显示“尚未登录”
  if (isLoggedIn()) setQQLoginStatus("已登录（登录态仅保存在本机，不会显示）");
  else setQQLoginStatus("尚未登录，请点上方按钮登录自己的账号");
}
/* v18.1：登录态独立文件（getFilesDir()/login_state.json），覆盖安装后免重新扫码 */
function saveLoginStateFile() {
  if (!window.AndroidLogin || !window.AndroidLogin.saveLoginState) return;
  try {
    window.AndroidLogin.saveLoginState(JSON.stringify({
      openid:cfg.openid||"", token:cfg.token||"", appid:cfg.appid||"101478665", acct_type:cfg.acct_type||"qc"
    }));
  } catch(e) {}
}
function clearLoginStateFile() {
  try { if (window.AndroidLogin && window.AndroidLogin.clearLoginState) window.AndroidLogin.clearLoginState(); } catch(e) {}
}
function restoreLoginStateFromFile() {
  if (!window.AndroidLogin || !window.AndroidLogin.readLoginState) return false;
  let raw = "";
  try { raw = window.AndroidLogin.readLoginState() || ""; } catch(e) { return false; }
  if (!raw) return false;
  try {
    const d = JSON.parse(raw);
    if (d && d.openid && d.token && d.openid !== LEGACY_OPENID && d.token !== LEGACY_TOKEN) {
      const changed = (cfg.openid !== d.openid || cfg.token !== d.token);
      cfg.openid = d.openid; cfg.token = d.token;
      if (d.appid) cfg.appid = d.appid;
      if (d.acct_type) cfg.acct_type = d.acct_type;
      if (changed) { try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {} }
      return true;
    }
  } catch(e) {}
  return false;
}
/* v16.16：每次启动轻量探测登录态，失效时提示重新登录（网络异常不误判失效） */
let loginCheckBusy = false;
let loginCheckResult = "unchecked"; // unchecked / valid / invalid / unknown
function showLoginInvalidPrompt(reason) {
  cfg.openid = ""; cfg.token = "";
  clearLoginStateFile(); // 同步清除独立文件，避免下次启动又恢复失效登录态
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  loginCheckResult = "invalid";
  refreshQQLoginStatus();
  setQQLoginStatus("登录态已失效，请点上方按钮重新扫码登录");
  const body = $("login-tip-body");
  if (body) body.textContent = (reason || "检测发现本机登录态无效或已过期") + "，请重新扫码登录自己的账号。";
  const nm = $("notice-mask"); if (nm) nm.classList.remove("show");
  const m = $("login-tip-mask"); if (m) m.classList.add("show");
}
async function checkLoginValidOnStartup() {
  if (loginCheckBusy || controlGateOn) return;
  loginCheckBusy = true;
  try {
    if (!isLoggedIn()) { showLoginInvalidPrompt("本机没有登录态"); return; }
    try {
      await api("QueryRoleSummary", {gameID:GAMEID, pageSize:1, sSort:"sort_rank=desc"}, 12000);
      loginCheckResult = "valid";
      refreshQQLoginStatus();
    } catch(e) {
      const msg = String((e && e.message) || e || "");
      if (/登录态无效|登录|token|授权|openid|100030|100006|401|403|请先扫码/i.test(msg)) {
        showLoginInvalidPrompt(msg);
      } else {
        loginCheckResult = "unknown"; // 网络超时等不清除本地登录态
      }
    }
  } finally { loginCheckBusy = false; }
}
if ($("login-tip-x")) $("login-tip-x").onclick = () => $("login-tip-mask").classList.remove("show");
if ($("login-tip-later")) $("login-tip-later").onclick = () => $("login-tip-mask").classList.remove("show");
if ($("login-tip-go")) $("login-tip-go").onclick = () => {
  $("login-tip-mask").classList.remove("show");
  switchPage("settings");
  const card = $("btn-qq-login");
  if (card) card.scrollIntoView({block:"center", behavior:"smooth"});
  startQQLogin();
};
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.style.display = "block";
  clearTimeout(t._timer); t._timer = setTimeout(() => t.style.display = "none", 2200);
}
function copyText(text) {
  // 优先原生桥接（file:// 下最可靠），再退化为 execCommand
  try {
    if (window.AndroidUpdate && window.AndroidUpdate.copyText) {
      window.AndroidUpdate.copyText(text);
      return true;
    }
  } catch(e) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) return true;
  } catch(e) {}
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text); return true; }
  } catch(e) {}
  return false;
}
/* ---------- 云更新 ---------- */
let CUR_VERSION = {name: "18.6", code: 186};
/* ---------- 远程开关：后台可禁止/允许 App 打开（全局，断网用缓存放行） ---------- */
const CONTROL_SOURCES = [
  "https://gitee.com/wutongmeimei/shanhaisouhao/raw/master/control.json",
  "https://raw.githubusercontent.com/wuyuziyei/shanhaisouhao/main/control.json"
];
const CONTROL_CACHE_KEY = "wxs_control_cache";
let controlGateOn = false;   // 当前是否被禁用
const UPDATE_SOURCES = [
  {name: "Gitee", url: "https://gitee.com/wutongmeimei/shanhaisouhao/raw/master/version.json"},
  {name: "GitHub", url: "https://raw.githubusercontent.com/wuyuziyei/shanhaisouhao/main/version.json"}
];
let updatePhase = "idle";   // idle | fetching | downloading
let sourceIdx = 0;
let activeSource = null;
let updateForGate = false;  // 本次检查是否为「启动强更检查」（拦截式）
let gateVersion = null;     // 强更拦截时拿到的版本信息，供重试下载用
function updateStatus(msg) { const el=$("update-status"); if (el) el.textContent=msg; }
/* 强更拦截层：force 更新时显示，无法进入软件；下载完成安装后自动消失 */
function showForceGate(msg, pct, canRetry) {
  const g = $("force-gate"); if (!g) return;
  g.style.display = "flex";
  if (msg !== undefined) { const m=$("force-gate-msg"); if (m) m.textContent = msg; }
  const bar = $("force-bar"); if (bar && pct !== undefined) bar.style.width = Math.max(0,Math.min(100,pct)) + "%";
  const sub = $("force-gate-sub"); if (sub && pct !== undefined) sub.textContent = "正在下载 " + pct + "%…";
  const retry = $("force-retry"); if (retry) retry.style.display = canRetry ? "inline-block" : "none";
}
function hideForceGate() {
  const g = $("force-gate"); if (g) g.style.display = "none";
}
function forceDownload() {
  if (!gateVersion || !gateVersion.apkUrl) { showForceGate("安装包地址获取失败，请检查网络后重试", undefined, true); return; }
  let apkUrl = gateVersion.apkUrl;
  if (activeSource && activeSource.name === "GitHub" && /raw\.githubusercontent\.com/.test(apkUrl)) {
    apkUrl = apkUrl.replace(/^https:\/\/raw\.githubusercontent\.com\/[^\/]+\/[^\/]+\/main\//, "https://raw.githubusercontent.com/wuyuziyei/shanhaisouhao/main/");
  }
  updatePhase = "downloading";
  showForceGate("发现新版本 " + (gateVersion.versionName||gateVersion.versionCode) + "，必须更新后使用", 0, false);
  if (window.AndroidUpdate) window.AndroidUpdate.downloadApk(apkUrl, gateVersion.md5||"");
}
function updateBar(pct) { const el=$("update-bar"); if (el) el.style.width=(pct>=0?pct:0)+"%"; }
function tryFetchManifest(idx) {
  if (idx >= UPDATE_SOURCES.length) {
    updatePhase = "idle";
    updateStatus("所有更新源都不可用，请检查网络");
    toast("检查更新失败：所有源不可用");
    return;
  }
  sourceIdx = idx;
  const src = UPDATE_SOURCES[idx];
  updatePhase = "fetching";
  updateStatus("正在检查更新（"+src.name+"）…"); updateBar(0);
  window.AndroidUpdate.checkUpdate(src.url);
}
function checkUpdate() {
  if (!window.AndroidUpdate) { updateStatus("当前版本不支持云更新"); return; }
  updateForGate = false;
  tryFetchManifest(0);
}
/* 启动强更检查：检查期间可正常使用；一旦发现 force 更新立即拦截 */
function checkUpdateOnStart() {
  if (!window.AndroidUpdate || !window.AndroidUpdate.checkUpdate) return;
  updateForGate = true;
  tryFetchManifest(0);
}
function compareVersion(v) {
  const cur = CUR_VERSION.code;
  const vc = Number(v.versionCode||0);
  if (vc > cur) return true;
  const vs = String(v.versionName||"");
  return vs !== CUR_VERSION.name && vc === cur && vs.length > 0;
}
window.WXS_MANIFEST = function(text) {
  let v;
  try { v = JSON.parse(text); } catch(e) {
    if (updatePhase === "fetching") { tryFetchManifest(sourceIdx+1); } else { updateStatus("版本清单格式错误"); }
    return;
  }
  if (!v.versionCode && !v.versionName) {
    if (updatePhase === "fetching") { tryFetchManifest(sourceIdx+1); } else { updateStatus("版本清单缺少版本信息"); }
    return;
  }
  updatePhase = "idle";
  activeSource = UPDATE_SOURCES[sourceIdx];
  const force = v.force === true || v.force === "true" || Number(v.force) === 1;
  const hasNew = compareVersion(v);
  // 启动强更检查：只有「新版本 + force」才拦截，其余一律放行
  if (updateForGate) {
    if (!hasNew || !force) { updateForGate = false; return; }  // 已是最新或非强更 → 正常进入
    if (!v.apkUrl) { updateForGate = false; return; }          // 无下载地址 → 不拦截，避免卡死
    gateVersion = v;
    updateForGate = false;
    forceDownload();
    return;
  }
  if (!hasNew) { updateStatus("已是最新版本（"+CUR_VERSION.name+"）"); toast("已是最新版本"); return; }
  const lines = (v.changelog||"").split("\n").filter(Boolean).join("；");
  if (!force) {
    if (!window.confirm("发现新版本 "+(v.versionName||v.versionCode)+"\n"+(lines||"建议更新")+"\n\n是否立即下载安装？")) {
      updateStatus("已发现新版本 "+(v.versionName||v.versionCode)+"（未安装）"); return;
    }
  } else {
    updateStatus("发现强制更新 "+v.versionName+"（必须更新）");
    toast("发现强制更新，正在下载…");
  }
  if (!v.apkUrl) { updateStatus("版本清单缺少安装包地址"); return; }
  // 若备用源(GitHub)的清单给的是主源(Gitee)地址，按当前源改写域名，保证用能连通的源下载
  let apkUrl = v.apkUrl;
  if (activeSource && activeSource.name === "GitHub" && /raw\.githubusercontent\.com/.test(apkUrl)) {
    apkUrl = apkUrl.replace(/^https:\/\/raw\.githubusercontent\.com\/[^\/]+\/[^\/]+\/main\//, "https://raw.githubusercontent.com/wuyuziyei/shanhaisouhao/main/");
  }
  updatePhase = "downloading";
  updateStatus("正在下载新版本（"+activeSource.name+"）…"); updateBar(0);
  if (window.AndroidUpdate) window.AndroidUpdate.downloadApk(apkUrl, v.md5||"");
};
window.WXS_UPDATE_PROGRESS = function(pct) {
  updateBar(pct);
  updateStatus("正在下载新版本… "+pct+"%");
  if (updatePhase === "downloading" && $("force-gate") && $("force-gate").style.display === "flex") {
    const bar = $("force-bar"); if (bar) bar.style.width = Math.max(0,Math.min(100,pct)) + "%";
    const sub = $("force-gate-sub"); if (sub) sub.textContent = "正在下载 " + pct + "%…";
  }
};
window.WXS_UPDATE_FAIL = function(msg) {
  if (updatePhase === "fetching") {
    // 主源拉取失败，自动切下一个源
    updateStatus("主源不可用，尝试备用源…");
    tryFetchManifest(sourceIdx+1);
    return;
  }
  updatePhase = "idle";
  updateBar(0);
  // 强更下载失败：留在拦截层，显示重试按钮，不让进入
  if (gateVersion && $("force-gate") && $("force-gate").style.display === "flex") {
    showForceGate("下载失败：" + msg + "\n请检查网络后重试", undefined, true);
    return;
  }
  updateStatus("更新失败："+msg);
  toast("更新失败："+msg);
};

/* ---------- 云公告：主备源拉取 + 已读记录 + 启动弹窗 + 关于页常驻 ---------- */
const NOTICE_SOURCES = [
  {name:"Gitee", url:"https://gitee.com/wutongmeimei/shanhaisouhao/raw/master/notice.json"},
  {name:"GitHub", url:"https://raw.githubusercontent.com/wuyuziyei/shanhaisouhao/main/notice.json"}
];
const NOTICE_READ_KEY = "wxs_notice_read";
const NOTICE_CACHE_KEY = "wxs_notice_cache";
let noticeData = null;
let noticeSrcIdx = 0;
let noticeManual = false;          // 用户主动点「刷新公告」
let noticeMarkReadOnClose = false; // 启动弹窗关闭时标记已读

function noticeReadIds(){
  try { const a=JSON.parse(localStorage.getItem(NOTICE_READ_KEY)||"[]"); return Array.isArray(a)?a:[]; }
  catch(e){ return []; }
}
function markNoticeRead(id){
  const ids=noticeReadIds();
  if(ids.indexOf(id)<0){ ids.push(id); try{ localStorage.setItem(NOTICE_READ_KEY, JSON.stringify(ids)); }catch(e){} }
}
function markAllNoticeRead(){
  const ids=noticeReadIds();
  (noticeData&&noticeData.notices||[]).forEach(n=>{ if(ids.indexOf(n.id)<0) ids.push(n.id); });
  try{ localStorage.setItem(NOTICE_READ_KEY, JSON.stringify(ids)); }catch(e){}
  updateNoticeUI();
}
function unreadNotices(){
  if(!noticeData||!Array.isArray(noticeData.notices)) return [];
  const ids=noticeReadIds();
  return noticeData.notices.filter(n=>ids.indexOf(n.id)<0);
}
function noticeSorted(list){
  return list.slice().sort((a,b)=> (b.pin?1:0)-(a.pin?1:0) || String(b.date||"").localeCompare(String(a.date||"")));
}
function updateNoticeUI(){
  const sum=$("notice-summary");
  if(sum){
    if(noticeData&&Array.isArray(noticeData.notices)&&noticeData.notices.length){
      const top=noticeSorted(noticeData.notices)[0];
      const n=unreadNotices().length;
      sum.innerHTML='<span class="notice-tag">'+(esc(top.tag||"公告"))+'</span> '+esc(top.date||"")+' · '+esc(top.title||"")+(n?' <span class="notice-new">'+n+' 条未读</span>':'');
    } else sum.textContent="暂无公告";
  }
  const badge=$("notice-badge");
  if(badge){
    const n=unreadNotices().length;
    badge.textContent=n>0?String(n):"";
    badge.style.display=n>0?"inline-block":"none";
  }
  renderNoticeList($("notice-list"), noticeData&&noticeData.notices||[]);
}
function renderNoticeList(box, list){
  if(!box) return;
  if(!list.length){ box.innerHTML='<div class="notice-empty">暂无公告</div>'; return; }
  const ids=noticeReadIds();
  box.innerHTML=noticeSorted(list).map(n=>{
    const unread=ids.indexOf(n.id)<0;
    return '<div class="notice-item'+(unread?' unread':'')+'">'+
      '<div class="notice-item-h"><span class="notice-tag">'+(esc(n.tag||"公告"))+'</span>'+
      '<span class="notice-date">'+esc(n.date||"")+'</span>'+(unread?'<span class="notice-new">未读</span>':'')+'</div>'+
      '<div class="notice-item-title">'+esc(n.title||"")+'</div>'+
      '<div class="notice-item-body">'+esc(n.body||"").replace(/\n/g,"<br>")+'</div></div>';
  }).join("");
}
/* v16.16：云端可配置 showEveryLaunch 与 popupTitle/popupBody，每次启动显示云端公告内容 */
function noticeShowEveryLaunch(){ return !!(noticeData && noticeData.showEveryLaunch === true); }
function noticePopupContent(){
  if(noticeData && String(noticeData.popupBody||"").trim()){
    return [{id:"popup", tag:"公告", date:noticeData.updated||"", title:noticeData.popupTitle||"公告", body:noticeData.popupBody}];
  }
  const list=noticeData&&Array.isArray(noticeData.notices)?noticeSorted(noticeData.notices):[];
  return list.slice(0,1);
}
function openNoticeModal(markReadOnClose, showAll){
  const m=$("notice-mask"); if(!m) return;
  if($("login-tip-mask") && $("login-tip-mask").classList.contains("show")) return; // 登录失效提示优先
  noticeMarkReadOnClose=!!markReadOnClose;
  const list=markReadOnClose?unreadNotices()
    : (!showAll && noticeShowEveryLaunch() ? noticePopupContent() : (noticeData&&noticeData.notices||[]));
  renderNoticeList($("notice-popup-list"), list);
  m.classList.add("show");
}
function closeNoticeModal(){
  const m=$("notice-mask"); if(!m) return;
  m.classList.remove("show");
  if(noticeMarkReadOnClose){ markAllNoticeRead(); noticeMarkReadOnClose=false; }
}
function loadNoticeCache(){
  try{
    const c=JSON.parse(localStorage.getItem(NOTICE_CACHE_KEY)||"null");
    if(c&&Array.isArray(c.notices)){
      noticeData=c;
      if (c.regressServers) setRegressServers(c.regressServers);
      else { try { const rv=JSON.parse(localStorage.getItem("wxs_regress")||"null"); if(rv) setRegressServers(rv); } catch(e){} }
      updateNoticeUI(); return true;
    }
  }catch(e){}
  return false;
}
function fetchNotice(idx){
  if(idx>=NOTICE_SOURCES.length){
    if(noticeManual){ toast("公告获取失败，请检查网络"); noticeManual=false; }
    return;
  }
  noticeSrcIdx=idx;
  if(!window.AndroidUpdate||!window.AndroidUpdate.fetchNotice){ loadNoticeCache(); return; }
  window.AndroidUpdate.fetchNotice(NOTICE_SOURCES[idx].url);
}
window.WXS_NOTICE=function(text){
  let data;
  try{ data=JSON.parse(text); }catch(e){ fetchNotice(noticeSrcIdx+1); return; }
  if(!data||!Array.isArray(data.notices)){ fetchNotice(noticeSrcIdx+1); return; }
  noticeData=data;
  if (data.regressServers) {
    setRegressServers(data.regressServers);
    try{ localStorage.setItem("wxs_regress", JSON.stringify(data.regressServers)); }catch(e){}
    renderResults();
  }
  try{ localStorage.setItem(NOTICE_CACHE_KEY, JSON.stringify(data)); }catch(e){}
  updateNoticeUI();
  const mask=$("notice-mask");
  if(noticeManual){ noticeManual=false; openNoticeModal(false, true); }
  else if(noticeShowEveryLaunch()){
    if(mask && mask.classList.contains("show")) renderNoticeList($("notice-popup-list"), noticePopupContent());
    else setTimeout(()=>openNoticeModal(false), 400);
  }
  else if(unreadNotices().length){ setTimeout(()=>openNoticeModal(true), 400); }
};
window.WXS_NOTICE_FAIL=function(msg){ fetchNotice(noticeSrcIdx+1); };
function checkNoticeOnStartup(){
  const hasCache=loadNoticeCache();
  if(hasCache && noticeShowEveryLaunch()){
    setTimeout(()=>{
      const mask=$("notice-mask");
      if(mask && !mask.classList.contains("show")) openNoticeModal(false);
    }, 400);
  }
  fetchNotice(0);
}
let noticeOnboarded = false;
function afterOnboarding(){
  // 开屏与首次条款都结束后触发，只触发一次；首次先看教程，看完再拉公告，避免弹窗叠加
  if(noticeOnboarded) return;
  noticeOnboarded = true;
  setTimeout(() => {
    if (!tutorialSeen()) openTutorial(() => checkNoticeOnStartup());
    else checkNoticeOnStartup();
  }, 300);
}
if($("btn-view-notice")) $("btn-view-notice").onclick = () => { if(!noticeData) fetchNotice(0); openNoticeModal(false, true); };
if($("btn-refresh-notice")) $("btn-refresh-notice").onclick = () => { noticeManual=true; fetchNotice(0); };
if($("notice-x")) $("notice-x").onclick = closeNoticeModal;
if($("notice-ok")) $("notice-ok").onclick = closeNoticeModal;
if($("notice-mask")) $("notice-mask").addEventListener("click", e => { if(e.target===$("notice-mask")) closeNoticeModal(); });

/* ---------- 新手教程 ---------- */
const TUTORIAL_KEY = "wxs_tutorial_seen_v18"; // v18.1 全新教程，老用户也会看到一次
const TUTORIAL_STEPS = [
  {emoji:"👋", title:"欢迎来到山海一点通 v18.1", page:"catalog", goLabel:"去图鉴看看 →",
   body:"这是一款帮你按条件<b>挑账号</b>的工具：在图鉴里选想要的宠物、侍从、外观或情绪，再到搜索页筛出在售账号，不用一个个翻。<br><br>本版<b>界面排版全面重做</b>，新增三套主题、登录态独立文件与精简扫码悬浮窗；账号数据存在本机「本地库」，搜索秒出结果。<br><br>全程只读公开在售信息，<b>不显示角色名</b>，保护原号主隐私。"},
  {emoji:"🎨", title:"四个页面与界面主题", page:"settings", goLabel:"去设置换主题 →",
   body:"底部导航共四页：<b>图鉴</b>（选关键词）、<b>搜索</b>（设条件看结果）、<b>收藏</b>（回看心仪账号）、<b>设置</b>（登录 / 主题 / 更新 / 公告）。<br><br>设置页「界面主题」可在<b>森屿 / 樱花 / 数据台 / 经典</b>四套里切换，默认森屿；觉得特效晃眼可开启「屏蔽特效」，卡片会降级为清爽纯色。"},
  {emoji:"🔐", title:"扫码登录，更新不用重登", page:"settings", goLabel:"去设置页登录 →",
   body:"打开 <b>设置 → QQ扫码登录</b>，悬浮窗<b>不再显示大二维码</b>，只保留「等待扫码 | 存图 | 刷新 | 关闭」状态条，二维码在后台保持不刷新。<br><br>点「<b>存图</b>」把二维码保存到相册，再用手机 QQ → 扫一扫 → 相册选图 → 确认登录，成功后自动回到 App。<br><br>登录态写入<b>独立文件 login_state.json</b>，覆盖安装/更新版本自动恢复，无需每次重扫；仅在失效时才提示重新登录。"},
  {emoji:"☑️", title:"图鉴选词与年份档位", page:"catalog", goLabel:"去图鉴选关键词 →",
   body:"图鉴支持<b>宠物 / 异兽 / 服装 / 武器 / 物品 / 情绪 / 称号 / 头像框</b>，分类内可搜名字、切年份档位（八万年 / 五万年 / 三万年…）与子分类（服装含「高定」三套男女装多选）。<br><br>点条目加入关键词：<b>★ 必须有</b>是硬性条件，<b>☆ 选有</b>是加分项；红 × 可一键清空输入。<br><br>带年份的关键词<b>严格同档匹配</b>：搜「八万年·狴犴」只出八万年，不会混进千年；不带年份的「狴犴」才跨年份匹配。"},
  {emoji:"⚡", title:"先搜关键词，再点「过滤」", page:"search", goLabel:"去搜索页 →",
   body:"「去选择搜号关键词 →」下方就是<b>开始搜索</b>，默认<b>本地快速搜索</b>：先秒出本地结果，后台再同步新上架 / 改价 / 状态变化的账号，1 分钟内重复搜索直接复用。<br><br>改过关键词或筛选条件后，点「<b>过滤</b>」统一生效（不逐项实时重算，避免卡顿），并按新关键词重算命中；想重来可点结果标题旁的「<b>清空搜索结果</b>」。<br><br>状态栏会显示「<b>关键词搜到 N 个 · 过滤掉 M 个</b>」，右侧显示「找到了 N 个账号」。"},
  {emoji:"🎛", title:"三层筛选：常规 / 人物 / 宠物", page:"search", goLabel:"去设置筛选 →",
   body:"<b>常规筛选</b>：阶段、平台、区服（可搜微信/QQ 合区并一键选整组）、战力、价格、神兽数量、情绪数量、神兵四件（轩辕剑/神农鼎/祝融火/蚩尤旗各自独立 ≥ / ≤）、元素灵韵等级、屏蔽回归服。<br><br><b>人物属性筛选</b> 53 项、<b>宠物属性筛选</b> 8 组（大荒/主元素·攻击与防御穿透、近远程伤害、暴击伤害、属性转化率）都点「应用筛选」生效。所有区间都写明「<b>≥下限 / ≤上限</b>」，下限不能大于或等于上限。<br><br>宠物属性筛选还可指定强宠 / 进化宠 / 神兽，须全部拥有且逐只达标，并同步勾选图鉴对应档位。"},
  {emoji:"📋", title:"看懂结果卡片与特效", page:"search", goLabel:"查看搜索结果 →",
   body:"卡片顶部是<b>区服 + 回归服/可还价价签 + 神兽 N只 + 价格</b>；标签区显示阶段、全红/全橙装备与神兽名。<br><br><b>战力 ≥18w 的账号</b>：「公示期」蓝色炫光、「购买期」红色炫光，「全橙装备」金色流光、「全红装备」红色炫彩；另有高战、三档年份宠物数量（八万/五万/三万）、元素庇护、黑金折后价、钻蓝情绪、四彩灵蕴等特效。<br><br>点情绪可展开称号，点灵蕴看 6 槽等级；收藏后的卡片与搜到时完全一致。"},
  {emoji:"🔎", title:"官方信息与宠物数值面板", page:"search", goLabel:"打开结果卡片 →",
   body:"卡片底部「官方信息」有<b>属性 / 背包 / 宠物 / 外观 / 称号 / 头像框</b>六个入口，内容与官方详情一致。<br><br>在「宠物」里点任意<b>宠物血脉 / 骑宠 / 侍从</b>即可展开数值面板：血脉直接复用对应骑宠数值；170 项属性全中文，百分比统一两位小数（如近程伤害增加 17.90、属性转化率 5.00）。<br><br>「攻击 / 防御穿透」按数值自动分为<b>大荒属性（最高）</b>、<b>主元素属性（第二高）</b>、<b>其他元素属性</b>；「外观」页还能看宠物饰品与幻宠收集进度。"},
  {emoji:"🗂", title:"收藏、云公告与数据维护", page:"settings", goLabel:"打开设置 →",
   body:"<b>收藏</b>页随时回看或取消收藏；卡片「官方详情 ↗」在应用内打开官网详情页，共享登录态免扫码。<br><br><b>云公告</b>每次启动显示云端内容（云端可开关是否每次弹），设置页可看全部历史公告；启动还会检查更新与登录态。<br><br>设置页可调并发 / 折价基数 / 屏蔽特效，提供「清空搜索缓存」「清空本地数据库」「更新数据库（全量获取）」；在售账号到下架时间会自动隐藏。"},
  {emoji:"✅", title:"开始挑号吧", page:"catalog", goLabel:"去图鉴开始 →",
   body:"上手路线：<b>① 设置页扫码登录 → ② 图鉴勾选想要的关键词 → ③ 开始搜索 → ④ 按需要设筛选并点「过滤」 → ⑤ 看卡片特效与官方信息 → ⑥ 收藏心仪账号</b>。<br><br>本教程可随时在 <b>设置 → 查看新手教程</b> 重看；遇到问题或想提建议，欢迎到设置页加交流群（一群～五群可一键复制）反馈。"}
];
let tutorialIdx = 0;
function tutorialSeen() { try { return localStorage.getItem(TUTORIAL_KEY) === "1"; } catch(e) { return false; } }
function markTutorialSeen() { try { localStorage.setItem(TUTORIAL_KEY, "1"); } catch(e) {} }
function renderTutorial() {
  const s = TUTORIAL_STEPS[tutorialIdx];
  const ill = $("tutorial-illustration"), step = $("tutorial-step"), title = $("tutorial-title"),
        body = $("tutorial-body"), dots = $("tutorial-dots"), prev = $("tutorial-prev"), next = $("tutorial-next");
  if (!ill || !title) return;
  ill.textContent = s.emoji;
  step.textContent = "第 " + (tutorialIdx + 1) + " / " + TUTORIAL_STEPS.length + " 步";
  title.textContent = s.title;
  body.innerHTML = s.body;
  dots.innerHTML = TUTORIAL_STEPS.map((_, i) => '<i class="' + (i === tutorialIdx ? "on" : "") + '"></i>').join("");
  prev.style.visibility = tutorialIdx === 0 ? "hidden" : "visible";
  next.textContent = tutorialIdx === TUTORIAL_STEPS.length - 1 ? "开始使用" : "下一步";
  const go = $("tutorial-go");
  if (go) {
    if (s.page) { go.style.display = "inline-block"; go.textContent = s.goLabel || "前往对应页面 →"; go.dataset.page = s.page; }
    else { go.style.display = "none"; go.dataset.page = ""; }
  }
}
function openTutorial(onClose) {
  tutorialIdx = 0;
  tutorialOnClose = onClose || null;
  renderTutorial();
  const m = $("tutorial-mask"); if (m) m.classList.add("show");
}
let tutorialOnClose = null;
function closeTutorial() {
  const m = $("tutorial-mask"); if (!m) return;
  m.classList.remove("show");
  markTutorialSeen();
  if (tutorialOnClose) { const cb = tutorialOnClose; tutorialOnClose = null; cb(); }
}
function initTutorial() {
  const prev = $("tutorial-prev"), next = $("tutorial-next"), skip = $("tutorial-skip");
  if (prev) prev.onclick = () => { if (tutorialIdx > 0) { tutorialIdx--; renderTutorial(); } };
  if (next) next.onclick = () => {
    if (tutorialIdx < TUTORIAL_STEPS.length - 1) { tutorialIdx++; renderTutorial(); }
    else closeTutorial();
  };
  if (skip) skip.onclick = closeTutorial;
  const m = $("tutorial-mask");
  if (m) m.addEventListener("click", e => { if (e.target === m) closeTutorial(); });
  if ($("btn-open-tutorial")) $("btn-open-tutorial").onclick = () => openTutorial(null);
  const go = $("tutorial-go");
  if (go) go.onclick = () => {
    const pg = go.dataset.page;
    closeTutorial();
    if (pg && typeof switchPage === "function") switchPage(pg);
  };
}

function notifyStart(text) {
  if (window.AndroidNotify) window.AndroidNotify.start("搜索进度", text);
}
function notifyUpdate(text, progress, max) {
  if (window.AndroidNotify) window.AndroidNotify.update("搜索进度", text, progress || 0, max === 0 ? 0 : (max || 100));
}
function notifyStop() {
  if (window.AndroidNotify) window.AndroidNotify.stop();
}
function searchCacheHasNative() {
  const n = window.AndroidUpdate;
  return !!(n && n.searchCacheLen && n.searchCacheRead && n.searchCacheSaveStart && n.searchCacheSaveChunk && n.searchCacheSaveEnd);
}
function stripResultForCache(r) {
  // 结果卡片/筛选不再用到 clothes（命中标签 matched 已算好），去掉可把缓存体积压到约 1/3
  if (!r || !r.clothes) return r;
  const c = Object.assign({}, r);
  delete c.clothes;
  delete c.dinfo;   // 官方扩展详情（背包/宠物/外观/称号/头像框）体积大，弹窗时从本地库按 SN 取
  return c;
}
function saveResultCache() {
  /* v17.9：搜完 0 条也保留关键词/筛选条件，否则重启后关键词全丢 */
  if (!results.length && !(searchedOnce && !resultsCleared)) { clearResultCache(false); return; }
  const cache = {
    ts: Date.now(), sv: 2,
    results: results.map(stripResultForCache),
    status: $("status").textContent, hits: $("hit-count").textContent,
    keywords: keywords.slice(), optional: optional.slice(), mode: mode,
    kwKinds: Object.assign({}, kwKinds),
    sort: $("sort").value, sortDir: sortDir,
    filters: {stage:$("stage").value, pc:$("pc").value, zone:$("zone").value, pmin:$("pmin").value, pmax:$("pmax").value, priceMin:$("priceMin").value, priceMax:$("priceMax").value, emoGt:($("emoGt")?$("emoGt").value:""), lyMin:($("lyMin")?$("lyMin").value:""), lyMax:($("lyMax")?$("lyMax").value:""), godMin:($("godMin")?$("godMin").value:""), godMax:($("godMax")?$("godMax").value:""), ...Object.fromEntries(SHENBING_FIELDS.flatMap(([k])=>[[ "sb_"+k+"_min", $("sb_"+k+"_min")?$("sb_"+k+"_min").value:"" ],[ "sb_"+k+"_max", $("sb_"+k+"_max")?$("sb_"+k+"_max").value:"" ]])), zhaixing1:(($("zhaixing1")&&$("zhaixing1").checked)?1:0), hideRegress:(($("hide-regress")&&$("hide-regress").checked)?1:0), attrConds:getAttrConds(), petAttrConds:getPetAttrConds(), petAttrTargets:getPetAttrTargets()}
  };
  let text;
  try { text = JSON.stringify(cache); } catch(e) { console.log("result cache stringify failed: "+e.message); return; }
  // 优先写入应用私有文件（不受 localStorage 5MB 限制，可保存完整结果）
  if (searchCacheHasNative()) {
    try {
      const n = window.AndroidUpdate, CH = 400000;
      n.searchCacheSaveStart();
      if (!text.length) n.searchCacheSaveChunk("");
      for (let i = 0; i < text.length; i += CH) n.searchCacheSaveChunk(text.slice(i, i + CH));
      if (n.searchCacheSaveEnd()) {
        try { localStorage.removeItem(RESULT_CACHE_KEY); } catch(e2) {}
        return;
      }
    } catch(e) { console.log("native result cache save failed: "+e.message); }
  }
  try {
    localStorage.setItem(RESULT_CACHE_KEY, text);
  } catch(e) {
    try { cache.results = cache.results.slice(0, 300); localStorage.setItem(RESULT_CACHE_KEY, JSON.stringify(cache)); }
    catch(e2) { console.log("result cache failed: "+e2.message); }
  }
}
function readSearchCacheRaw() {
  if (searchCacheHasNative()) {
    try {
      const n = window.AndroidUpdate, len = Number(n.searchCacheLen() || 0), CH = 400000, parts = [];
      for (let off = 0; off < len; off += CH) parts.push(String(n.searchCacheRead(off, CH) || ""));
      const txt = parts.join("");
      if (txt) return txt;
    } catch(e) { console.log("native result cache read failed: "+e.message); }
  }
  try { return localStorage.getItem(RESULT_CACHE_KEY) || ""; } catch(e) { return ""; }
}
function restoreResultCache() {
  const raw = readSearchCacheRaw();
  if (!raw) return;
  try {
    const c = JSON.parse(raw);
    if (!c || !Array.isArray(c.results)) return;
    results = c.results; searchedOnce = true; restoredEmpty = !c.results.length;
    keywords = c.keywords || [];
    optional = c.optional || [];
    if (c.kwKinds && typeof c.kwKinds === "object") { kwKinds = Object.assign({}, c.kwKinds); saveKwKinds(); }
    // 匹配模式由设置页 cfg.matchMode 决定，不从结果缓存恢复
    renderChips();
    // 旧缓存（sv<2）的 sort 是旧默认「命中数量」，升级后统一改为新默认「价格」
    if (c.sort && Number(c.sv || 0) >= 2) $("sort").value = c.sort;
    else if ($("sort").querySelector('option[value="price"]')) $("sort").value = "price";
    sortDir = c.sortDir || "desc";
    $("sort-dir").textContent = sortDir === "desc" ? "↓" : "↑";
    const f = c.filters || {};
    ["stage","pc","zone","pmin","pmax","priceMin","priceMax","emoGt","lyMin","lyMax","godMin","godMax","sb_xy_min","sb_xy_max","sb_sn_min","sb_sn_max","sb_zr_min","sb_zr_max","sb_cy_min","sb_cy_max"].forEach(id => { if (f[id] !== undefined) $(id).value = f[id]; });
    if ($("zhaixing1")) $("zhaixing1").checked = Number(f.zhaixing1||0) === 1;
    if ($("hide-regress")) $("hide-regress").checked = Number(f.hideRegress||0) === 1;
    if (Array.isArray(f.attrConds)) { cfg.attrConds = f.attrConds; try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e2) {} renderAttrConds(); }
    if (Array.isArray(f.petAttrConds)) { cfg.petAttrConds = f.petAttrConds; try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e2) {} renderPetAttrConds(); }
    if (Array.isArray(f.petAttrTargets)) { cfg.petAttrTargets = f.petAttrTargets; try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e2) {} renderPetAttrTargets(); }
    // 兼容旧缓存：把「区号·安卓/ iOS·渠道」转成「区号·渠道」
    if ($("zone") && $("zone").value !== "all") {
      const zs = $("zone").value.split("|").map(zoneKeyOf);
      $("zone").value = zs.length ? zs.join("|") : "all";
    }
    refreshPcUI(); refreshZoneUI(); refreshSbCount();
    const rawStatus = c.status || `已恢复 ${results.length} 条结果`;
    const oldHit = rawStatus.match(/^(.*?)\s*·\s*(?:命中|找到了)\s*(\d+)/);
    setStatus(oldHit ? oldHit[1] : rawStatus, c.hits || (oldHit ? oldHit[2] : results.length));
    if (results.length && /完成|云端数据/.test(rawStatus)) {
      const base = (oldHit ? oldHit[1] : "完成").split(" · 关键词搜到")[0];
      updateFilterStatus(base);
    }
    $("bar").style.width = "100%";
    // 图鉴在 restore 之后才挂到 catalog 全局，等当前初始化栈跑完再渲染
    setTimeout(() => { try { renderResults(); } catch(e) {} toast(results.length ? ("已恢复上次搜索结果（" + results.length + " 条）") : "已恢复上次的搜索条件，点「开始搜索」重新搜一次"); }, 0);
  } catch(e) {
    try { localStorage.removeItem(RESULT_CACHE_KEY); } catch(e2) {}
  }
}
function clearResultCache(clearUI) {
  try { localStorage.removeItem(RESULT_CACHE_KEY); } catch(e) {}
  try { if (searchCacheHasNative() && window.AndroidUpdate.searchCacheClear) window.AndroidUpdate.searchCacheClear(); } catch(e) {}
  if (clearUI) {
    results = [];
    setStatus("就绪", "");
    $("bar").style.width = "0%";
    renderResults();
  }
}

/* ---------- 本地账号库（v10.0）：账号详情保存在本机，搜索只查本地 ----------
 * 每条记录 = 一个账号 SN 的完整详情（宠物/外观/情绪/灵蕴/勾玉/价格/下架时间等）
 * 每次搜索：拉当前列表（轻量）→ 与本地库比对 → 只给
 *   ① 本地没有的新号 ② 公示期(300) ③ 详情超过 24 小时 ④ 列表价格变了
 * 的账号补拉详情；其余直接用本地记录。掉出列表连续 2 次 → 判定已下架。 */
const LOCAL_DB_VER = 1;
const LOCAL_DB_TTL = 24 * 3600 * 1000;
const LOCAL_DB_GONE_MISS = 2;
const LOCAL_DB_PRUNE_MS = 7 * 24 * 3600 * 1000;
const LOCAL_DB_LS_KEY = "wxs_local_db_v1";
const localDB = {
  map: new Map(), failed: new Map(), loaded: false, loading: null, lastFullSync: 0, lastSavedAt: 0, dirty: false
};
let localDbSaveChain = Promise.resolve();
function localDbHasNative() {
  const n = window.AndroidUpdate;
  return !!(n && n.localDbLen && n.localDbRead && n.localDbSaveStart && n.localDbSaveChunk && n.localDbSaveEnd);
}
async function loadLocalDB() {
  if (localDB.loaded) return localDB.map;
  if (localDB.loading) return localDB.loading;
  localDB.loading = (async () => {
    try {
      let text = "";
      if (localDbHasNative()) {
        const n = window.AndroidUpdate;
        if (n.localDbReadAllStart && n.localDbReadAllChunk) {
          // 流式分块读取（v13.4）：整库 45MB+，避免 Java 堆 OOM 读不出来
          n.localDbReadAllStart();
          const parts = [];
          for (let i = 0; i < 5000; i++) {
            const s = String(n.localDbReadAllChunk() || "");
            if (!s) break;
            parts.push(s);
          }
          text = parts.join("");
        } else {
          const len = Number(n.localDbLen() || 0), CH = 400000, parts = [];
          for (let off = 0; off < len; off += CH) parts.push(String(n.localDbRead(off, CH) || ""));
          text = parts.join("");
        }
      } else {
        text = localStorage.getItem(LOCAL_DB_LS_KEY) || "";
      }
      if (text) {
        const d = JSON.parse(text);
        if (d && Array.isArray(d.records)) {
          d.records.forEach(r => { if (r && r.sn) localDB.map.set(String(r.sn), r); });
          if (Array.isArray(d.failed)) d.failed.forEach(f => { if (f && f.sn) localDB.failed.set(String(f.sn), f); });
          localDB.lastFullSync = Number(d.lastFullSync || 0);
          localDB.lastSavedAt = Number(d.savedAt || 0);
        }
      }
    } catch(e) {
      console.log("local db load failed: " + e.message);
      localDB.map = new Map();
    }
    localDB.loaded = true;
    return localDB.map;
  })();
  try { return await localDB.loading; } finally { localDB.loading = null; }
}
function saveLocalDB() {
  const run = async () => {
    if (!localDB.loaded) return false;
    const text = JSON.stringify({v:LOCAL_DB_VER, savedAt:Date.now(), lastFullSync:localDB.lastFullSync, records:[...localDB.map.values()], failed:[...localDB.failed.values()]});
    try {
      if (localDbHasNative()) {
        const n = window.AndroidUpdate, CH = 400000;
        n.localDbSaveStart();
        if (!text.length) n.localDbSaveChunk("");
        for (let i = 0; i < text.length; i += CH) n.localDbSaveChunk(text.slice(i, i + CH));
        const ok = !!n.localDbSaveEnd();
        if (ok) { localDB.lastSavedAt = Date.now(); localDB.dirty = false; }
        return ok;
      }
      localStorage.setItem(LOCAL_DB_LS_KEY, text);
      localDB.lastSavedAt = Date.now(); localDB.dirty = false;
      return true;
    } catch(e) {
      console.log("local db save failed: " + e.message);
      return false;
    }
  };
  localDbSaveChain = localDbSaveChain.catch(() => {}).then(run);
  return localDbSaveChain;
}
async function clearLocalDB() {
  try { await localDbSaveChain.catch(() => {}); } catch(e) {}
  localDB.map = new Map();
  localDB.failed = new Map();
  localDB.lastFullSync = 0; localDB.lastSavedAt = 0; localDB.dirty = false;
  try {
    if (localDbHasNative() && window.AndroidUpdate.localDbClear) window.AndroidUpdate.localDbClear();
    else localStorage.removeItem(LOCAL_DB_LS_KEY);
  } catch(e) {}
  updateLocalDBInfo();
}
function fmtDbTime(ts) {
  if (!ts) return "从未";
  const d = new Date(Number(ts)), p = n => String(n).padStart(2, "0");
  return `${d.getMonth()+1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function updateRetryBtn() {
  const btn = $("btn-retry-failed"); if (!btn) return;
  const n = localDB.failed.size;
  btn.style.display = n ? "" : "none";
  btn.textContent = `失败重试（${n}）`;
}
function updateLocalDBInfo() {
  updateRetryBtn();
  const el = $("local-db-info"); if (!el) return;
  let gone = 0; localDB.map.forEach(r => { if (r && r._gone) gone++; });
  const pend = localDB.failed.size;
  el.textContent = `本地库：${localDB.map.size} 个账号` + (gone ? `（已下架 ${gone}）` : "") + (pend ? ` · 待重试 ${pend}` : "") + ` · 上次全量同步 ${fmtDbTime(localDB.lastFullSync)} · 详情有效期 24 小时` + (localDB.map.size < LOCAL_DB_AUTO_FULL_MIN ? ` · 不足 ${LOCAL_DB_AUTO_FULL_MIN} 将在搜索时自动补全` : "");
}
/* 存活判断：已标记下架 / 在售到期 / 公示结束 → 不再显示 */
function recordExpired(r, now) {
  if (!r || r._gone) return true;
  const t = now || Date.now();
  const p = r.publish_till ? new Date(r.publish_till).getTime() : NaN;
  const a = r.announce_till ? new Date(r.announce_till).getTime() : NaN;
  if (Number(r.status) === 300) {
    const end = (isFinite(a) && a > 0) ? a : p;
    if (isFinite(end) && end > 0 && end <= t) return true;
  } else {
    if (isFinite(p) && p > 0 && p <= t) return true;
  }
  return false;
}
function splitKws(s) { return s.split(/[\s,，、;；]+/).map(x => x.trim()).filter(Boolean); }
function cmpList(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}
function gradeSortKey(g) {
  g = String(g || "");
  if (g === "未分级" || g === "未分类") return [9, 0, g];
  let m = g.match(/^(\d+)品$/);
  if (m) return [0, parseInt(m[1], 10), g];
  m = g.match(/^(\d+)色$/);
  if (m) return [1, parseInt(m[1], 10), g];
  const yearOrder = {"幼年":-1,"普通":0,"五十年":1,"百年":2,"千年":3,"近古":4,"元古":5,"冥古":6,
    "万年":7,"三万年":8,"四万年":9,"五万年":10,"八万年":11,"神兽":12};
  if (Object.prototype.hasOwnProperty.call(yearOrder, g)) return [2, yearOrder[g], g];
  const zheOrder = {"摘星者（双甲）":0,"分海者（甲）":1,"观山者（乙）":2};
  if (Object.prototype.hasOwnProperty.call(zheOrder, g)) return [3, zheOrder[g], g];
  if (g.endsWith("者")) return [3, 0, g];
  return [8, 0, g];
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("无法加载 " + src));
    document.head.appendChild(s);
  });
}

/* ---------- MD5 (sign) ---------- */
function md5(str) {
  function add(x,y){ return (x + y) | 0; }
  function rol(x,n){ return (x << n) | (x >>> (32 - n)); }
  function cmn(q,a,b,x,s,t){ return add(rol(add(add(a,q),add(x,t)), s), b); }
  function ff(a,b,c,d,x,s,t){ return cmn((b & c) | (~b & d), a, b, x, s, t); }
  function gg(a,b,c,d,x,s,t){ return cmn((b & d) | (c & ~d), a, b, x, s, t); }
  function hh(a,b,c,d,x,s,t){ return cmn(b ^ c ^ d, a, b, x, s, t); }
  function ii(a,b,c,d,x,s,t){ return cmn(c ^ (b | ~d), a, b, x, s, t); }
  const raw = unescape(encodeURIComponent(str));
  const len = raw.length;
  const paddedLen = (((len + 8) >> 6) + 1) * 64;
  const bytes = new Uint8Array(paddedLen);
  for (let i=0;i<len;i++) bytes[i] = raw.charCodeAt(i) & 0xff;
  bytes[len] = 0x80;
  const bitLen = len * 8;
  bytes[paddedLen-8] = bitLen & 0xff;
  bytes[paddedLen-7] = (bitLen >>> 8) & 0xff;
  bytes[paddedLen-6] = (bitLen >>> 16) & 0xff;
  bytes[paddedLen-5] = (bitLen >>> 24) & 0xff;
  let a0=0x67452301, b0=0xefcdab89, c0=0x98badcfe, d0=0x10325476;
  const S1=[7,12,17,22], S2=[5,9,14,20], S3=[4,11,16,23], S4=[6,10,15,21];
  const K = Array.from({length:64}, (_,i) => Math.floor(Math.abs(Math.sin(i+1))*4294967296) | 0);
  for (let chunk=0; chunk<paddedLen; chunk+=64) {
    const x = new Int32Array(16);
    for (let j=0;j<16;j++) x[j] = bytes[chunk+j*4] | (bytes[chunk+j*4+1]<<8) | (bytes[chunk+j*4+2]<<16) | (bytes[chunk+j*4+3]<<24);
    let A=a0,B=b0,C=c0,D=d0,tmp;
    for (let i=0;i<16;i++) {
      tmp = D; D = C; C = B;
      B = add(B, rol(add(add(A, ((B & C) | (~B & D))), add(x[i], K[i])), S1[i%4]));
      A = tmp;
    }
    for (let i=0;i<16;i++) {
      const g = (5*i+1)%16;
      tmp = D; D = C; C = B;
      B = add(B, rol(add(add(A, ((B & D) | (C & ~D))), add(x[g], K[16+i])), S2[i%4]));
      A = tmp;
    }
    for (let i=0;i<16;i++) {
      const g = (3*i+5)%16;
      tmp = D; D = C; C = B;
      B = add(B, rol(add(add(A, (B ^ C ^ D)), add(x[g], K[32+i])), S3[i%4]));
      A = tmp;
    }
    for (let i=0;i<16;i++) {
      const g = (7*i)%16;
      tmp = D; D = C; C = B;
      B = add(B, rol(add(add(A, (C ^ (B | ~D))), add(x[g], K[48+i])), S4[i%4]));
      A = tmp;
    }
    a0=add(a0,A); b0=add(b0,B); c0=add(c0,C); d0=add(d0,D);
  }
  return [a0,b0,c0,d0].map(v => {
    let out="";
    for (let i=0;i<4;i++) out += ((v >>> (i*8)) & 0xff).toString(16).padStart(2,"0");
    return out;
  }).join("");
}

/* ---------- API ---------- */
/* 带超时的 fetch：避免个别请求卡死导致整次搜索一直停在「更新成功 0/1」 */
function fetchT(url, opts, ms) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => { try { if (ctrl) ctrl.abort(); } catch(e) {} }, ms || 15000);
  const o = Object.assign({}, opts);
  if (ctrl) o.signal = ctrl.signal;
  return fetch(url, o).finally(() => clearTimeout(timer));
}
async function api(cmd, params, timeoutMs) {
  if (!cfg.openid || !cfg.token) throw new Error("请先扫码登录自己的账号");
  const ts = Math.floor(Date.now()/1000), req = JSON.stringify(params);
  const signSource = cmd + cfg.openid + cfg.token + cfg.appid + ts + req;
  if (!window.AndroidMD5) throw new Error("MD5 bridge unavailable");
  const sign = AndroidMD5.md5(signSource);
  const body = {request:{openid:cfg.openid,appid:cfg.appid,access_token:cfg.token,
    device:"and",acct_type:cfg.acct_type,timestamp:ts,cmd,
    business:cfg.openid+"_"+Date.now(),sign,req}};
  const r = await fetchT(HOST+"&_t="+Date.now(),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}, timeoutMs || 20000);
  const text = await r.text();
  let outer;
  try { outer = JSON.parse(text); } catch(e) { throw new Error("接口响应异常("+r.status+")"); }
  const raw = outer && outer.rsp && outer.rsp.response && outer.rsp.response.data;
  let inner;
  try { inner = typeof raw === "string" ? JSON.parse(raw) : raw; } catch(e) { throw new Error("登录态无效或接口数据为空"); }
  if (!inner) throw new Error("登录态无效或接口数据为空");
  if (inner.ret !== undefined && inner.ret !== 0 && inner.ret !== "0") throw new Error(inner.msg || ("接口返回错误 " + inner.ret));
  return inner.data || inner;
}
/* ---------- 远程开关：拉取 control.json，禁用则全屏拦截，断网用缓存放行 ---------- */
function cachedControl() {
  try { return JSON.parse(localStorage.getItem(CONTROL_CACHE_KEY) || "null"); } catch(e) { return null; }
}
function applyControl(d) {
  if (!d || typeof d.enabled !== "boolean") return;  // 数据异常：不动，按放行处理
  try { localStorage.setItem(CONTROL_CACHE_KEY, JSON.stringify(d)); } catch(e) {}
  controlGateOn = !d.enabled;
  const gate = $("app-gate");
  if (!gate) return;
  if (controlGateOn) {
    const msg = $("app-gate-msg"), sub = $("app-gate-sub");
    if (msg) msg.textContent = String(d.message || "系统维护中，暂时无法使用，请稍后再试");
    if (sub) sub.textContent = d.updated ? ("更新时间：" + d.updated) : "";
    gate.style.display = "flex";
  } else {
    gate.style.display = "none";
  }
}
function nativeFetchControl(url) {
  return new Promise((resolve, reject) => {
    if (!window.AndroidUpdate || !window.AndroidUpdate.fetchControl) return reject(new Error("no bridge"));
    let done = false;
    const ok = d => { if (done) return; done = true; resolve(d); };
    const fail = () => { if (done) return; done = true; reject(new Error("fetch fail")); };
    window.WXS_CONTROL = d => { try { ok(typeof d === "string" ? JSON.parse(d) : d); } catch(e) { fail(); } };
    window.WXS_CONTROL_FAIL = fail;
    try { window.AndroidUpdate.fetchControl(url + "?_t=" + Date.now()); } catch(e) { fail(); }
    setTimeout(fail, 11000);  // 兜底超时
  });
}
async function checkControl() {
  for (let i = 0; i < CONTROL_SOURCES.length; i++) {
    try {
      let d;
      if (window.AndroidUpdate && window.AndroidUpdate.fetchControl) {
        d = await nativeFetchControl(CONTROL_SOURCES[i]);
      } else {
        const r = await fetchT(CONTROL_SOURCES[i] + "?_t=" + Date.now(), {}, 8000);
        d = await r.json();
      }
      if (d && typeof d.enabled === "boolean") { applyControl(d); return; }
    } catch(e) { /* 换下一个源 */ }
  }
  // 两源都失败：用本地缓存（无缓存则保持放行）
  const c = cachedControl();
  if (c) applyControl(c);
}
async function merchantState(csn) {
  if (!csn) return 0;
  try {
    const r = await fetchT(MERCHANT_URL,{method:"POST",headers:{
      "Content-Type":"application/json","T-ACCESS-TOKEN":cfg.token,"T-APPID":cfg.appid,
      "T-OPENID":cfg.openid,"T-ACCOUNT-TYPE":cfg.acct_type,"T-MODE":"true","T-DEVICE-TYPE":"and"
    },body:JSON.stringify({csn})}, 12000);
    const d = await r.json();
    return d.ret === 0 ? Number(d.merchant_state || 0) : 0;
  } catch(e) { return 0; }
}
function parseJson(s, fallback) { try { return typeof s === "string" ? JSON.parse(s) : s; } catch(e) { return fallback; } }
/* ---------- 回归服识别 ----------
 * 官方公告会公布回归服的「渠道 + 游戏内区号」，例如：
 *   2026暑期：回归-WX347霞隐瀑、回归-QQ362淏水涧
 *   2025暑期：回归-WX292墟门山、回归-QQ306仙游崖
 * 接口本身不返回是否回归服，因此按区号名单判定；名单可由云公告 notice.json 的
 * regressServers 字段覆盖，以后官方开新回归服无需发版。
 */
const DEFAULT_REGRESS = {
  wx: [347, 292],   // 微信：347霞隐瀑(2026)、292墟门山(2025)
  qq: [362, 306]    // QQ：362淏水涧(2026)、306仙游崖(2025)
};
let regressServers = {wx:DEFAULT_REGRESS.wx.slice(), qq:DEFAULT_REGRESS.qq.slice()};
/* v16.18：渠道名规范化（兼容 QQ/QQ大写/WX/WX大写/weixin/微信） */
function normChannel(v) {
  const s = String(v == null ? "" : v).toLowerCase();
  if (s === "wx" || s === "weixin" || s === "wechat" || s.indexOf("微信") >= 0) return "wx";
  if (s === "qq" || s.indexOf("qq") >= 0) return "qq";
  return "";
}
function setRegressServers(obj) {
  if (!obj || typeof obj !== "object") return;
  const clean = arr => Array.isArray(arr) ? arr.map(Number).filter(n => n > 0) : null;
  const wx = clean(obj.wx), qq = clean(obj.qq);
  // 与内置名单合并，避免云端漏配某个区号时反而漏过滤
  if (wx) regressServers.wx = Array.from(new Set([...DEFAULT_REGRESS.wx, ...wx]));
  if (qq) regressServers.qq = Array.from(new Set([...DEFAULT_REGRESS.qq, ...qq]));
}
function isRegressServer(r) {
  if (!r) return false;
  const srv = String(r.server || "");
  // 官方回归服展示名本身带「回归」（如「回归-WX347霞隐瀑」），直接命中
  if (/回归/.test(srv)) return true;
  const ch = normChannel(r.channel);
  let shown = null, chFromSrv = "";
  // 优先匹配「渠道前缀+区号」（WX347 / QQ362 / 微信347 / 回归-WX347霞隐瀑）
  const pm = srv.match(/(wx|微信|qq)\D*(\d+)/i);
  if (pm) {
    chFromSrv = normChannel(pm[1]);
    shown = Number(pm[2]);
  } else {
    const sm = srv.match(/(\d+)/);
    if (sm) shown = Number(sm[1]);
    chFromSrv = normChannel(srv);
  }
  const useCh = ch || chFromSrv;
  // server 无区号时用 partition 换算兜底（server 显示值优先，避免偏移配置不同步导致误判）
  if (shown === null && useCh && r.partition) {
    const off = useCh === "qq" ? (Number(cfg.qq_offset) || 500) : (Number(cfg.wx_offset) || 100);
    shown = Number(r.partition) - off;
  }
  if (shown === null || !isFinite(shown)) return false;
  if (useCh) return (regressServers[useCh] || []).indexOf(shown) >= 0;
  // 老缓存/云端包只有纯数字区号且无渠道：按两渠道合并名单判定（名单互不重叠）
  return [...(regressServers.wx || []), ...(regressServers.qq || [])].indexOf(shown) >= 0;
}
function serverTag(r) {
  return isRegressServer(r) ? '<span class="regress-tag">回归服</span>' : "";
}
/* 跳转官方账号详情页：hash 路由 roleDetail/:commoditySN */
const OFFICIAL_BASE = "https://xinyue.qq.com/act/a20200106rc/1396/index.html#/roleDetail/";
function officialDetailUrl(r) {
  const sn = (typeof r === "string") ? r : (r && (r.sn || r.commoditySN) || "");
  return sn ? OFFICIAL_BASE + encodeURIComponent(sn) : "";
}
function openOfficialDetail(r) {
  const url = officialDetailUrl(r);
  if (!url) { toast("缺少商品SN，无法打开详情"); return; }
  if (window.AndroidUpdate && window.AndroidUpdate.openDetailWithLogin) {
    // 把本机登录态传给原生端，写入官网域 cookie，详情页免扫码
    window.AndroidUpdate.openDetailWithLogin(
      url, cfg.openid || "", cfg.token || "", cfg.appid || "101478665", cfg.acct_type || "qc");
  } else if (window.AndroidUpdate && window.AndroidUpdate.openExternal) {
    window.AndroidUpdate.openExternal(url);
  } else {
    // 兜底：普通浏览器环境直接新开
    window.open(url, "_blank");
  }
}
/* 勾玉显示与高亮：回归服勾玉标红；普通号勾玉≥4500 时勾玉标绿（折价只按勾玉计算） */
const JADE_GREEN_MIN = 4500;
function jadeCell(r) {
  const gou = Number(r.gou||0);
  let gouCls = "";
  if (isRegressServer(r)) {
    gouCls = "jade-red";
  } else if (gou >= JADE_GREEN_MIN) {
    gouCls = "jade-green";
  }
  return `<b class="jade-num"><span class="${gouCls}">${gou.toLocaleString()}</span></b>`;
}
function serverLabel(part, pf, ch) {
  const c = normChannel(ch);
  const off = c === "qq" ? cfg.qq_offset : cfg.wx_offset;
  const shown = (Number(part || 0) - Number(off || 0));
  return `${shown}·${String(pf||"").toLowerCase() === "ios" ? "iOS" : "安卓"}·${c === "qq" ? "QQ" : "微信"}`;
}
/* 区服 / 渠道拆成两块：.sp-no 区服号、.sp-ch 渠道（安卓·QQ）
   经典主题保持一行内联显示，森屿 / 樱花把 .sp-no / .sp-ch 设成块级竖着排 */
function serverParts(text) {
  const s = String(text || "");
  if (!s) return "";
  const arr = s.split("·").map(x => x.trim()).filter(x => x !== "");
  if (arr.length < 2) return esc(s);
  const no = arr[0];
  const ch = arr.slice(1).map(x => `<span class="sp">${esc(x)}</span>`).join('<span class="sp-sep">·</span>');
  return `<span class="sp-no">${esc(no)}</span><span class="sp-sep sp-first">·</span><span class="sp-ch">${ch}</span>`;
}
/* 互通大区：显示区号 ≥1001 的就是安卓/微信/QQ/iOS 数据互通的大区，
   界面统一显示「互通N区」（从 1 区开始）；
   底层区号保持不变，回归服判定 / 区服筛选 / 合区查询照常工作 */
const TONGTONG_BASE = 1000;
function tongtongName(num) {
  const n = Number(num);
  if (!isFinite(n) || n <= TONGTONG_BASE) return "";
  return "互通" + (n - TONGTONG_BASE) + "区";
}
function serverDisplayText(server) {
  const s = String(server || "").trim();
  if (!s) return s;
  const head = s.split("·")[0].trim();
  if (/^\d+$/.test(head)) {
    const tt = tongtongName(Number(head));
    if (tt) return tt;
  }
  return s;
}
function zoneKeyDisplay(key) {
  const s = String(key || "");
  const parts = s.split("·");
  if (parts.length >= 2 && /^\d+$/.test(parts[0].trim())) {
    const tt = tongtongName(Number(parts[0].trim()));
    if (tt) return tt + "·" + parts.slice(1).join("·");
  }
  return s;
}
function roleBrief(r) {
  const gs = parseJson(r.gameSummary, {}) || {};
  const tags = (parseJson(r.gameTags, {}) || {}).allTags || [];
  // 元素灵蕴：type=lingyun 的标签，dimension[0] 为灵蕴等级（最高7级）
  let lingyun = 0;
  const lt = tags.find(t => String(t.type||"").toLowerCase() === "lingyun");
  if (lt) {
    if (Array.isArray(lt.dimension) && lt.dimension.length) lingyun = Number(lt.dimension[0]) || 0;
    if (!lingyun && lt.name) { const m = String(lt.name).match(/(\d+)\s*级/); if (m) lingyun = Number(m[1]) || 0; }
  }
  return {sn:r.commoditySN, level:gs.Level, power:gs.CombatPower,
    price:(r.price||0)/100, server:serverLabel(r.partitionID,r.platformID,r.channelID),
    partition:r.partitionID, status:r.commodityStatus, platform:r.platformID, channel:r.channelID,
    fav:r.favAmount||0, tags:tags.map(t=>t.name).filter(Boolean), lingyun};
}
/* 元素灵蕴等级提取：只取真正的元素灵韵ID（官网 gem 配置表），末位=等级。
   元素灵韵是「珰珠/光珀/空青」三系列，ID固定 8311-8547：
     珰珠 8311-8387、光珀 8391-8467、空青 8471-8547
   普通宝石(鸣石/脆石/脂石/水玉/泠石/慈石)ID在 1101-8107，必须排除。
   例：[...普通宝石, 8353,8433,8514,8353,8433,8514] → [3,3,4,3,3,4] 相加=20 */
function extractLingyunLevels(gd) {
  const gem = (((gd || {}).part1 || {}).Gem);
  const ids = [];
  (function scan(x){
    if (typeof x === "number") { ids.push(x); return; }
    if (typeof x === "string" && /^\d+$/.test(x)) { ids.push(Number(x)); return; }
    if (Array.isArray(x)) { x.forEach(scan); return; }
    if (x && typeof x === "object") {
      for (const k of ["id","ID","GemId","gemId","IId","iid","gem_id"]) {
        if (x[k] !== undefined) { scan(x[k]); return; }
      }
      Object.values(x).forEach(scan);
    }
  })(gem);
  // 只保留元素灵韵ID（8311-8547），排除普通宝石
  const lingyunIds = ids.filter(n => n >= 8311 && n <= 8547);
  if (!lingyunIds.length) return {levels:[], ids:[]};
  // 每个ID末位=等级(1-7)，最多取6个
  const pairs = lingyunIds.map(n => ({id:n, lv:n % 10})).filter(p => p.lv >= 1 && p.lv <= 7).slice(0, 6);
  return {levels:pairs.map(p => p.lv), ids:pairs.map(p => p.id)};
}
/* ---------- 人物属性筛选（v13.0）：字段取自心悦详情 part1.RoleAtb / RoleInfo / Currency ---------- */
const ATTR_GROUPS = [
  {g:"基础信息", items:[
    ["Level","角色等级"],["HouselandLevel","家园等级"],["CombatPower","战斗分"],["HouselandPoint","总建造值"]]},
  {g:"货币信息", items:[
    ["Zhiyu","脂玉·绑定"],["Beibi","贝币"],["Gou","勾玉·流通"]]},
  {g:"生存属性", items:[
    ["Hp","生命"],["Power","耐力"],["Tili","体力"]]},
  {g:"基础属性", items:[
    ["Attack","攻击"],["Defense","防御"],["DefenseRate","追加防御力%"],["Pen","防御穿透"],["PenRate","追加防御穿透%"]]},
  {g:"近战属性", items:[
    ["Crit","暴击"],["CritRate","追加暴击率%"],["Toughness","韧性"],["ToughnessRate","追加韧性率%"],
    ["CritMax","暴击伤害%"],["DecCritMax","暴击伤害减免%"]]},
  {g:"远程属性", items:[
    ["WeakRate","弱点率%"],["WeaklessRate","弱点率减免%"],["WeakMax","弱点伤害%"],["WeaklessMax","弱点伤害减免%"]]},
  {g:"风属性", items:[
    ["WindAttack","风·攻击"],["WindDefense","风·防御"],["WindDefenseRate","风·追加防御率%"],
    ["WindPen","风·防御穿透"],["WindPenRate","风·追加穿透率%"],["WindAppenDmg","风·追加伤害"],["WindResistDmg","风·抵挡伤害"]]},
  {g:"金属性", items:[
    ["MetalAttack","金·攻击"],["MetalDefense","金·防御"],["MetalDefenseRate","金·追加防御率%"],
    ["MetalPen","金·防御穿透"],["MetalPenRate","金·追加穿透率%"],["MetalAppenDmg","金·追加伤害"],["MetalResistDmg","金·抵挡伤害"]]},
  {g:"木属性", items:[
    ["WoodAttack","木·攻击"],["WoodDefense","木·防御"],["WoodDefenseRate","木·追加防御率%"],
    ["WoodPen","木·防御穿透"],["WoodPenRate","木·追加穿透率%"],["WoodAppenDmg","木·追加伤害"],["WoodResistDmg","木·抵挡伤害"]]},
  {g:"火属性", items:[
    ["FireAttack","火·攻击"],["FireDefense","火·防御"],["FireDefenseRate","火·追加防御率%"],
    ["FirePen","火·防御穿透"],["FirePenRate","火·追加穿透率%"],["FireAppenDmg","火·追加伤害"],["FireResistDmg","火·抵挡伤害"]]}
];
const ATTR_LABEL = {};
ATTR_GROUPS.forEach(gr => gr.items.forEach(([k,label]) => { ATTR_LABEL[k] = label; }));
function extractAtb(gd) {
  const p1 = gd.part1 || {};
  const atb = {};
  const raw = (((p1.RoleAtb || [])[0] || [])[0]) || {};
  Object.keys(raw).forEach(k => {
    const v = Number(raw[k]);
    if (isFinite(v)) atb[k] = v;
  });
  const ri = ((p1.RoleInfo || [])[0]) || {};
  ["Level","HouselandLevel","CombatPower","HouselandPoint","Sex","PlayerNation"].forEach(k => {
    const v = Number(ri[k]); if (isFinite(v)) atb[k] = v;
  });
  const cl = (((p1.Currency || [])[0]) || {}).CurrencyList || [];
  (Array.isArray(cl) ? cl : []).forEach(c => {
    const id = Number(c.ID || c.id), v = Number(c.Count || c.count || 0);
    if (id === 2) atb.Zhiyu = v;      // 脂玉·绑定
    if (id === 3) atb.Beibi = v;      // 贝币
    if (id === 4) atb.Gou = v;        // 勾玉·流通
  });
  return atb;
}
function attrVal(r, k) {
  const a = r && r.atb;
  if (a && a[k] !== undefined) return Number(a[k]);
  if (k === "Gou" && r && r.gou !== undefined) return Number(r.gou);
  if (k === "Level" && r && r.level !== undefined) return Number(r.level);
  return NaN;
}
function getAttrConds() {
  const raw = (cfg && cfg.attrConds) || [];
  return Array.isArray(raw) ? raw.filter(c => c && ATTR_LABEL[c.k] && (String(c.min||"").trim()!=="" || String(c.max||"").trim()!=="")) : [];
}
/* 按当前匹配模式实时判定关键词命中，切换「任一命中」后无需重新搜索立即生效 */
function keywordOkFor(r) {
  const vals = Object.values((r && r.hits) || {});
  if (!vals.length) return true;
  return mode === "all" ? vals.every(Boolean) : vals.some(Boolean);
}
function refreshMatchModeHint() {
  const el = $("cfg-match-mode-hint"); if (!el) return;
  el.textContent = (cfg.matchMode === "any")
    ? "任一命中：所选关键词只要有任意一个就算命中"
    : "全部命中：所选关键词都要有才算命中";
}
function attrPass(r) {
  const conds = getAttrConds();
  for (const c of conds) {
    const v = attrVal(r, c.k);
    if (!isFinite(v)) return false;
    const mn = String(c.min||"").trim() !== "" ? Number(c.min) : null;
    const mx = String(c.max||"").trim() !== "" ? Number(c.max) : null;
    if (mn !== null && isFinite(mn) && v < mn) return false;
    if (mx !== null && isFinite(mx) && v > mx) return false;
  }
  return true;
}
function hasAttrData(rec) {
  const a = rec && rec.atb;
  return !!(a && typeof a === "object" && Object.keys(a).length > 0);
}
/* 宠物详情数据源（结果缓存被裁剪 dinfo 时回退本地库） */
function petDetailSource(r) {
  if (r && r.dinfo && r.dinfo.petInfo) return r.dinfo.petInfo;
  const rec = localDB && localDB.map && localDB.map.get(String(r && r.sn));
  return (rec && rec.dinfo && rec.dinfo.petInfo) || null;
}
function hasPetAttrDetail(r) {
  const p = petDetailSource(r);
  return !!(p && ((p.qcObj && p.qcObj.length) || (p.scObj && p.scObj.length)));
}
/* 无命中时给出当前结果中该条件的最高实测值，便于判断是数值不够还是结果里没有对应宠物 */
function petAttrDiagnose() {
  const conds = getPetAttrConds();
  if (!conds.length) return "";
  const c = conds[0], targets = getPetAttrTargets();
  const label = (PET_ATTR_FILTERS.find(x => x[0] === c.k) || [])[1] || c.k;
  const wantMin = String(c.min||"").trim() !== "";
  let bound = wantMin ? Infinity : -Infinity, boundName = "", have = 0, miss = 0, fullOwner = 0;
  results.forEach(r => {
    let pets = petAttrPetObjs(r);
    if (!pets.length) { miss++; return; }
    if (targets.length) {
      if (!targets.every(t => pets.some(p => petTargetMatch(t, p.name)))) return;
      fullOwner++;
      // 每个目标取最优一只（≥ 取最高、≤ 取最低），再看其中最短板
      targets.forEach(t => {
        let bestForT = wantMin ? -Infinity : Infinity;
        pets.forEach(p => {
          if (!petTargetMatch(t, p.name)) return;
          const v = petAttrMetric(p, c.k);
          if (isFinite(v) && ((wantMin && v > bestForT) || (!wantMin && v < bestForT))) bestForT = v;
        });
        if (isFinite(bestForT) && ((wantMin && bestForT < bound) || (!wantMin && bestForT > bound))) { bound = bestForT; boundName = t; }
      });
      return;
    }
    have++;
    pets.forEach(p => {
      const v = petAttrMetric(p, c.k);
      if (!isFinite(v)) return;
      if ((wantMin && v < bound) || (!wantMin && v > bound)) { bound = v; boundName = petBaseNameOf(p.name); }
    });
  });
  let msg = `当前结果中${targets.length ? "所选宠物" : "宠物"}「${label}」`;
  if (isFinite(bound)) msg += `${wantMin ? "最低" : "最高"}为 ${Number.isInteger(bound) ? bound.toLocaleString() : bound.toFixed(2)}${boundName ? "（" + boundName + "）" : ""}`;
  else msg += "没有可用数值";
  const want = wantMin ? `≥${c.min}` : (String(c.max||"").trim() !== "" ? `≤${c.max}` : "");
  msg += `，条件 ${want} 无命中`;
  if (targets.length && !fullOwner) msg += `；当前结果中没有同时拥有 ${targets.join("、")} 的账号`;
  if (miss) msg += `；另有 ${miss} 个账号缺少宠物详情，可点「开始搜索」补全`;
  return msg;
}
/* ---------- 官方详情扩展信息（v13.3）：背包 / 宠物 / 外观 / 称号 / 头像框 ---------- */
function itemIdOf(x) {
  if (x === null || x === undefined) return 0;
  if (typeof x === "number") return x > 0 ? x : 0;
  if (typeof x === "string" && /^\d+$/.test(x)) return Number(x);
  if (typeof x === "object") {
    const v = x.IId !== undefined ? x.IId : (x.id !== undefined ? x.id : x.PetId);
    const n = Number(v);
    return isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}
function parseBagInfo(gd) {
  const p4 = (((gd.part4 || {}).Bag || [])[0]) || {};
  const p3 = (((gd.part3 || {}).Bag || [])[0]) || {};
  const pick = (a, b) => (Array.isArray(a) && a.length ? a : (Array.isArray(b) ? b : []));
  const weapons = pick(p4.Weapon, p3.Weapon).map(itemIdOf).filter(Boolean);
  const equips = pick(p4.Equips, p3.Equips).map(itemIdOf).filter(Boolean);
  const items = [];
  Object.keys(p3).forEach(k => {
    if (k === "Weapon" || k === "Equips") return;
    const arr = p3[k];
    if (!Array.isArray(arr)) return;
    arr.forEach(x => {
      if (x && typeof x === "object" && x.IId !== undefined) {
        const id = itemIdOf(x);
        if (id) items.push([id, Math.max(1, Number(x.Num !== undefined ? x.Num : (x.Count || 1)) || 1)]);
      }
    });
  });
  return {w:weapons, e:equips, i:items};
}
function parsePetInfo(gd) {
  const pi = (((gd.part2 || {}).PetInfo || [])[0]) || {};
  const nameOf = x => (x && (x.PetName || (petMap[x.PetId] && petMap[x.PetId].name) || "")) || "";
  // 压缩保存每只骑宠/侍从的数值，供「官方信息 → 宠物」点击展开面板使用
  const compactPet = x => {
    const name = nameOf(x);
    if (!name) return null;
    const atb = {}, eat = {};
    (Array.isArray(x.PetAtb) ? x.PetAtb : []).forEach(a => {
      if (a && a.key !== undefined && a.valus !== undefined) atb[String(a.key)] = a.valus;
    });
    (Array.isArray(x.PetEatPoints) ? x.PetEatPoints : []).forEach(a => {
      if (a && a.key !== undefined && a.value !== undefined) eat[String(a.key)] = a.value;
    });
    return {
      name, id: x.PetId, fv: x.FightValue, lv: x.PetLevel, dec: x.PetDec,
      rare: x.PetRare, health: x.PetHealth, life: x.Life, hunger: x.PetHunger,
      act: x.PetAct, exp: x.PetExp, skillCt: x.PetSkillCount, eatAll: x.PetEatAllPoint,
      atb, eat
    };
  };
  const qcRaw = Array.isArray(pi.QCList) ? pi.QCList : [];
  const scRaw = Array.isArray(pi.SCList) ? pi.SCList : [];
  const xmIds = Array.isArray(pi.xuemai) ? pi.xuemai : [];
  const qc = qcRaw.map(nameOf).filter(Boolean);
  const sc = scRaw.map(nameOf).filter(Boolean);
  const xm = xmIds.map(id => (petMap[String(id)] && petMap[String(id)].name) || "").filter(Boolean);
  return {qc, sc, xm, qcObj: qcRaw.map(compactPet).filter(Boolean), scObj: scRaw.map(compactPet).filter(Boolean), xmIds};
}
function parseLookInfo(gd) {
  const cl = (((gd.part3 || {}).Clothes || [])[0]) || {};
  const ids = v => (Array.isArray(v) ? v.map(itemIdOf).filter(Boolean) : []);
  const fx = ids(cl.fx), yf = ids(cl.yf), bs = ids(cl.bs), ys = ids(cl.ys);
  const wp = [];
  const wpList = ((((gd.part1 || {}).Weapon || [])[0]) || {}).list;
  (function scan(n, depth) {
    if (n === undefined || n === null || depth > 4) return;
    if (typeof n === "number" || (typeof n === "string" && /^\d+$/.test(n))) { if (Number(n) > 0) wp.push(Number(n)); return; }
    if (Array.isArray(n)) { n.forEach(x => scan(x, depth + 1)); return; }
    if (typeof n === "object") {
      if (n.id !== undefined) { scan(n.id, depth + 1); return; }
      if (n.IId !== undefined) { scan(n.IId, depth + 1); return; }
      Object.keys(n).forEach(k => scan(/^\d+$/.test(k) ? k : n[k], depth + 1));
    }
  })(wpList, 0);
  const cuArr = (((gd.part1 || {}).Custom || [])[0]) || {};
  const custom = (Array.isArray(cuArr.list) ? cuArr.list : []).map(itemIdOf).filter(Boolean);
  const customCt = String(((((gd.part1 || {}).Custom || [])[1]) || {}).Count || "");
  const titleCt = String(((((gd.part1 || {}).Title || [])[1]) || {}).ct || "");
  const frameCt = String(((((gd.part1 || {}).Frame || [])[1]) || {}).Count || "");
  // v16.9：山海经收集进度中的「宠物饰品」「幻宠」（成就页数据）
  const shjList = ((((gd.part1 || {}).Shanhaijing || [])[0]) || {}).CollectionList || [];
  const shjFind = nm => shjList.find(x => x && x.Name === nm) || null;
  const pd = shjFind("宠物饰品"), pp = shjFind("幻宠");
  const achieve = {
    petDecor: pd ? [Number(pd.CollectionNum) || 0, Number(pd.TotalNum) || 0] : null,
    phantomPet: pp ? [Number(pp.CollectionNum) || 0, Number(pp.TotalNum) || 0] : null
  };
  return {fx, yf, bs, ys, wp, custom, customCt, titleCt, frameCt, achieve};
}
/* 元素庇护（官方 state_base 551005~551008，取自 part1.Buff）：不同账号各不相同 */
const ELEMENT_INFO = {
  551005: {short:"朔风", kind:"wind",  ch:"风", full:"禺强庇护-朔风"},
  551006: {short:"烈金", kind:"metal", ch:"金", full:"蓐收庇护-烈金"},
  551007: {short:"青木", kind:"wood",  ch:"木", full:"句芒庇护-青木"},
  551008: {short:"流火", kind:"fire",  ch:"火", full:"祝融庇护-流火"}
};
function parseElement(gd) {
  let buff = (((gd.part1 || {}).Buff || [])[0]) || [];
  if (!Array.isArray(buff)) buff = Array.isArray(buff.list) ? buff.list : (buff && typeof buff === "object" ? [buff] : []);
  for (let i = 0; i < buff.length; i++) {
    const b = buff[i];
    const id = Number(b && (b.id !== undefined ? b.id : b.ID));
    if (ELEMENT_INFO[id]) return Object.assign({id}, ELEMENT_INFO[id]);
  }
  return null;
}
function elemBadge(r) {
  const e = r && r.elem;
  if (!e) return "";
  const info = ELEMENT_INFO[Number(e.id)] || e;
  const kind = info.kind || "wood", ch = info.ch || "木", short = info.short || "", full = info.full || short;
  return `<span class="elem-badge ${esc(kind)}" title="${esc(full)}">${esc(ch)}</span>`;
}
function hasFullDetail(rec) {
  // detVer>=4 表示新版解析器详情（含 dinfo + 元素庇护 + 宠物数值）；不强制 atb 非空，避免解析异常账号每次搜索都重拉
  return !!(rec && Number(rec.detVer || 0) >= 4 && rec.dinfo);
}
function walkDetail(detail) {
  const gd = parseJson(detail.gameDetail, {}) || {};
  const pets = new Set(), clothes = new Set();
  (function walk(n){
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object") return;
    if (n.PetId !== undefined) { const name = petMap[n.PetId]?.name || n.PetName; if (name) pets.add(name); }
    if (n.IId !== undefined) { const name = itemMap[n.IId]?.name; if (name) clothes.add(name); }
    Object.values(n).forEach(walk);
  })(gd);
  const clothesObj = (((gd.part3 || {}).Clothes || [])[0]) || {};
  let fashion = 0;
  Object.values(clothesObj).forEach(v => { if (Array.isArray(v)) fashion += v.length; });
  // 幻兵（武器皮肤）：不在 Clothes 里，而在 part1.Weapon.0.list，元素是 weaponSkin 配置表 ID（不是 IId）
  const weaponList = ((((gd.part1 || {}).Weapon || [])[0]) || {}).list;
  (function scanWeaponSkins(n, depth) {
    if (n === undefined || n === null || depth > 4) return;
    if (typeof n === "number" || (typeof n === "string" && /^\d+$/.test(n))) {
      const nm = weaponSkinMap[String(n)];
      if (nm) clothes.add(nm);
      return;
    }
    if (Array.isArray(n)) { n.forEach(x => scanWeaponSkins(x, depth + 1)); return; }
    if (typeof n === "object") {
      if (n.id !== undefined) { scanWeaponSkins(n.id, depth + 1); return; }
      if (n.IId !== undefined) { scanWeaponSkins(n.IId, depth + 1); return; }
      Object.keys(n).forEach(k => scanWeaponSkins(/^\d+$/.test(k) ? k : n[k], depth + 1));
    }
  })(weaponList, 0);
  const wp = ((gd.part1 || {}).Weapon || [])[1] || {};
  const weapon = Number(wp.Count || 0);
  const roleInfo = (((gd.part1 || {}).RoleInfo || [])[0]) || {};
  // 情绪=称号（title）：数据在 part1.Title[0].list，元素是 {id:称号ID}。
  // 情绪清单(emotion_data.js)里的ID是称号ID（107/108/110...），与 part1.Frame(头像框ID 33/53...)不是一套。
  // 之前误用 Frame 导致情绪几乎全空；抓包验证 Title.list 能正确命中情绪。
  const frameIds = [];
  const titleRaw = (((gd.part1 || {}).Title || [])[0] || {}).list || [];
  (Array.isArray(titleRaw) ? titleRaw : []).forEach(f => {
    if (typeof f === "number") frameIds.push(f);
    else if (f && f.id !== undefined) frameIds.push(Number(f.id));
  });
  const emotions = frameIds.map(id => EMOTION_ID2NAME[String(id)]).filter(Boolean);
  // 元素灵蕴：从 part1.Gem 提取。不同账号 Gem 结构不同：
  //   A) 18个ID（6槽位×3属性）：每3个一组，取首ID末位=等级
  //   B) 6个ID（每槽位1个）：每个ID末位=等级
  //   C) 扁平数组或嵌套数组都能处理
  // 所有 gem ID 末位1-7 = 等级，与官网 gem 配置表一致。
  const lingyunInfo = extractLingyunLevels(gd);
  const lingyunLevels = lingyunInfo.levels, lingyunIdList = lingyunInfo.ids;
  const lookInfo = parseLookInfo(gd);
  const elem = parseElement(gd);
  const frameRaw = ((((gd.part1 || {}).Frame || [])[0]) || {}).FrameList || [];
  const avatarFrames = (Array.isArray(frameRaw) ? frameRaw : []).map(f => (f && typeof f === "object") ? Number(f.id) : Number(f)).filter(n => isFinite(n) && n > 0);
  const dinfo = {
    frames: avatarFrames,
    bag: parseBagInfo(gd),
    petInfo: parsePetInfo(gd),
    look: {fx:lookInfo.fx, yf:lookInfo.yf, bs:lookInfo.bs, ys:lookInfo.ys, wp:lookInfo.wp, custom:lookInfo.custom, customCt:lookInfo.customCt, achieve:lookInfo.achieve},
    titleCt: lookInfo.titleCt, frameCt: lookInfo.frameCt
  };
  return {gd, pets:[...pets], clothes:[...clothes], fashion, weapon,
    role_name:roleInfo.RoleName || detail.playerName || "", titleIds:frameIds, emotions, lingyunLevels,
    lingyunIdList, atb:extractAtb(gd), dinfo, elem};
}
function currencyCounts(gd) {
  let gou = 0;
  (function walk(n){
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object") return;
    if (n.CurrencyList) {
      (n.CurrencyList || []).forEach(c => {
        const id = Number(c.ID || c.id), v = Number(c.Count || c.count || 0);
        if (id === 4) gou += v;
      });
    }
    Object.values(n).forEach(walk);
  })(gd);
  return gou;
}
function calcDiscount(r) {
  const div = Math.max(1, Number(cfg.discount_div || 4500));
  const v = Number(r.gou||0) / div * 100;
  return Math.round(v*100)/100;
}
function recalcDiscounts() {
  [results, favResults].forEach(arr => (arr||[]).forEach(r => {
    if (r.gou === undefined) return;
    r.discount = calcDiscount(r);
    r.net_price = Math.round((Number(r.price||0) - r.discount)*100)/100;
  }));
}
/* ---------- 情绪称号 ---------- */
let EMOTIONS = window.WXS_EMOTIONS || {};           // {称号名: 称号ID}
const EMOTION_ID2NAME = {};
Object.keys(EMOTIONS).forEach(n => { EMOTION_ID2NAME[String(EMOTIONS[n])] = n; });
function isEmotionKey(k) { return Object.prototype.hasOwnProperty.call(EMOTIONS, k); }
function emotionHits(k, titleIds) {
  // titleIds: 账号称号ID数组，或情绪名字数组（云端数据包存的是名字）；两者都兼容
  if (!isEmotionKey(k) || !Array.isArray(titleIds)) return false;
  const id = String(EMOTIONS[k]);
  return titleIds.some(x => String(x) === id || x === k);
}
/* ---------- 称号/头像框名称索引（v13.5）：支持直接按名称搜索 ---------- */
let _titleName2Ids = null, _frameName2Ids = null;
function _addNameId(map, name, id) {
  const n = String(name || "").trim();
  if (!n) return;
  const add = key => { (map[key] = map[key] || []).push(String(id)); };
  add(n);
  const lc = n.toLowerCase();
  if (lc !== n) add(lc);
}
function ensureNameIndex() {
  if (_titleName2Ids && _frameName2Ids) return;
  _titleName2Ids = {}; _frameName2Ids = {};
  Object.keys(titleMap || {}).forEach(id => _addNameId(_titleName2Ids, titleMap[id], id));
  Object.keys(frameMap || {}).forEach(id => _addNameId(_frameName2Ids, frameMap[id], id));
}
/* ---------- 高定（v13.6 / v13.8）：天锦高定时装，图鉴「服装 → 高定」多选 ----------
   每套高定 3 件装备（发型/服饰/背饰）：
   冰雪高定=皓雪琼枝(发型)、皓雪琼枝(服饰)、惊雪飞花(背饰)
   金蛇高定=曼纱旋舞(发型)、曼纱旋舞(服饰)、天河印绶(背饰)
   王庭高定=萦梦王姬(发型)、萦梦王姬(服饰)、绰夜梦华(背饰) */
const GAODING_INFO = {
  "冰雪高定": {cls:"ice",  fx:"冰蓝炫光", groups:[
    {label:"女装", items:[{name:"皓雪琼枝",slot:"发型"},{name:"皓雪琼枝",slot:"服饰"},{name:"惊雪飞花",slot:"背饰"}]},
    {label:"男装", items:[{name:"泷冽冰皇",slot:"发型"},{name:"泷冽冰皇",slot:"服饰"},{name:"惊雪飞花",slot:"背饰"}]}
  ]},
  "金蛇高定": {cls:"gold", fx:"金黄炫彩", groups:[
    {label:"女装", items:[{name:"曼纱旋舞",slot:"发型"},{name:"曼纱旋舞",slot:"服饰"},{name:"天河印绶",slot:"背饰"}]},
    {label:"男装", items:[{name:"浮金宝缕",slot:"发型"},{name:"浮金宝缕",slot:"服饰"},{name:"天河印绶",slot:"背饰"}]}
  ]},
  "王庭高定": {cls:"red",  fx:"红光炫彩", groups:[
    {label:"女装", items:[{name:"萦梦王姬",slot:"发型"},{name:"萦梦王姬",slot:"服饰"},{name:"绰夜梦华",slot:"背饰"}]},
    {label:"男装", items:[{name:"夜梦君王",slot:"发型"},{name:"夜梦君王",slot:"服饰"},{name:"绰夜梦华",slot:"背饰"}]}
  ]}
};
const GD_ORDER = ["冰雪高定","金蛇高定","王庭高定"];
const GD_EQUIP_MAP = {};
const GD_ALIAS = {};
GD_ORDER.forEach(k => {
  const info = GAODING_INFO[k];
  info.names = []; info.items = [];
  const seen = {};
  (info.groups || []).forEach(g => (g.items || []).forEach(it => {
    it.sex = g.label;
    it.key = it.name + "（" + it.slot + "）";
    if (!seen[it.key]) {
      seen[it.key] = 1;
      info.items.push(it);
      GD_EQUIP_MAP[it.key] = {set:k, name:it.name, slot:it.slot, sex:g.label, cls:info.cls, fx:info.fx};
    }
    if (info.names.indexOf(it.name) < 0) info.names.push(it.name);
    GD_ALIAS[it.name] = k;
  }));
});
function gdEquipKeyOf(name, slot) { return String(name||"") + "（" + String(slot||"") + "）"; }
function isGdEquipKey(k) { return Object.prototype.hasOwnProperty.call(GD_EQUIP_MAP, String(k||"").trim()); }
function gdEquipInfo(k) { return GD_EQUIP_MAP[String(k||"").trim()] || null; }
function gdEquipHits(k, clothes) { const x = gdEquipInfo(k); return !!x && keywordHits(x.name, clothes||[]); }
function isGdKey(k) { return Object.prototype.hasOwnProperty.call(GAODING_INFO, String(k||"").trim()); }
function gdOwned(clothes) {
  const out = [];
  (clothes || []).forEach(n => {
    const nm = String(n || "");
    if (!nm) return;
    let k = GD_ALIAS[nm];
    if (!k) {
      for (const g of Object.keys(GAODING_INFO)) {
        if (GAODING_INFO[g].names.some(m => nm === m || nm.includes(m))) { k = g; break; }
      }
    }
    if (k && out.indexOf(k) < 0) out.push(k);
  });
  return out;
}
function gdHits(k, clothes) { return gdOwned(clothes).indexOf(String(k||"").trim()) >= 0; }
function gdHitLabels(kws, clothes) {
  const out = [];
  (kws || []).forEach(k => { if (isGdKey(k) && gdHits(k, clothes)) out.push("高定·" + String(k).trim()); });
  return out;
}
function gdEquipHitLabels(kws, clothes) {
  const out = [];
  (kws || []).forEach(k => {
    const x = gdEquipInfo(k);
    if (x && gdEquipHits(k, clothes)) out.push("高定·" + x.set + "·" + x.slot);
  });
  return out;
}
function gdBadge(r) {
  const list = (r && Array.isArray(r.gaoding)) ? r.gaoding : gdOwned(r && r.clothes);
  return list.map(n => {
    const info = GAODING_INFO[n] || {};
    return `<span class="gd-tag gd-${esc(info.cls||"ice")}" title="${esc(n + (info.fx ? " · " + info.fx : ""))}">${esc(n)}</span>`;
  }).join("");
}
function extraKeywordInfo(k) {
  ensureNameIndex();
  const raw = String(k || "").trim();
  const low = raw.toLowerCase();
  return {
    titleIds: _titleName2Ids[raw] || _titleName2Ids[low] || null,
    frameIds: _frameName2Ids[raw] || _frameName2Ids[low] || null
  };
}
function extraMatchMode(k) {
  const key = String(k || "").trim();
  const kind = kwKinds[key] || kwKinds[key.toLowerCase()];
  if (kind === "title" || kind === "frame" || kind === "titleframe") return kind;
  if (kind === "normal") return null;      // 从宠物/物品/服装等分类选的，不匹配称号/头像框
  if (kind === "emotion") return "titleframe";
  // 手输名称且没有来源记录：属于宠物/物品范围的（如「刑天」）仍只按原分类匹配，避免误伤
  const scope = kwScope(k);
  return (scope === "pet" || scope === "item") ? null : "titleframe";
}
function extraOnlyMode(k) {
  const x = extraKeywordInfo(k);
  if (!x.titleIds && !x.frameIds) return null;
  return extraMatchMode(k);
}
function extraHits(k, titleIds, frames) {
  const x = extraKeywordInfo(k);
  if (!x.titleIds && !x.frameIds) return false;
  const mode = extraMatchMode(k);
  if (!mode) return false;
  const ts = new Set((titleIds || []).map(String));
  const fs = new Set((frames || []).map(String));
  if ((mode === "title" || mode === "titleframe") && x.titleIds && x.titleIds.some(id => ts.has(String(id)))) return true;
  if ((mode === "frame" || mode === "titleframe") && x.frameIds && x.frameIds.some(id => fs.has(String(id)))) return true;
  return false;
}
function extraHitLabels(k, titleIds, frames) {
  const x = extraKeywordInfo(k);
  if (!x.titleIds && !x.frameIds) return [];
  const mode = extraMatchMode(k);
  if (!mode) return [];
  const ts = new Set((titleIds || []).map(String));
  const fs = new Set((frames || []).map(String));
  const out = [];
  if ((mode === "title" || mode === "titleframe") && x.titleIds && x.titleIds.some(id => ts.has(String(id)))) out.push("称号·" + String(k).trim());
  if ((mode === "frame" || mode === "titleframe") && x.frameIds && x.frameIds.some(id => fs.has(String(id)))) out.push("头像框·" + String(k).trim());
  return out;
}
function saveKwKinds() { try { localStorage.setItem("wxs_kw_kinds", JSON.stringify(kwKinds)); } catch(e) {} }
function setKwKind(name, kind) {
  const key = String(name || "").trim();
  if (!key) return;
  if (!kind) {
    if (!selected.must.includes(key) && !selected.opt.includes(key)) { delete kwKinds[key]; saveKwKinds(); }
    return;
  }
  if (kind === "title" || kind === "frame") {
    const prev = kwKinds[key];
    kwKinds[key] = (prev === "title" || prev === "frame") ? (prev === kind ? kind : "titleframe") : kind;
  } else {
    kwKinds[key] = kind;
  }
  saveKwKinds();
}
function specialHits(k, titleIds, frames) {
  if (isEmotionKey(k) && emotionHits(k, titleIds)) return true;
  return extraHits(k, titleIds, frames);
}
/* 年份档位前缀（如「八万年·」「三千年·」）不可跨档归一：
   搜「八万年·狴犴」只命中「八万年·狴犴」，不能再把「千年·狴犴」当成同一基础名。
   仅当关键词未指定年份（如「狴犴」）时才允许跨年份匹配。 */
function kwYearPrefix(s) {
  const m = String(s || "").match(/^(.+?年)·/);
  return m ? m[1] : "";
}
function kwBaseName(s) {
  return String(s || "").replace(/^(?:.+?年·|限时测试·)/, "");
}
function kwIsYearWord(s) { return /^.+?年$/.test(String(s || "")); }
function keywordHits(k, names) {
  if (!k) return false;
  const yk = kwYearPrefix(k), bk = kwBaseName(k);
  return names.some(n => {
    const nn = String(n || "");
    if (nn === k) return true;
    // 关键词带明确年份档位：要求同年且基础名一致，禁止「八万年」命中「千年」
    if (yk) return kwYearPrefix(nn) === yk && kwBaseName(nn) === bk;
    // 只输入年份档位词（如「八万年」）：只命中该档位
    if (kwIsYearWord(k)) return kwYearPrefix(nn) === k || nn.includes(k);
    // 关键词无年份：允许基础名包含（服装短名 vs 部位全名）/ 任意年份前缀
    return !!bk && bk.length >= 2 && (kwBaseName(nn).includes(bk) || nn.includes(bk));
  });
}
/* 关键词按图鉴分类匹配：神兽关键词只匹配宠物，物品/服装关键词只匹配外观，
   避免搜「刑天」时把「刑天之颅」「刑天之颅变异自如礼」等外观也命中。 */
let _petKwSet = null, _itemKwSet = null;
function ensureKwSets() {
  if (_petKwSet) return;
  // petScope = 官服坐骑/异兽全量基础名，仅用于「该关键词属于宠物还是物品」的范围判定；
  // 图鉴「异兽」页展示的仍是 catalog.beast（仅文件夹内那批）
  const petNames = [...(catalog.pet||[]), ...(catalog.beast||[]), ...(catalog.petScope||[])].map(x=>x.name);
  _petKwSet = new Set(petNames);
  // 异兽条目带年份前缀（如「五万年·浮玉虚」），但用户手输的是纯名（「浮玉虚」），
  // 纯名同时也在物品表里，若只按全名建集会被判成 item 范围而搜不到宠物 → 一并收录基础名
  petNames.forEach(n => {
    const b = kwBaseName(n);
    if (b && b !== n) _petKwSet.add(b);
  });
  _itemKwSet = new Set([...(catalog.item||[]), ...(catalog.cloth||[])].map(x=>x.name));
}
function kwScope(k) {
  ensureKwSets();
  const s = String(k||"");
  if (isGdEquipKey(s)) return "item";
  if (_petKwSet.has(s)) return "pet";
  if (_itemKwSet.has(s)) return "item";
  // 带年份前缀的输入（如「万年·水马」）按基础名再判一次范围
  const b = kwBaseName(s);
  if (b && b !== s) {
    if (_petKwSet.has(b)) return "pet";
    if (_itemKwSet.has(b)) return "item";
  }
  return "any";
}
function petKeywordHits(k, pets) {
  // 宠物/异兽关键词：允许「冲炎·炎焱龙」这类非年份前缀变体（基础名以关键词结尾），
  // 但带明确年份档位（如「八万年·狴犴」）必须同档精确匹配，避免命中「千年·狴犴」。
  const yk = kwYearPrefix(k), bk = kwBaseName(k);
  if (!bk) return false;
  return (pets||[]).some(n => {
    const nn = String(n||""), yn = kwYearPrefix(nn), bn = kwBaseName(nn);
    if (yk) return yn === yk && bn === bk;
    if (kwIsYearWord(k)) return yn === k;
    return bn === bk || (bk.length >= 2 && bn.endsWith(bk));
  });
}
function kwHitNames(k, pets, clothes) {
  if (isGdEquipKey(k)) return gdEquipHits(k, clothes||[]);
  const scope = kwScope(k);
  if (scope === "pet") return petKeywordHits(k, pets||[]);
  if (scope === "item") return keywordHits(k, clothes||[]);
  return keywordHits(k, [...(pets||[]), ...(clothes||[])]);
}
function kwHitOne(k, n, pets, clothes) {
  if (isGdEquipKey(k)) {
    const x = gdEquipInfo(k);
    return !!x && (clothes||[]).includes(n) && keywordHits(x.name, [n]);
  }
  const scope = kwScope(k);
  if (scope === "pet") return (pets||[]).some(p=>p===n) && petKeywordHits(k, [n]);
  if (scope === "item" && !(clothes||[]).some(c=>c===n)) return false;
  return keywordHits(k, [n]);
}
/* 神兽数量：账号宠物里命中图鉴「神兽」档位的个数（没有神兽则不显示） */
function godBeastNames(r) {
  const gods = (catalog.pet || []).filter(x => x.grade === "神兽").map(x => x.name);
  if (!gods.length) return [];
  const norm = s => String(s || "").replace(/^(.*?万年·|限时测试·)/, "");
  return (r.pets || []).filter(p => { const nm = norm(p); return gods.some(g => nm === g); }).map(p=>String(p));
}
/* v16.11：四件上古神兵（轩辕剑/神农鼎/祝融火/蚩尤旗）等级，直接由装备道具→武器的 dinfo.bag.w + itemMap 解析 */
const SHENBING_FIELDS = [["xy","轩辕剑"],["sn","神农鼎"],["zr","祝融火"],["cy","蚩尤旗"]];
function shenbingLevelsOf(r) {
  const di = (r && r.dinfo) || null, bag = di && di.bag;
  const ids = [...(bag && Array.isArray(bag.w) ? bag.w : []), ...(bag && Array.isArray(bag.e) ? bag.e : [])];
  const out = {};
  ids.forEach(id => {
    const it = itemMap[String(id)], nm = it && it.name;
    if (!nm) return;
    const m = String(nm).match(/^(轩辕剑|神农鼎|祝融火|蚩尤旗)·(\d+)级$/);
    if (m) { const lv = Number(m[2]); if (!out[m[1]] || lv > out[m[1]]) out[m[1]] = lv; }
  });
  return out;
}
function godBeastCount(r) { return godBeastNames(r).length; }
/* 摘星侍从：图鉴 pet 里 grade 为「摘星者（双甲）」的侍从 */
function zhaixingNames(r) {
  const zx = (catalog.pet || []).filter(x => x.grade === "摘星者（双甲）").map(x => x.name);
  if (!zx.length) return [];
  return (r.pets || []).filter(p => zx.some(g => String(p) === g || String(p).includes(g))).map(p=>String(p));
}
function zhaixingCount(r) { return zhaixingNames(r).length; }
/* 八万年 / 五万年 / 三万年 宠物数量：按账号宠物名的年份前缀精确统计 */
const YEAR_PET_TIERS = [
  {key:"八万年", cls:"yr-8", short:"八万"},
  {key:"五万年", cls:"yr-5", short:"五万"},
  {key:"三万年", cls:"yr-3", short:"三万"}
];
function yearPetCounts(r) {
  const out = {"八万年":0, "五万年":0, "三万年":0};
  ((r && r.pets) || []).forEach(p => {
    const m = String(p || "").match(/^(八万年|五万年|三万年)·/);
    if (m) out[m[1]]++;
  });
  return out;
}
function yearPetBadges(r) {
  const c = yearPetCounts(r);
  const hp = Number(r.power||0) >= 180000;
  return `<div class="yr-pet-row${hp?" hp":""}" title="八万年 / 五万年 / 三万年 宠物数量">` +
    YEAR_PET_TIERS.map(t => `<span class="yr-pet-badge ${t.cls}">${t.short}年 <b>${c[t.key]}</b>只</span>`).join("") +
    `</div>`;
}
function timeLeft(text) {
  if (!text) return "—";
  const diff = new Date(text).getTime() - Date.now();
  if (!isFinite(diff) || diff <= 0) return "—";
  const d = Math.floor(diff/86400000), h = Math.floor(diff%86400000/3600000), m = Math.floor(diff%3600000/60000);
  if (d > 0) return `${d}天${h}小时`;
  if (h > 0) return `${h}小时${m}分`;
  return `${m}分`;
}
function secondsLeft(text) {
  if (!text) return null;
  const diff = new Date(text).getTime() - Date.now();
  return (isFinite(diff) && diff > 0) ? diff / 1000 : null;
}

/* ---------- 收藏 ---------- */
async function loadFavorites(showToast) {
  if (favoritesLoading) return;
  favoritesLoading = true;
  let context = null, all = [], pages = 0;
  $("fav-status").textContent = "正在获取…";
  try {
    do {
      const params = {gameID: GAMEID};
      if (context) params.context = context;
      const d = await api("GetUserFavouriteList", params);
      const list = parseJson(d.favList, []) || [];
      all.push(...list);
      context = d.context;
      pages++;
      if (!context || d.isEnd || pages >= 50) break;
    } while (true);
    const rawList = all.filter(r => r && r.commoditySN);
    favSet = new Set(rawList.map(r => String(r.commoditySN)));
    $("fav-status").textContent = `共 ${rawList.length} 个收藏 · 正在补详情`;
    favResults = [];
    const workers = Math.max(1, Math.min(32, Number(cfg.workers || 32)));
    for (let i = 0; i < rawList.length; i += workers) {
      const chunk = rawList.slice(i, i + workers);
      const enriched = await Promise.all(chunk.map(r => checkRole(r, [], [], true).catch(() => null)));
      favResults.push(...enriched.filter(Boolean));
    }
    await Promise.all(favResults.map(async r => {
      const m = await merchantState(r.sn);
      r.merchant_state = m; r.supplier_ok = m === 0;
    }));
    $("fav-status").textContent = `共 ${favResults.length} 个收藏`;
    renderFavorites(); renderResults();
    if (showToast) toast(`已获取 ${favResults.length} 个收藏`);
  } catch(e) {
    $("fav-status").textContent = "获取失败：" + e.message;
    if (showToast) toast("获取收藏失败：" + e.message);
  } finally {
    favoritesLoading = false;
  }
}
async function setFavorite(sn, valid) {
  if (!sn) return;
  try {
    await api("UserFavourite", {gameID: GAMEID, valid: !!valid, commoditySN: sn});
    if (valid) favSet.add(sn);
    else { favSet.delete(sn); favResults = favResults.filter(r => r.sn !== sn); }
    renderResults(); renderFavorites();
    toast(valid ? "收藏成功" : "已取消收藏");
  } catch(e) {
    toast("操作失败：" + e.message);
  }
}
function renderFavorites() {
  const box = $("fav-results");
  if (!favResults.length) {
    box.innerHTML = `<div class="empty">暂无收藏，或尚未获取当前账号收藏</div>`;
    return;
  }
  // v16.9：收藏按当前关键词补充命中标签与最新详情，与搜索结果卡片保持完全一致
  favResults.forEach(r => {
    const rec = localDB && localDB.map && localDB.map.get(String(r.sn));
    if (!rec) return;
    const m = materializeRecord(rec, keywords, optional);
    if (!m) return;
    r.hits = m.hits; r.matched = m.matched; r.opt_matched = m.opt_matched;
    if (m.dinfo && !r.dinfo) r.dinfo = m.dinfo;
  });
  box.innerHTML = favResults.map(r => resultCardHtml(r, true)).join("");
  bindResultCards(box, true);
}

/* 拉取单个账号的完整详情，生成可持久化到本地库的记录 */
async function fetchRecordByBrief(brief) {
  const detail = await api("QueryCommodityDetail",{gameID:GAMEID,commoditySN:brief.sn}, 12000);
  const w = walkDetail(detail);
  const gou = currencyCounts(w.gd);
  // 灵蕴兜底：详情 Gem 提取不到时，用列表 gameTags 的 lingyun 等级 ×6（6个槽位）
  let finalLingyun = w.lingyunLevels || [];
  if (!finalLingyun.length && brief.lingyun >= 1 && brief.lingyun <= 7) {
    finalLingyun = [brief.lingyun, brief.lingyun, brief.lingyun, brief.lingyun, brief.lingyun, brief.lingyun];
  }
  const now = Date.now();
  return {
    sn: brief.sn, level: brief.level, power: brief.power, price: Number(brief.price||0),
    server: brief.server, partition: brief.partition, platform: brief.platform, channel: brief.channel,
    fav: brief.fav || 0, status: brief.status, lingyun: brief.lingyun || 0, tags: brief.tags || [],
    pets: w.pets, clothes: w.clothes,
    n_fashion: w.fashion, n_weapon: w.weapon,
    gou, emotions: w.emotions, titleIds: w.titleIds, role_name: w.role_name || "", atb: w.atb || {},
    dinfo: w.dinfo || null, elem: w.elem || null, detVer: 4,
    lingyunLevels: finalLingyun, lingyunIdList: w.lingyunIdList || [],
    publish_till: detail.publishTill, announce_till: detail.announceTill,
    can_bargain: !!detail.allowBargain,
    merchant_state: 0, _merchantAt: 0,
    _fetchedAt: now, _lastSeen: now, _miss: 0, _gone: false
  };
}
async function fetchRoleRecord(role) {
  return await fetchRecordByBrief(roleBrief(role));
}
/* 把本地库记录转成结果卡片结构（每次搜索按当前关键词/折价基数实时重算） */
function materializeRecord(rec, kws, opts) {
  if (!rec) return null;
  kws = kws || keywords.slice(); opts = opts || optional.slice();
  const gou = Number(rec.gou||0);
  const div = Math.max(1, Number(cfg.discount_div || 4500));
  const discount = Math.round(gou/div*100*100)/100;
  const price = Number(rec.price||0);
  const pets = rec.pets || [], clothes = rec.clothes || [], emotions = rec.emotions || [];
  const names = [...pets, ...clothes];
  const titleIds = (rec.titleIds && rec.titleIds.length) ? rec.titleIds : emotions;
  const frames = (rec.dinfo && Array.isArray(rec.dinfo.frames)) ? rec.dinfo.frames : [];
  const hitOf = k => {
    if (isEmotionKey(k)) return specialHits(k, titleIds, frames);
    if (isGdEquipKey(k)) return gdEquipHits(k, clothes);
    if (isGdKey(k)) return gdHits(k, clothes);
    if (extraOnlyMode(k)) return extraHits(k, titleIds, frames);
    return kwHitNames(k, pets, clothes);
  };
  const hits = {}; let hitAny = false, hitAll = kws.length > 0;
  kws.forEach(k => { const ok = hitOf(k); hits[k] = ok; if (ok) hitAny = true; else hitAll = false; });
  const optHits = {}; let optCount = 0;
  opts.forEach(k => { const ok = hitOf(k); optHits[k] = ok; if (ok) optCount++; });
  const extraMatched = [], extraOptMatched = [];
  kws.forEach(k => {
    if (isGdEquipKey(k)) { extraMatched.push(...gdEquipHitLabels([k], clothes)); }
    else if (isGdKey(k)) { if (gdHits(k, clothes)) extraMatched.push("高定·" + String(k).trim()); }
    else if (!isEmotionKey(k)) extraMatched.push(...extraHitLabels(k, titleIds, frames));
  });
  opts.forEach(k => {
    if (isGdEquipKey(k)) { extraOptMatched.push(...gdEquipHitLabels([k], clothes)); }
    else if (isGdKey(k)) { if (gdHits(k, clothes)) extraOptMatched.push("高定·" + String(k).trim()); }
    else if (!isEmotionKey(k)) extraOptMatched.push(...extraHitLabels(k, titleIds, frames));
  });
  let cLv = rec.lingyunLevels || [];
  if (!cLv.length && Number(rec.lingyun) >= 1 && Number(rec.lingyun) <= 7) {
    const v = Number(rec.lingyun); cLv = [v, v, v, v, v, v];
  }
  const nf = Number(rec.n_fashion||0), nw = Number(rec.n_weapon||0);
  const hasPart = rec.partition !== undefined && rec.partition !== null && rec.partition !== "" && rec.platform && rec.channel;
  const server = hasPart ? serverLabel(rec.partition, rec.platform, rec.channel) : (rec.server || "");
  return {
    sn: rec.sn, level: rec.level, power: Number(rec.power||0), price, server,
    partition: rec.partition, platform: rec.platform, channel: rec.channel,
    fav: Number(rec.fav||0), status: rec.status, lingyun: rec.lingyun||0,
    lingyunLevels: cLv, lingyunIdList: rec.lingyunIdList || [],
    tags: rec.tags || [], pets, clothes, gou, discount, atb: rec.atb || {}, dinfo: rec.dinfo || null, elem: rec.elem || null, gaoding: gdOwned(clothes),
    net_price: Math.round((price - discount)*100)/100,
    n_pets: pets.length, n_clothes: nf + nw, n_fashion: nf, n_weapon: nw,
    emotions, titleIds: rec.titleIds || [],
    matched: [...names.filter(n => kws.some(k => !isEmotionKey(k) && !isGdKey(k) && !isGdEquipKey(k) && kwHitOne(k, n, pets, clothes))), ...extraMatched],
    opt_matched: [...names.filter(n => opts.some(k => !isEmotionKey(k) && !isGdKey(k) && !isGdEquipKey(k) && kwHitOne(k, n, pets, clothes))), ...extraOptMatched],
    opt_count: optCount, hits, optHits,
    ok: kws.length === 0 ? true : (mode === "all" ? hitAll : hitAny),
    role_name: rec.role_name || "",
    publish_till: rec.publish_till, announce_till: rec.announce_till,
    can_bargain: !!(rec.can_bargain || rec.allowBargain),
    merchant_state: Number(rec.merchant_state||0), supplier_ok: Number(rec.merchant_state||0) === 0,
    _merchantAt: Number(rec._merchantAt||0),
    _fetchedAt: rec._fetchedAt, _lastSeen: rec._lastSeen, _miss: rec._miss, _gone: rec._gone
  };
}
async function checkRole(role, kws, opts, allSearch) {
  const rec = await fetchRoleRecord(role);
  const r = materializeRecord(rec, kws || [], opts || []);
  if (!(allSearch || r.ok)) return null;
  return r;
}
/* 在本地库上生成当前搜索结果（下架/到期过滤 + 关键词匹配 + 排序） */
function buildLocalResults(allSearch) {
  const arr = [], nowSearch = Date.now();
  localDB.map.forEach(rec => {
    if (recordExpired(rec, nowSearch)) return;
    const r = materializeRecord(rec);
    if (!allSearch && !r.ok) return;
    arr.push(r);
  });
  arr.sort((a,b) => (b.opt_count - a.opt_count));
  return arr;
}
/* 商户状态检查：只查本地缓存缺失/超过 24 小时的账号，结果写回本地库 */
async function checkMerchants(list, workers) {
  const q = (list || []).filter(r => Date.now() - Number(r._merchantAt || 0) > LOCAL_DB_TTL);
  if (!q.length) return;
  let done = 0;
  const upd = () => {
    setStatus(`检查商户 ${done}/${q.length}`, results.length);
    notifyUpdate(`检查商户 ${done}/${q.length}`, done, q.length || 100);
  };
  setStatus(`检查商户 0/${q.length}`, results.length);
  await mapLimit(q, workers, async r => {
    if (cancel) return;
    if (paused) await waitIfPaused();
    const m = await merchantState(r.sn);
    r.merchant_state = m; r.supplier_ok = m === 0;
    const rec = localDB.map.get(String(r.sn));
    if (rec) { rec.merchant_state = m; rec._merchantAt = Date.now(); localDB.dirty = true; }
  }, d => { done = d; upd(); });
  if (localDB.dirty) await saveLocalDB();
}
async function mapLimit(items, limit, fn, onDone, onResult) {
  const out = []; let i = 0, done = 0;
  async function worker(){
    while(i < items.length && !cancel){
      const idx = i++;
      try {
        const v = await fn(items[idx], idx);
        if (v) { out.push(v); if (onResult) onResult(v); }
      } catch(e) {}
      done++; if (onDone) onDone(done);
    }
  }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},worker));
  return out;
}

/* ---------- 人物属性筛选 UI：全部属性平铺展示 ---------- */
function openAttrPicker() {
  renderAttrConds();
  const m = $("attr-mask"); if (m) m.classList.add("show");
}
function closeAttrPicker() { const m = $("attr-mask"); if (m) m.classList.remove("show"); }
function renderAttrConds() {
  const body = $("attr-body"), badge = $("attr-count"), conds = getAttrConds();
  const map = {}; conds.forEach(c => { map[c.k] = c; });
  if (body && !body.dataset.built) {
    let html = '<div class="attr-hint">按角色详情填写：左侧「≥下限」为大于等于（最低值），右侧「≤上限」为小于等于（最高值）；两栏都填时下限必须小于上限。留空不限，可同时设多个条件。输入时不即时重算，点「应用筛选」后统一生效。属性数据需账号详情已拉取（旧本地库可在设置里全量更新）。</div>';
    ATTR_GROUPS.forEach(gr => {
      html += `<div class="attr-group-title">${gr.g}</div>`;
      gr.items.forEach(([k,label]) => {
        const c = map[k] || {};
        html += `<div class="attr-row"><span>${label}</span><input type="number" inputmode="decimal" data-ak="${k}" data-side="min" placeholder="≥下限" value="${esc(c.min||"")}"><input type="number" inputmode="decimal" data-ak="${k}" data-side="max" placeholder="≤上限" value="${esc(c.max||"")}"></div>`;
      });
    });
    body.innerHTML = html;
    body.dataset.built = "1";
    body.querySelectorAll("[data-ak]").forEach(el => {
      el.oninput = () => syncAttrConds(false);
    });
  } else if (body) {
    body.querySelectorAll("[data-ak]").forEach(el => {
      const c = map[el.dataset.ak] || {};
      el.value = c[el.dataset.side] || "";
    });
  }
  if (badge) {
    badge.textContent = conds.length ? ` · ${conds.length}项` : "";
    badge.style.display = conds.length ? "" : "none";
  }
}
function syncAttrConds(recalc) {
  const body = $("attr-body"); if (!body) return;
  const conds = [];
  body.querySelectorAll("[data-ak]").forEach(el => {
    const k = el.dataset.ak, side = el.dataset.side, v = String(el.value||"").trim();
    if (v === "") return;
    let c = conds.find(x => x.k === k);
    if (!c) { c = {k, min:"", max:""}; conds.push(c); }
    c[side] = v;
  });
  if (recalc === true) {
    const err = findCondRangeError(conds, k => ATTR_LABEL[k] || k);
    if (err) { toast(err + "，请修改后再应用"); return false; }
  }
  cfg.attrConds = conds;
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  const badge = $("attr-count");
  if (badge) { badge.textContent = conds.length ? ` · ${conds.length}项` : ""; badge.style.display = conds.length ? "" : "none"; }
  if (recalc === true) { const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n); }
}
function bindAttrPicker() {
  const btn = $("btn-attr"); if (!btn) return;
  btn.onclick = openAttrPicker;
  $("attr-x").onclick = closeAttrPicker;
  $("attr-clear").onclick = () => {
    const body = $("attr-body");
    if (body) body.querySelectorAll("[data-ak]").forEach(el => { el.value = ""; });
    cfg.attrConds = [];
    saveAttrConds(); toast("已清空人物属性条件");
  };
  $("attr-apply").onclick = () => { if (syncAttrConds(true) === false) return; closeAttrPicker(); toast(getAttrConds().length ? "已应用人物属性筛选" : "已取消人物属性筛选"); };
  const m = $("attr-mask"); if (m) m.addEventListener("click", e => { if (e.target === m) closeAttrPicker(); });
  renderAttrConds();
}
function saveAttrConds() {
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  renderAttrConds(); const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n);
}

/* ---------- 宠物属性筛选 UI（v15.2） ---------- */
function openPetAttrPicker() { renderPetAttrConds(); const m = $("petattr-mask"); if (m) m.classList.add("show"); }
function closePetAttrPicker() { const m = $("petattr-mask"); if (m) m.classList.remove("show"); }
function renderPetAttrConds() {
  const body = $("petattr-body"), badge = $("petattr-count"), conds = getPetAttrConds();
  const map = {}; conds.forEach(c => { map[c.k] = c; });
  if (body && !body.dataset.built) {
    let html = '<div class="attr-hint">仅对当前搜索结果中的账号生效。左侧「≥下限」为大于等于（最低值），右侧「≤上限」为小于等于（最高值），两栏都填时下限必须小于上限；留空不限。选定宠物会同步勾选图鉴中对应档位（如八万年）的条目，并同时作为二次筛选；所选宠物须全部拥有，若再填属性条件，则每只所选宠物都要满足全部条件。大荒属性=最高攻击/防御穿透，主元素属性=第二高攻击/防御穿透，伤害/暴击伤害/属性转化率按面板显示的两位小数填写（如 17.90、5.00）。输入与选宠不即时重算，点「应用筛选」后统一生效。</div>' +
      '<div class="attr-group-title">筛选对象（强宠 / 进化宠 / 神兽）</div>' +
      '<div class="attr-row"><span>指定宠物</span><button type="button" class="btn secondary" id="petattr-pick-btn" style="flex:0 0 auto;padding:4px 10px;font-size:11px">选择宠物</button></div>' +
      '<div id="petattr-targets" class="pet-target-list"></div>' +
      '<div class="attr-group-title">属性条件</div>';
    PET_ATTR_FILTERS.forEach(([k, label]) => {
      const c = map[k] || {};
      html += `<div class="attr-row"><span>${label}</span><input type="number" inputmode="decimal" data-pak="${k}" data-side="min" placeholder="≥下限" value="${esc(c.min||"")}"><input type="number" inputmode="decimal" data-pak="${k}" data-side="max" placeholder="≤上限" value="${esc(c.max||"")}"></div>`;
    });
    body.innerHTML = html;
    body.dataset.built = "1";
    body.querySelectorAll("[data-pak]").forEach(el => { el.oninput = () => syncPetAttrConds(false); });
    const pickBtn = $("petattr-pick-btn"); if (pickBtn) pickBtn.onclick = openPetAttrTargetPicker;
  } else if (body) {
    body.querySelectorAll("[data-pak]").forEach(el => {
      const c = map[el.dataset.pak] || {};
      el.value = c[el.dataset.side] || "";
    });
  }
  renderPetAttrTargets();
  if (badge) { badge.textContent = conds.length ? ` · ${conds.length}项` : ""; badge.style.display = conds.length ? "" : "none"; }
}
function renderPetAttrTargets() {
  const box = $("petattr-targets"); if (!box) return;
  const targets = getPetAttrTargets();
  const addBtn = '<button type="button" class="pet-target-add" id="petattr-add-btn" aria-label="继续添加宠物">＋</button>';
  box.innerHTML = targets.length
    ? targets.map(n => `<span class="pet-target-chip on">${esc(n)}<i data-rm="${esc(n)}">×</i></span>`).join("") + addBtn
    : '<span class="attr-hint" style="margin:0">未指定：任意宠物满足条件即命中</span>' + addBtn;
  box.querySelectorAll("[data-rm]").forEach(el => {
    el.onclick = () => {
      cfg.petAttrTargets = getPetAttrTargets().filter(x => x !== el.dataset.rm);
      savePetAttrTargets(false);
    };
  });
  const addEl = $("petattr-add-btn"); if (addEl) addEl.onclick = openPetAttrTargetPicker;
  const btn = $("petattr-pick-btn");
  if (btn) btn.textContent = targets.length ? `已选 ${targets.length} 只` : "选择宠物";
}
function renderPetAttrTargetList(q) {
  const box = $("petattr-picker-list"); if (!box) return;
  const sel = new Set(getPetAttrTargets()), kw = String(q || "").trim();
  const match = n => !kw || n.indexOf(kw) >= 0;
  const gods = PET_TARGET_SHENSHOU.filter(match), evos = PET_TARGET_EVO.filter(match), strong = PET_TARGET_STRONG.filter(match);
  let html = "";
  if (strong.length) html += `<div class="attr-group-title">强宠（${strong.length}）</div><div class="info-tags">` +
    strong.map(n => `<button type="button" class="info-tag pet-target-chip ${sel.has(n)?"on":""}" data-tn="${esc(n)}">${esc(n)}</button>`).join("") + '</div>';
  if (gods.length) html += `<div class="attr-group-title">神兽（${gods.length}）</div><div class="info-tags">` +
    gods.map(n => `<button type="button" class="info-tag pet-target-chip ${sel.has(n)?"on":""}" data-tn="${esc(n)}">${esc(n)}</button>`).join("") + '</div>';
  if (evos.length) html += `<div class="attr-group-title">进化宠（${evos.length}）</div><div class="info-tags">` +
    evos.map(n => `<button type="button" class="info-tag pet-target-chip ${sel.has(n)?"on":""}" data-tn="${esc(n)}">${esc(n)}</button>`).join("") + '</div>';
  if (!html) html = '<div class="info-empty">无匹配宠物</div>';
  box.innerHTML = html;
  box.querySelectorAll("[data-tn]").forEach(b => {
    b.onclick = () => {
      const n = b.dataset.tn, arr = getPetAttrTargets();
      cfg.petAttrTargets = arr.includes(n) ? arr.filter(x => x !== n) : arr.concat(n);
      renderPetAttrTargetList($("petattr-picker-search") ? $("petattr-picker-search").value : "");
      savePetAttrTargets(false);
    };
  });
}
function openPetAttrTargetPicker() {
  const s = $("petattr-picker-search"); if (s) s.value = "";
  renderPetAttrTargetList("");
  const m = $("petattr-picker-mask"); if (m) m.classList.add("show");
}
function closePetAttrTargetPicker() { const m = $("petattr-picker-mask"); if (m) m.classList.remove("show"); }
function savePetAttrTargets(recalc) {
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  renderPetAttrTargets();
  if (recalc !== false) { const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n); }
}
function syncPetAttrConds(recalc) {
  const body = $("petattr-body"); if (!body) return;
  const conds = [];
  body.querySelectorAll("[data-pak]").forEach(el => {
    const k = el.dataset.pak, side = el.dataset.side, v = String(el.value||"").trim();
    if (v === "") return;
    let c = conds.find(x => x.k === k);
    if (!c) { c = {k, min:"", max:""}; conds.push(c); }
    c[side] = v;
  });
  if (recalc === true || recalc === "check") {
    const labelMap = {}; PET_ATTR_FILTERS.forEach(([k,label]) => { labelMap[k] = label; });
    const err = findCondRangeError(conds, k => labelMap[k] || k);
    if (err) { toast(err + "，请修改后再应用"); return false; }
  }
  cfg.petAttrConds = conds;
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  const badge = $("petattr-count");
  if (badge) { badge.textContent = conds.length ? ` · ${conds.length}项` : ""; badge.style.display = conds.length ? "" : "none"; }
  if (recalc === true) { const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n); }
}
function bindPetAttrPicker() {
  const btn = $("btn-petattr"); if (!btn) return;
  btn.onclick = openPetAttrPicker;
  if ($("petattr-x")) $("petattr-x").onclick = closePetAttrPicker;
  if ($("petattr-clear")) $("petattr-clear").onclick = () => {
    const body = $("petattr-body");
    if (body) body.querySelectorAll("[data-pak]").forEach(el => { el.value = ""; });
    cfg.petAttrConds = []; cfg.petAttrTargets = [];
    removePetAttrSyncedKws();
    savePetAttrConds(); toast("已清空宠物属性条件");
  };
  if ($("petattr-apply")) $("petattr-apply").onclick = () => {
    if (syncPetAttrConds("check") === false) return;
    syncPetAttrTargetsToCatalog(getPetAttrTargets());
    const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n);
    closePetAttrPicker();
    toast((getPetAttrConds().length || getPetAttrTargets().length) ? "已应用宠物属性筛选" : "已取消宠物属性筛选");
  };
  const m = $("petattr-mask"); if (m) m.addEventListener("click", e => { if (e.target === m) closePetAttrPicker(); });
  if ($("petattr-picker-x")) $("petattr-picker-x").onclick = closePetAttrTargetPicker;
  if ($("petattr-picker-ok")) $("petattr-picker-ok").onclick = () => { closePetAttrTargetPicker(); renderPetAttrTargets(); };
  if ($("petattr-picker-clear")) $("petattr-picker-clear").onclick = () => {
    cfg.petAttrTargets = []; savePetAttrTargets();
    renderPetAttrTargetList($("petattr-picker-search") ? $("petattr-picker-search").value : "");
  };
  if ($("petattr-picker-search")) $("petattr-picker-search").oninput = e => renderPetAttrTargetList(e.target.value);
  const pm = $("petattr-picker-mask"); if (pm) pm.addEventListener("click", e => { if (e.target === pm) closePetAttrTargetPicker(); });
  renderPetAttrConds();
}
function savePetAttrConds() {
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  renderPetAttrConds(); const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n);
}

/* v16.6：把二次筛选所选宠物同步勾选到图鉴对应档位（默认八万年），并即时重算命中 */
let petAttrSyncedKws = Array.isArray(cfg && cfg.petAttrSyncedKws) ? cfg.petAttrSyncedKws.slice() : [];
function savePetAttrSyncedKws() {
  cfg.petAttrSyncedKws = petAttrSyncedKws.slice();
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
}
function removePetAttrSyncedKws() {
  if (!petAttrSyncedKws.length) return;
  petAttrSyncedKws.forEach(n => {
    const i = selected.must.indexOf(n); if (i >= 0) selected.must.splice(i, 1);
    const j = keywords.indexOf(n); if (j >= 0) keywords.splice(j, 1);
    if (!selected.must.includes(n) && !selected.opt.includes(n)) setKwKind(n, null);
  });
  petAttrSyncedKws = [];
  savePetAttrSyncedKws();
  syncFromCatalog();
  try { renderCatalog(); } catch(e) {}
}
/* 关键词集合指纹：只有关键词/匹配模式变了才重算命中，避免每次渲染都全量重算 */
let _hitsKwSig = "";
function kwSignature() {
  return mode + "|" + keywords.join("\u0001") + "|" + optional.join("\u0001");
}
/* 按当前关键词重算已有结果的命中：
   改过关键词后点「过滤」时调用，否则「过滤」会沿用搜索那一刻算好的旧命中，
   新关键词完全不参与判定（看着就像乱出结果）。 */
function recomputeResultsHits(force) {
  const sig = kwSignature();
  if (!force && sig === _hitsKwSig) return;
  _hitsKwSig = sig;
  const map = localDB && localDB.map;
  results.forEach(r => {
    const rec = (map && map.get(String(r && r.sn))) || r;
    if (!rec) return;
    /* 结果缓存里没存 clothes / dinfo（stripResultForCache 删掉了），
       拿它重算会把「服装 / 称号类关键词」误判成不命中 → 只用本地库记录重算 */
    if (rec === r && !r.clothes) return;
    const m = materializeRecord(rec, keywords, optional);
    if (!m) return;
    r.hits = m.hits; r.matched = m.matched; r.opt_matched = m.opt_matched; r.opt_count = m.opt_count;
  });
}
/* 按图鉴当前档位（或八万年）把基础名解析为图鉴条目的完整名，如「帝江」→「八万年·帝江」 */
function petAttrCatalogName(target) {
  const base = petBaseNameOf(target);
  const list = (catalog.pet || []).filter(x => petBaseNameOf(x.name) === base);
  if (!list.length) return String(target || "");
  const g = String(grade || "八万年");
  const hit = list.find(x => x.grade === g) || list.find(x => x.grade === "八万年") ||
              list.find(x => selected.must.includes(x.name)) || list[0];
  return hit ? hit.name : String(target || "");
}
function syncPetAttrTargetsToCatalog(targets) {
  removePetAttrSyncedKws();
  if (!targets || !targets.length) return;
  const before = new Set(selected.must);
  targets.forEach(t => {
    const n = petAttrCatalogName(t);
    const base = petBaseNameOf(n);
    const existing = selected.must.filter(k => petBaseNameOf(k) === base);
    if (existing.includes(n)) return;
    // 已有带年份的图鉴条目则沿用，避免「帝江」与「八万年·帝江」重复出现
    const precise = existing.find(k => kwYearPrefix(k));
    if (precise && !kwYearPrefix(n)) return;
    existing.forEach(k => {
      const i = selected.must.indexOf(k); if (i >= 0) selected.must.splice(i, 1);
      const j = keywords.indexOf(k); if (j >= 0) keywords.splice(j, 1);
      if (!selected.must.includes(k) && !selected.opt.includes(k)) setKwKind(k, null);
    });
    selected.must.push(n);
    setKwKind(n, "normal");
  });
  petAttrSyncedKws = selected.must.filter(k => !before.has(k));
  savePetAttrSyncedKws();
  syncFromCatalog();
  try { renderCatalog(); } catch(e) {}
  recomputeResultsHits();
}

/* ---------- 官方信息弹窗（v13.3）：属性 / 背包 / 宠物 / 外观 / 称号 / 头像框 ---------- */
let infoSn = "", infoTab = "attr";
const INFO_TABS = [["attr","属性"],["bag","背包"],["pet","宠物"],["look","外观"],["title","称号"],["frame","头像框"]];
function infoItemName(id, prefix) { const it = itemMap[String(id)]; return (it && it.name) ? it.name : ((prefix || "物品") + "#" + id); }
function infoTitleName(id) { return titleMap[String(id)] || EMOTION_ID2NAME[String(id)] || ("称号#" + id); }
function infoFrameName(id) { return frameMap[String(id)] || ("头像框#" + id); }
function infoTags(names) {
  if (!names || !names.length) return '<div class="info-empty">无</div>';
  return '<div class="info-tags">' + names.map(n => `<span class="info-tag">${esc(n)}</span>`).join("") + '</div>';
}
/* 宠物属性键名（cfg_petatb.json 清洗后） */
const PET_ATB_NAMES = {
  "269":"宠物能量",
  "270":"宠物能量①",
  "281":"宠物获得经验加成",
  "715":"伤害开关",
  "716":"伤害开关①",
  "717":"伤害开关②",
  "718":"伤害开关③",
  "1320":"护盾",
  "2001":"生命",
  "2003":"生命①",
  "2012":"攻击",
  "2014":"防御",
  "2016":"防御穿透",
  "2018":"暴击",
  "2020":"暴击伤害",
  "2021":"韧性",
  "2023":"暴击伤害减免",
  "2050":"追加伤害",
  "2051":"抵挡伤害",
  "2066":"伤害加成①",
  "2067":"伤害减免①",
  "2068":"对玩家伤害加成",
  "2069":"受玩家伤害减免",
  "2074":"远程伤害增加",
  "2075":"近程伤害增加",
  "2076":"远程伤害减免",
  "2077":"近程伤害减免",
  "2078":"吸血",
  "2101":"护盾穿透",
  "2103":"结界值",
  "2172":"弱点率",
  "2173":"弱点率减免",
  "2174":"弱点伤害",
  "2175":"弱点伤害减免",
  "2241":"护盾②",
  "2242":"伤害浮动上限",
  "2252":"弱点率①",
  "2302":"护盾①",
  "2322":"攻击⑦",
  "2325":"攻击④",
  "2326":"攻击⑥",
  "2327":"攻击⑤",
  "2328":"攻击②",
  "2329":"攻击③",
  "2330":"攻击①",
  "2342":"防御⑦",
  "2345":"防御④",
  "2346":"防御⑥",
  "2347":"防御⑤",
  "2348":"防御②",
  "2349":"防御③",
  "2350":"防御①",
  "2362":"防御穿透⑦",
  "2365":"防御穿透④",
  "2366":"防御穿透⑥",
  "2367":"防御穿透⑤",
  "2368":"防御穿透②",
  "2369":"防御穿透③",
  "2370":"防御穿透①",
  "2382":"暴击①",
  "2402":"韧性①",
  "2462":"暴击伤害增加",
  "2472":"暴击伤害减免①",
  "2482":"远程伤害加成",
  "2492":"远程伤害减免①",
  "2502":"近战伤害加成",
  "2512":"近战伤害减免",
  "2522":"对玩家伤害加成①",
  "2532":"受玩家伤害减免①",
  "2542":"伤害加成",
  "2552":"伤害减免",
  "2565":"追加伤害④",
  "2566":"追加伤害⑥",
  "2567":"追加伤害⑤",
  "2568":"追加伤害②",
  "2569":"追加伤害③",
  "2570":"追加伤害①",
  "2575":"抵挡伤害④",
  "2576":"抵挡伤害⑥",
  "2577":"抵挡伤害⑤",
  "2578":"抵挡伤害②",
  "2579":"抵挡伤害③",
  "2580":"抵挡伤害①",
  "2622":"伤害浮动范围",
  "2632":"伤害浮动上限①",
  "2764":"伤害开关④",
  "2765":"伤害开关⑤",
  "2766":"伤害开关⑥",
  "2767":"伤害开关⑦",
  "10000":"属性转化率",
  "10001":"额外传承技能",
  "10002":"额外等级",
  "10003":"杀怪额外经验",
  "11001":"伐木",
  "11002":"挖矿",
  "11003":"采集",
  "11004":"开锁",
  "11005":"拾取",
  "100000":"所有武器",
  "110100":"横刀",
  "110103":"双爪",
  "110104":"天闪",
  "110200":"斧钺",
  "110400":"杖",
  "110500":"通用武器",
  "110501":"通用武器①",
  "110502":"通用武器②",
  "110600":"通用武器③",
  "110700":"大锤",
  "110800":"重剑",
  "110900":"长枪",
  "111000":"罗伞",
  "111100":"弹弓",
  "111300":"双刀",
  "111400":"掣电铳",
  "111500":"梅花镖",
  "111600":"扫把",
  "111601":"抓钩",
  "111604":"耍旱船",
  "111605":"舞狮",
  "111606":"耍驴船",
  "111607":"耍板凳",
  "111608":"吹唢呐",
  "111609":"吹笙",
  "111610":"舞龙",
  "111611":"铙钹",
  "111612":"蒲扇",
  "111613":"风筝",
  "111614":"龙珠",
  "111615":"枫树枝条",
  "111700":"炸弹",
  "111800":"炸弹①",
  "111900":"连珠铳",
  "112000":"月刃",
  "112100":"太珠",
  "112200":"盾",
  "112300":"弓",
  "112401":"狼王双刀",
  "112402":"熊王锤子",
  "112506":"建造锤",
  "112507":"喷枪",
  "112508":"磁力球",
  "113000":"猫爪",
  "113100":"小浣熊",
  "113200":"御剑",
  "113300":"元戎弩",
  "113301":"手铳",
  "113302":"步弩",
  "113303":"夹弩",
  "113304":"千机弩",
  "113305":"神臂弩",
  "113306":"五雷铳",
  "113307":"排铳",
  "113308":"转轮铳",
  "113309":"魌面",
  "113310":"迅发弩",
  "113311":"双子弩",
  "113400":"穿虹剑",
  "113500":"火炮",
  "113510":"宠物捕捉器",
  "113511":"坐骑捕捉器",
  "113600":"破城锤",
  "114100":"定海神珍",
  "114101":"醉吟琵琶",
  "114102":"停云扇",
  "114103":"青玉笛",
  "114104":"天火弩",
  "114110":"梦魂灯",
  "114227":"神躯外相",
  "114253":"风火轮"
};
let infoPetOpenKey = "", infoPetQcList = [];
function petVal(v) {
  if (v === undefined || v === null || v === "") return "—";
  const n = Number(v);
  return isFinite(n) && String(v).indexOf("/") < 0 ? n.toLocaleString() : String(v);
}
/* 官方 cfg_petatb.json 中 pct=1 的属性均按百分比存（×100），如 近程伤害增加 1790 → 17.90、属性转化率 500 → 5.00 */
const PET_ATB_PCT = new Set([
  "281","1320","2003","2020","2023","2066","2067","2068","2069","2074","2075","2076","2077","2078",
  "2172","2173","2174","2175","2227","2241","2242","2252","2462","2472","2482","2492","2502",
  "2512","2522","2532","2542","2552","2622","2632","10000","10003","10004","100000",
  "110100","110103","110104","110200","110400","110500","110501","110502","110600","110700",
  "110800","110900","111000","111100","111300","111400","111500","111600","111601","111604",
  "111605","111606","111607","111608","111609","111610","111611","111612","111613","111614",
  "111615","111700","111800","111900","112000","112100","112200","112300","112401","112402",
  "112506","112507","112508","113000","113100","113200","113300","113301","113302","113303",
  "113304","113305","113306","113307","113308","113309","113310","113311","113400","113500",
  "113510","113511","113600","114100","114101","114102","114103","114104","114110","114227",
  "114253","200000"
]);
function petAtbVal(k, v) {
  if (PET_ATB_PCT.has(String(k)) && v !== undefined && v !== null && v !== "" &&
      String(v).indexOf("/") < 0 && isFinite(Number(v))) {
    return (Number(v) / 100).toFixed(2);
  }
  return petVal(v);
}
/* 每只宠物的「攻击」「防御穿透」各自按数值降序：最高=大荒，第二高=主元素，其余=其他元素 */
const _petTierCache = (typeof WeakMap === "function") ? new WeakMap() : null;
function petAttrTierOf(p) {
  if (!p || typeof p !== "object") return {};
  if (_petTierCache && _petTierCache.has(p)) return _petTierCache.get(p);
  const atb = p.atb || {}, tier = {};
  ["攻击", "防御穿透"].forEach(prefix => {
    Object.keys(atb).filter(k => (PET_ATB_NAMES[k] || "").startsWith(prefix))
      .sort((a, b) => (Number(atb[b]) || 0) - (Number(atb[a]) || 0))
      .forEach((k, i) => { tier[k] = i === 0 ? "大荒" : (i === 1 ? "主元素" : "其他元素"); });
  });
  if (_petTierCache) _petTierCache.set(p, tier);
  return tier;
}
/* 可选筛选对象：官方 41 只进化宠 + 8 种神兽（名单同 build_catalog.py） */
const PET_TARGET_SHENSHOU = ["应龙","狌狌","火㷰兽","麒麟","三青鸟","祸斗","天狐","刑天"];
const PET_TARGET_EVO = [
  "鲲","夫诸","耳鼠","朏朏","比翼鸟","驺吾","白娘子","嘟噜噜噜噜",
  "龙马","金乌","蛟龙","若木之灵","朱獳","精卫","天狗","居暨",
  "窫窳","玉兔","饕餮","穷奇","毕方","葱聋","食铁兽","鹦䳇",
  "霸下","貔貅","飞廉","白泽","睚眦","鸣蛇","螭吻","蒲牢",
  "狴犴","嘲风","狻猊","帝江","负屃","梦貘","指南车","囚牛","神荼郁垒"
];
const PET_TARGET_STRONG = ["八万年·冲炎·络珠水母"];
function petBaseNameOf(name) { return String(name || "").split("·").pop().trim(); }
/* 进化宠/神兽按基础名匹配（兼容年份前缀），强宠带完整年份名时须精确全名匹配 */
function petTargetMatch(target, petName) {
  const t = String(target || ""), n = String(petName || "");
  return t.indexOf("·") >= 0 ? n === t : petBaseNameOf(n) === t;
}
function getPetAttrTargets() {
  const raw = (cfg && cfg.petAttrTargets) || [];
  return Array.isArray(raw) ? raw.filter(Boolean) : [];
}
function petAttrPetObjs(r) {
  const pi = petDetailSource(r);
  if (!pi) return [];
  return [...(Array.isArray(pi.qcObj) ? pi.qcObj : []), ...(Array.isArray(pi.scObj) ? pi.scObj : [])];
}

/* 宠物属性筛选字段：[标识, 名称, 是否按百分比显示(100 倍存储)] */
const PET_ATTR_FILTERS = [
  ["dh_atk", "大荒·攻击", 1],
  ["dh_pen", "大荒·防御穿透", 1],
  ["main_atk", "主元素·攻击", 1],
  ["main_pen", "主元素·防御穿透", 1],
  ["near", "近程伤害增加/加成", 100],
  ["far", "远程伤害增加/加成", 100],
  ["crit", "暴击伤害/增加", 100],
  ["convert", "属性转化率", 100]
];
const PET_ATTR_KEYS = {
  near: ["2075", "2502"], far: ["2074", "2482"], crit: ["2020", "2462"], convert: ["10000"]
};
function petAttrMetric(p, field) {
  const atb = (p && p.atb) || {};
  if (field === "dh_atk" || field === "main_atk" || field === "dh_pen" || field === "main_pen") {
    const tier = petAttrTierOf(p);
    const want = field.startsWith("dh_") ? "大荒" : "主元素";
    const prefix = field.endsWith("_atk") ? "攻击" : "防御穿透";
    const ks = Object.keys(atb).filter(k => tier[k] === want && (PET_ATB_NAMES[k] || "").startsWith(prefix));
    return ks.length ? Number(atb[ks[0]]) : NaN;
  }
  const vals = (PET_ATTR_KEYS[field] || []).map(k => Number(atb[k])).filter(v => isFinite(v));
  return vals.length ? Math.max(...vals) / 100 : NaN;
}
function getPetAttrConds() {
  const raw = (cfg && cfg.petAttrConds) || [];
  return Array.isArray(raw) ? raw.filter(c => c && (String(c.min||"").trim() !== "" || String(c.max||"").trim() !== "")) : [];
}
function petAttrPass(r) {
  const conds = getPetAttrConds();
  const targets = getPetAttrTargets();
  if (!conds.length && !targets.length) return true;
  let pets = petAttrPetObjs(r);
  // 指定了宠物：须全部拥有；有属性条件时每个所选目标还需有至少一只满足每组条件（仅二次筛选，不写搜索关键词）
  if (targets.length) {
    if (!targets.every(t => pets.some(p => petTargetMatch(t, p.name)))) return false;
    if (!conds.length) return true;
    return conds.every(c => {
      const mn = String(c.min||"").trim() !== "" ? Number(c.min) : null;
      const mx = String(c.max||"").trim() !== "" ? Number(c.max) : null;
      return targets.every(t => pets.some(p => {
        if (!petTargetMatch(t, p.name)) return false;
        const v = petAttrMetric(p, c.k);
        return isFinite(v) && (mn === null || isFinite(mn) && v >= mn) && (mx === null || isFinite(mx) && v <= mx);
      }));
    });
  }
  // 未指定宠物：任意一只满足每组条件即命中
  return conds.every(c => {
    const mn = String(c.min||"").trim() !== "" ? Number(c.min) : null;
    const mx = String(c.max||"").trim() !== "" ? Number(c.max) : null;
    return pets.some(p => {
      const v = petAttrMetric(p, c.k);
      return isFinite(v) && (mn === null || isFinite(mn) && v >= mn) && (mx === null || isFinite(mx) && v <= mx);
    });
  });
}
/* 血脉条目按 ID（首选）或名称对应到骑宠，直接复用骑宠数值 */
function findPetNumForBloodline(name, id, qcList) {
  const list = qcList || infoPetQcList || [];
  if (id !== undefined && id !== null) {
    const byId = list.find(p => p && String(p.id) === String(id));
    if (byId) return byId;
  }
  const nm = String(name || "");
  const byName = list.find(p => p && p.name === nm);
  if (byName) return byName;
  const base = kwBaseName(nm);
  return base ? (list.find(p => p && kwBaseName(p.name || "") === base) || null) : null;
}
function infoPetPanelHtml(item, group, xmId, qcList) {
  if (group === "xm") {
    const matched = findPetNumForBloodline(item, xmId, qcList);
    if (matched) return infoPetPanelHtml(matched, "qc");
    return `<div class="pet-panel-head">${esc(item)}<span class="pet-panel-fv">宠物血脉</span></div>` +
      `<div class="info-kv-grid"><div class="info-kv"><span>血脉 ID</span><b>${xmId !== undefined && xmId !== null ? esc(String(xmId)) : "—"}</b></div></div>` +
      `<div class="info-empty">骑宠列表中未找到对应数值</div>`;
  }
  const p = item || {};
  const rows = [
    ["战力", p.fv], ["等级", p.lv], ["亲密度", p.dec], ["健康", p.health],
    ["生命", p.life], ["饱食", p.hunger], ["活跃", p.act], ["经验", p.exp],
    ["稀有度", p.rare], ["技能数", p.skillCt], ["进食点", p.eatAll], ["宠物 ID", p.id]
  ].filter(([,v]) => v !== undefined && v !== null && v !== "")
   .map(([k,v]) => `<div class="info-kv"><span>${k}</span><b>${esc(petVal(v))}</b></div>`).join("");
  // 分组优先级：所有攻击 → 防御穿透 → 伤害加成 → 近程伤害增加 → 远程伤害增加 → 暴击伤害 → 防御 → 其余，组内按数值降序
  const atbRank = k => {
    const nm = PET_ATB_NAMES[k] || "";
    if (/^攻击/.test(nm)) return 0;
    if (/^防御穿透/.test(nm)) return 1;
    if (nm.indexOf("伤害加成") >= 0) return 2;
    if (/近程伤害增加|近战伤害增加/.test(nm)) return 3;
    if (nm.indexOf("远程伤害增加") >= 0) return 4;
    if (nm.indexOf("暴击伤害") >= 0) return 5;
    if (/^防御/.test(nm)) return 6;
    return 7;
  };
  const atbSortVal = k => {
    const n = Number(p.atb[k]);
    return isFinite(n) ? (PET_ATB_PCT.has(String(k)) ? n / 100 : n) : -Infinity;
  };
  const atbKeys = Object.keys(p.atb || {});
  const byRankThenVal = (a, b) => {
    const ra = atbRank(a), rb = atbRank(b);
    if (ra !== rb) return ra - rb;
    return atbSortVal(b) - atbSortVal(a);
  };
  // 攻击 / 防御穿透各自按数值降序：最高=大荒属性，第二高=主元素属性，其余=其他元素属性
  const tierOf = petAttrTierOf(p);
  const atbRowHtml = k =>
    `<div class="info-kv"><span>${esc(PET_ATB_NAMES[k] || ("属性#" + k))}</span><b>${esc(petAtbVal(k, p.atb[k]))}</b></div>`;
  let atbRows = "";
  [["大荒", "大荒属性", "tier-dh"], ["主元素", "主元素属性", "tier-main"], ["其他元素", "其他元素属性", "tier-other"]].forEach(([tier, label, cls]) => {
    const ks = atbKeys.filter(k => tierOf[k] === tier).sort(byRankThenVal);
    if (ks.length) atbRows += `<div class="pet-panel-sub ${cls}">${label}</div><div class="info-kv-grid">${ks.map(atbRowHtml).join("")}</div>`;
  });
  const restAtb = atbKeys.filter(k => !tierOf[k]).sort(byRankThenVal);
  if (restAtb.length) atbRows += `<div class="pet-panel-sub">其它属性</div><div class="info-kv-grid">${restAtb.map(atbRowHtml).join("")}</div>`;
  const eatRows = Object.keys(p.eat || {}).map(k =>
    `<div class="info-kv"><span>${esc(PET_ATB_NAMES[k] || ("进食#" + k))}</span><b>${esc(petAtbVal(k, p.eat[k]))}</b></div>`).join("");
  if (!rows && !atbRows && !eatRows) {
    return `<div class="pet-panel-head">${esc(p.name || "宠物")}</div>` +
      `<div class="info-empty">该账号详情暂无宠物数值，请点「开始搜索」自动补全详情后再查看</div>`;
  }
  let html = `<div class="pet-panel-head">${esc(p.name || "宠物")}` +
    (p.fv !== undefined && p.fv !== null ? `<span class="pet-panel-fv">战力 ${esc(petVal(p.fv))}</span>` : "") + `</div>`;
  if (rows) html += `<div class="info-kv-grid">${rows}</div>`;
  if (atbRows) html += `<div class="pet-panel-sub">宠物属性</div>${atbRows}`;
  if (eatRows) html += `<div class="pet-panel-sub">进食属性</div><div class="info-kv-grid">${eatRows}</div>`;
  return html;
}
function infoPetTags(list, group, xmIds, qcList) {
  if (!list || !list.length) return '<div class="info-empty">无</div>';
  return '<div class="info-tags">' + list.map((item, idx) => {
    const key = group + "|" + idx, open = infoPetOpenKey === key;
    const name = typeof item === "string" ? item : (item.name || "");
    const chip = `<button type="button" class="info-tag pet-tag ${open?"on":""}" data-pet-key="${esc(key)}">${esc(name)} ${open?"▴":"▾"}</button>`;
    return chip + (open ? `<div class="pet-detail-panel">${infoPetPanelHtml(item, group, xmIds && xmIds[idx], qcList)}</div>` : "");
  }).join("") + '</div>';
}
function fmtAtbVal(k, v) {
  if (v === undefined || v === null || !isFinite(Number(v))) return "—";
  const label = ATTR_LABEL[k] || "", num = Number(v);
  return /%/.test(label) ? (Math.round(num * 100) / 100) + "%" : String(num);
}
function infoDetailFor(sn) {
  const key = String(sn);
  const rec = localDB.map.get(key);
  const r = (results || []).find(x => String(x.sn) === key) || {};
  return {
    dinfo: (rec && rec.dinfo) || r.dinfo || null,
    atb: (rec && rec.atb) || r.atb || {},
    elem: (rec && rec.elem) || r.elem || null,
    titleIds: (rec && rec.titleIds) || r.titleIds || []
  };
}
function renderInfoModal() {
  const tabs = $("info-tabs"), body = $("info-body");
  if (!tabs || !body) return;
  if (!tabs.dataset.built) {
    tabs.innerHTML = INFO_TABS.map(([k, label]) => `<button type="button" data-itab="${k}">${label}</button>`).join("");
    tabs.dataset.built = "1";
    tabs.querySelectorAll("button").forEach(b => { b.onclick = () => { infoTab = b.dataset.itab; renderInfoModal(); }; });
  }
  tabs.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.itab === infoTab));
  const d = infoDetailFor(infoSn);
  if (!d.dinfo) {
    body.innerHTML = '<div class="empty">该账号详情还没有新版扩展数据（背包/宠物/外观/称号/头像框），请点「开始搜索」自动补全详情后再查看</div>';
    return;
  }
  const di = d.dinfo;
  let html = "";
  if (infoTab === "attr") {
    html += '<div class="info-note">数据与官方详情「个人信息」一致</div>';
    const extra = [];
    if (d.atb.Sex !== undefined) extra.push(["性别", ({1:"女",2:"男"})[Number(d.atb.Sex)] || d.atb.Sex]);
    if (d.atb.PlayerNation !== undefined) extra.push(["阵营", ({1:"南山",2:"西山",3:"东山"})[Number(d.atb.PlayerNation)] || "无"]);
    if (d.elem) extra.push(["元素庇护", d.elem.full || d.elem.short || ""]);
    ATTR_GROUPS.forEach((gr, gi) => {
      html += `<div class="attr-group-title">${gr.g}</div><div class="info-kv-grid">`;
      gr.items.forEach(([k, label]) => {
        const has = d.atb[k] !== undefined && d.atb[k] !== null;
        html += `<div class="info-kv"><span>${label}</span><b>${has ? esc(fmtAtbVal(k, d.atb[k])) : "—"}</b></div>`;
      });
      if (gi === 0) extra.forEach(([label, val]) => { html += `<div class="info-kv"><span>${label}</span><b>${esc(val)}</b></div>`; });
      html += '</div>';
    });
  } else if (infoTab === "bag") {
    const b = di.bag || {w:[], e:[], i:[]};
    const weapons = (b.w || []).map(id => infoItemName(id));
    const equips = (b.e || []).map(id => infoItemName(id));
    const items = (b.i || []).map(([id, n]) => infoItemName(id) + (Number(n) > 1 ? " ×" + n : ""));
    html += `<div class="info-note">数据与官方详情「装备道具」一致</div>`;
    html += `<div class="info-sum"><div><b>${weapons.length}</b><small>武器</small></div><div><b>${equips.length}</b><small>防具</small></div><div><b>${items.length}</b><small>道具</small></div></div>`;
    html += `<div class="attr-group-title">武器（${weapons.length}）</div>` + infoTags(weapons);
    html += `<div class="attr-group-title">防具（${equips.length}）</div>` + infoTags(equips);
    html += `<div class="attr-group-title">道具（${items.length}）</div>` + infoTags(items);
  } else if (infoTab === "pet") {
    const p = di.petInfo || {qc:[], sc:[], xm:[]};
    const xmList = p.xm || [];
    const qcList = (p.qcObj && p.qcObj.length) ? p.qcObj : (p.qc || []).map(n => ({name:n}));
    const scList = (p.scObj && p.scObj.length) ? p.scObj : (p.sc || []).map(n => ({name:n}));
    infoPetQcList = qcList;
    html += `<div class="info-note">数据与官方详情「宠物」一致，点击任意宠物可展开数值面板（血脉数值取自对应骑宠）</div>`;
    html += `<div class="info-sum"><div><b>${xmList.length}</b><small>宠物血脉</small></div><div><b>${qcList.length}</b><small>骑宠</small></div><div><b>${scList.length}</b><small>侍从</small></div></div>`;
    html += `<div class="attr-group-title">宠物血脉（${xmList.length}）</div>` + infoPetTags(xmList, "xm", p.xmIds, qcList);
    html += `<div class="attr-group-title">骑宠（${qcList.length}）</div>` + infoPetTags(qcList, "qc");
    html += `<div class="attr-group-title">侍从（${scList.length}）</div>` + infoPetTags(scList, "sc");
  } else if (infoTab === "look") {
    const l = di.look || {fx:[],yf:[],bs:[],ys:[],wp:[],custom:[]};
    const fx = (l.fx||[]).map(id => infoItemName(id, "时装")), yf = (l.yf||[]).map(id => infoItemName(id, "时装")), bs = (l.bs||[]).map(id => infoItemName(id, "时装")), ys = (l.ys||[]).map(id => infoItemName(id, "时装"));
    const wp = (l.wp||[]).map(id => weaponSkinMap[String(id)] || ("幻兵#" + id));
    const clothTotal = fx.length + yf.length + bs.length + ys.length;
    html += `<div class="info-note">数据与官方详情「外观」一致</div>`;
    html += `<div class="info-sum"><div><b>${clothTotal}</b><small>时装解锁</small></div><div><b>${wp.length}</b><small>幻兵解锁</small></div><div><b>${(l.custom||[]).length}</b><small>种族解锁</small></div></div>`;
    const pd = l.achieve && l.achieve.petDecor, pp = l.achieve && l.achieve.phantomPet;
    html += `<div class="attr-group-title">收集进度</div><div class="info-sum">` +
      `<div><b>${pd ? (pd[0] + "/" + pd[1]) : "—"}</b><small>宠物饰品</small></div>` +
      `<div><b>${pp ? (pp[0] + "/" + pp[1]) : "—"}</b><small>幻宠</small></div>` + `</div>`;
    if (!pd && !pp) html += `<div class="info-note">该账号详情为旧版，点「开始搜索」自动补全后可显示宠物饰品与幻宠进度</div>`;
    html += `<div class="attr-group-title">时装·发型（${fx.length}）</div>` + infoTags(fx);
    html += `<div class="attr-group-title">时装·服饰（${yf.length}）</div>` + infoTags(yf);
    html += `<div class="attr-group-title">时装·背饰（${bs.length}）</div>` + infoTags(bs);
    html += `<div class="attr-group-title">时装·腰饰（${ys.length}）</div>` + infoTags(ys);
    html += `<div class="attr-group-title">已解锁幻兵（${wp.length}）</div>` + infoTags(wp);
    html += `<div class="attr-group-title">已解锁种族（${(l.custom||[]).length}${l.customCt ? "，官方 " + esc(l.customCt) : ""}）</div>` + infoTags((l.custom||[]).map(id => "种族#" + id));
  } else if (infoTab === "title") {
    const ids = (d.titleIds || []).filter(id => Number(id) !== 325);
    html += `<div class="info-note">数据与官方详情「成就 · 称号」一致（官方会过滤已删除的 325 号称号）</div>`;
    html += `<div class="attr-group-title">称号 ${ids.length} 个${di.titleCt ? "（官方 " + esc(di.titleCt) + "）" : ""}</div>`;
    html += infoTags(ids.map(infoTitleName));
  } else if (infoTab === "frame") {
    const ids = di.frames || [];
    html += `<div class="info-note">数据与官方详情「成就 · 头像框」一致</div>`;
    html += `<div class="attr-group-title">头像框 ${ids.length} 个${di.frameCt ? "（官方 " + esc(di.frameCt) + "）" : ""}</div>`;
    html += infoTags(ids.map(infoFrameName));
  }
  body.innerHTML = html;
  body.querySelectorAll(".pet-tag").forEach(b => {
    b.onclick = () => {
      const key = b.dataset.petKey;
      infoPetOpenKey = (infoPetOpenKey === key) ? "" : key;
      renderInfoModal();
    };
  });
}
function openInfoModal(sn, tab) {
  infoSn = String(sn); infoTab = tab || "attr"; infoPetOpenKey = "";
  const m = $("info-mask"); if (m) m.classList.add("show");
  renderInfoModal();
}
function closeInfoModal() { const m = $("info-mask"); if (m) m.classList.remove("show"); }
function bindInfoModal() {
  const m = $("info-mask"); if (!m) return;
  const x = $("info-x"); if (x) x.onclick = closeInfoModal;
  const ok = $("info-ok"); if (ok) ok.onclick = closeInfoModal;
  m.addEventListener("click", e => { if (e.target === m) closeInfoModal(); });
}

/* ---------- 平台多选 ---------- */
const PC_OPTIONS = [
  {v:"and_qq", label:"安卓QQ"}, {v:"and_wx", label:"安卓微信"},
  {v:"ios_qq", label:"iOS QQ"}, {v:"ios_wx", label:"iOS微信"}
];
function getPcSet() {
  // 返回 Set；空 Set 表示全部平台
  const raw = ($("pc") && $("pc").value) || "all";
  if (raw === "all" || !raw) return new Set();
  return new Set(raw.split(",").filter(Boolean));
}
function pcLabel() {
  const set = getPcSet();
  if (!set.size) return "全部平台";
  if (set.size === PC_OPTIONS.length) return "全部平台";
  const names = PC_OPTIONS.filter(o => set.has(o.v)).map(o => o.label);
  return names.length > 2 ? (`已选 ${names.length} 个平台`) : names.join("+");
}
function refreshPcUI() {
  const btn = $("pc-btn"); if (btn) btn.textContent = pcLabel();
}
function openPcPicker() {
  const set = getPcSet();
  const all = $("pc-all");
  if (all) all.checked = set.size === 0;
  PC_OPTIONS.forEach(o => { const el = $("pc-"+o.v); if (el) el.checked = set.has(o.v); });
  const m = $("pc-mask"); if (m) m.classList.add("show");
}
function closePcPicker() { const m = $("pc-mask"); if (m) m.classList.remove("show"); }
function applyPcPicker() {
  const all = $("pc-all") && $("pc-all").checked;
  const chosen = all ? [] : PC_OPTIONS.filter(o => $("pc-"+o.v) && $("pc-"+o.v).checked).map(o => o.v);
  const input = $("pc");
  if (input) input.value = chosen.length ? chosen.join(",") : "all";
  refreshPcUI();
  closePcPicker();
  toast(chosen.length ? ("已选 "+chosen.length+" 个平台，点「过滤」生效") : "已选全部平台，点「过滤」生效");
}
function initPcPicker() {
  const btn = $("pc-btn"); if (btn) btn.onclick = openPcPicker;
  if ($("pc-x")) $("pc-x").onclick = closePcPicker;
  if ($("pc-cancel")) $("pc-cancel").onclick = closePcPicker;
  if ($("pc-apply")) $("pc-apply").onclick = applyPcPicker;
  const all = $("pc-all");
  if (all) all.onchange = () => {
    if (all.checked) PC_OPTIONS.forEach(o => { const el = $("pc-"+o.v); if (el) el.checked = false; });
  };
  PC_OPTIONS.forEach(o => {
    const el = $("pc-"+o.v); if (!el) return;
    el.onchange = () => { if (el.checked && all) all.checked = false; };
  });
  const m = $("pc-mask");
  if (m) m.addEventListener("click", e => { if (e.target === m) closePcPicker(); });
  refreshPcUI();
}

/* ---------- 区服多选（选项从当前结果动态提取） ---------- */
function getZoneSet() {
  const raw = ($("zone") && $("zone").value) || "all";
  if (raw === "all" || !raw) return new Set();
  return new Set(raw.split("|").filter(Boolean));
}
function zoneLabel() {
  const set = getZoneSet();
  if (!set.size) return "全部区服";
  return "已选 " + set.size + " 个区服";
}
function refreshZoneUI() {
  const btn = $("zone-btn"); if (btn) btn.textContent = zoneLabel();
}
// 把 server 规范化为「区号·渠道」，忽略 iOS/安卓：1·安卓·微信 / 1·iOS·微信 → 1·微信
function zoneKeyOf(server) {
  const s = String(server||"").trim();
  const m = s.match(/^(\d+)\s*·\s*(?:iOS|安卓)\s*·\s*(微信|QQ)$/i);
  if (m) return m[1] + "·" + m[2];
  return s; // 已是「区号·渠道」或其他格式，原样返回
}
let zoneChannel = "all"; // 弹窗内渠道筛选：all / wx / qq
let zoneMergeMode = ""; // v16.9：合区查询模式 "" / "wx" / "qq"
let _mergeGroupsCache = null;
function mergeGroupsFor(mode, kw) {
  if (!_mergeGroupsCache) {
    _mergeGroupsCache = {wx:[], qq:[]};
    ["wx","qq"].forEach(md => {
      const rows = (window.MERGE_ZONES && window.MERGE_ZONES[md]) || [];
      const ch = md === "wx" ? "微信" : "QQ";
      _mergeGroupsCache[md] = rows.map((row, idx) => {
        const members = [];
        String(row).split("/").forEach(part => {
          const t = part.trim(), m = t.match(/(\d+)/);
          if (m) members.push({num:m[1], key:m[1]+"·"+ch, label:t});
        });
        return {idx:idx+1, row:String(row), members};
      });
    });
  }
  const groups = _mergeGroupsCache[mode] || [];
  const k = String(kw||"").trim();
  return k ? groups.filter(g => g.row.indexOf(k) >= 0) : groups;
}
let zoneSearch = ""; // 弹窗内区服搜索关键词
let zoneSelected = null; // 弹窗内勾选状态（Set），打开时从 zone 输入初始化，搜索过滤不丢失
function collectZones() {
  // 从当前结果统计出现过的区服（区号·渠道），按渠道分组、区号数字排序
  const map = new Map();
  results.forEach(r => {
    const k = zoneKeyOf(r.server); if (!k) return;
    map.set(k, (map.get(k)||0)+1);
  });
  return [...map.entries()].sort((a,b) => {
    // 微信在前，QQ在后（两侧判断方式保持一致）
    const ca = a[0].endsWith("·微信") ? 0 : 1;
    const cb = b[0].endsWith("·微信") ? 0 : 1;
    if (ca !== cb) return ca - cb;
    // 区号按数字升序
    const na = Number((a[0].match(/^(\d+)/)||[])[1]||0);
    const nb = Number((b[0].match(/^(\d+)/)||[])[1]||0);
    return na - nb;
  });
}
function openZonePicker(init) {
  const list = $("zone-list"); if (!list) return;
  const zsi = $("zone-search-input"); if (zsi && zsi.value !== zoneSearch) zsi.value = zoneSearch;
  const zcb = document.querySelector('[data-clear="zone-search-input"]');
  if (zcb) zcb.style.display = (zsi && zsi.value) ? "" : "none";
  const allZones = collectZones();
  let zones = zoneChannel === "all" ? allZones : allZones.filter(([k]) =>
    zoneChannel === "wx" ? k.endsWith("·微信") : k.endsWith("·QQ"));
  const kw = zoneSearch.trim();
  if (kw) zones = zones.filter(([k]) => zoneKeyDisplay(k).includes(kw) || k.includes(kw)); // 区号/文字模糊搜索（含「互通N区」）
  // 首次打开从 zone 输入初始化勾选；重绘（搜索/切渠道）时保留已有勾选
  if (init || !zoneSelected) zoneSelected = getZoneSet();
  if (zoneMergeMode) {
    const groups = mergeGroupsFor(zoneMergeMode, kw);
    list.innerHTML = groups.length ? groups.map(g => {
      const allIn = g.members.length > 0 && g.members.every(m => zoneSelected.has(m.key));
      return `<div class="merge-group"><div class="merge-group-h"><b>${zoneMergeMode==="wx"?"微信":"QQ"}合区第 ${g.idx} 组（${g.members.length} 个区服）</b><button type="button" class="btn secondary merge-pick ${allIn?"on":""}" data-gi="${g.idx}" style="padding:3px 8px;font-size:11px">${allIn?"取消本组":"选本组"}</button></div><div class="merge-group-b">${g.members.map(m=>`<span class="info-tag ${zoneSelected.has(m.key)?"on":""}">${esc(m.label)}</span>`).join("")}</div></div>`;
    }).join("") : '<div class="notice-empty">没有匹配的合区组，试试输入区号</div>';
    list.querySelectorAll(".merge-pick").forEach(b => b.onclick = () => {
      const g = groups.find(x => x.idx === Number(b.dataset.gi));
      if (!g) return;
      const allIn = g.members.length > 0 && g.members.every(m => zoneSelected.has(m.key));
      g.members.forEach(m => { if (allIn) zoneSelected.delete(m.key); else zoneSelected.add(m.key); });
      openZonePicker();
      toast(allIn ? "已取消本组区服" : ("已选本组 " + g.members.length + " 个区服，点「确定」后点「过滤」生效"));
    });
    const cnt = $("zone-count");
    if (cnt) cnt.textContent = `匹配 ${groups.length} 组合区 · 已选 ${zoneSelected.size} 个区服`;
    const m = $("zone-mask"); if (m) m.classList.add("show");
    return;
  }
  if (!allZones.length) {
    list.innerHTML = '<div class="notice-empty">当前没有搜索结果。<br>请先搜索，再从结果里勾选区服。</div>';
  } else if (!zones.length) {
    list.innerHTML = '<div class="notice-empty">'+(kw?"没有匹配的区服。":"该渠道下没有区服。")+'</div>';
  } else {
    list.innerHTML = zones.map(([s,n]) =>
      '<label class="pc-opt"><input type="checkbox" class="zone-cb" value="'+esc(s)+'"'+(zoneSelected.has(s)?" checked":"")+'><span>'+esc(zoneKeyDisplay(s))+'</span><span style="margin-left:auto;color:var(--muted);font-size:11px">'+n+' 个</span></label>'
    ).join("");
    list.querySelectorAll(".zone-cb").forEach(cb => cb.onchange = () => {
      if (cb.checked) zoneSelected.add(cb.value); else zoneSelected.delete(cb.value);
    });
  }
  const cnt = $("zone-count");
  if (cnt) cnt.textContent = allZones.length ? ((kw||zoneChannel!=="all") ? ("匹配 "+zones.length+" / "+allZones.length) : ("共 "+allZones.length+" 个区服")) : "";
  const m = $("zone-mask"); if (m) m.classList.add("show");
}
function closeZonePicker() { const m = $("zone-mask"); if (m) m.classList.remove("show"); }
function applyZonePicker() {
  const chosen = zoneSelected ? [...zoneSelected] : [];
  const input = $("zone");
  if (input) input.value = chosen.length ? chosen.join("|") : "all";
  refreshZoneUI();
  closeZonePicker();
  toast(chosen.length ? ("已选 "+chosen.length+" 个区服，点「过滤」生效") : "已选全部区服，点「过滤」生效");
}
function initZonePicker() {
  const btn = $("zone-btn"); if (btn) btn.onclick = () => { zoneSelected = null; openZonePicker(true); };
  if ($("zone-x")) $("zone-x").onclick = closeZonePicker;
  if ($("zone-cancel")) $("zone-cancel").onclick = closeZonePicker;
  if ($("zone-apply")) $("zone-apply").onclick = applyZonePicker;
  if ($("zone-all")) $("zone-all").onclick = () => {
    document.querySelectorAll("#zone-list .zone-cb").forEach(cb => { cb.checked = true; if (zoneSelected) zoneSelected.add(cb.value); });
  };
  if ($("zone-none")) $("zone-none").onclick = () => {
    document.querySelectorAll("#zone-list .zone-cb").forEach(cb => cb.checked = false);
    if (zoneSelected) zoneSelected.clear();
  };
  document.querySelectorAll("[data-zm]").forEach(b => b.onclick = () => {
    const zm = b.dataset.zm;
    zoneMergeMode = (zoneMergeMode === zm) ? "" : zm;
    document.querySelectorAll("[data-zm]").forEach(x => x.classList.toggle("on", x.dataset.zm === zoneMergeMode));
    openZonePicker();
  });
  const zsi = $("zone-search-input");
  if (zsi) zsi.oninput = () => { zoneSearch = zsi.value || ""; openZonePicker(); };
  /* v16.13：文本输入框红 × 清空 + 神兵等级清空 */
  document.querySelectorAll("[data-clear]").forEach(b => b.onclick = () => {
    const el = $(b.dataset.clear); if (!el) return;
    el.value = ""; b.style.display = "none";
    if (b.dataset.clear === "zone-search-input") { zoneSearch = ""; openZonePicker(); }
    el.focus();
  });
  ["kw","opt","zone-search-input"].forEach(id => {
    const el = $(id), btn = document.querySelector('[data-clear="'+id+'"]');
    if (el && btn) {
      el.addEventListener("input", () => { btn.style.display = el.value ? "" : "none"; });
      btn.style.display = el.value ? "" : "none";
    }
  });
  if ($("sb-clear")) $("sb-clear").onclick = e => {
    e.preventDefault(); e.stopPropagation();
    SHENBING_FIELDS.forEach(([k]) => {
      const mn = $("sb_"+k+"_min"), mx = $("sb_"+k+"_max");
      if (mn) mn.value = ""; if (mx) mx.value = "";
    });
    refreshSbCount(); saveResultCache();
  };
  document.querySelectorAll("#zone-channel-seg button").forEach(b => b.onclick = () => {
    document.querySelectorAll("#zone-channel-seg button").forEach(x => x.classList.remove("on"));
    b.classList.add("on");
    zoneChannel = b.dataset.zc || "all";
    zoneMergeMode = "";
    document.querySelectorAll("[data-zm]").forEach(x => x.classList.remove("on"));
    openZonePicker(); // 按渠道重绘列表，保留已勾选状态
  });
  const m = $("zone-mask");
  if (m) m.addEventListener("click", e => { if (e.target === m) closeZonePicker(); });
  refreshZoneUI();
}

function briefPass(role) {
  const b = roleBrief(role);
  const stage = $("stage").value, pcSet = getPcSet();
  const pmin = Number($("pmin").value||0), pmax = Number($("pmax").value||0);
  const pminPrice = Number($("priceMin").value||0), pmaxPrice = Number($("priceMax").value||0);
  if (stage === "buy" && Number(b.status) !== 400) return false;
  if (stage === "announce" && Number(b.status) !== 300) return false;
  if (pcSet.size) {
    const pf = String(b.platform||"").toLowerCase(), ch = String(b.channel||"").toLowerCase();
    if (!pcSet.has(pf+"_"+ch)) return false;
  }
  if (pmin && Number(b.power||0) < pmin) return false;
  if (pmax && Number(b.power||0) > pmax) return false;
  if (pminPrice && Number(b.price||0) < pminPrice) return false;
  if (pmaxPrice && Number(b.price||0) > pmaxPrice) return false;
  return true;
}

/* ---------- 搜索 ---------- */
function setBusy(b) {
  searching = b;
  $("btn-search").disabled = b;
  $("btn-stop").disabled = !b; $("btn-pause").disabled = !b;
  if ($("btn-retry-failed")) $("btn-retry-failed").disabled = b;
  if ($("btn-db-full")) $("btn-db-full").disabled = b;
  if (!b) { paused = false; $("btn-pause").textContent = "暂停搜索"; $("btn-pause").classList.remove("green"); $("btn-pause").classList.add("secondary"); }
}
function waitIfPaused() {
  return new Promise(res => {
    const t = setInterval(() => {
      if (!paused || cancel) { clearInterval(t); res(); }
    }, 120);
  });
}
function togglePause() {
  if (!searching) return;
  paused = !paused;
  const btn = $("btn-pause");
  btn.textContent = paused ? "继续搜索" : "暂停搜索";
  btn.classList.toggle("green", paused);
  btn.classList.toggle("secondary", !paused);
  if (paused) {
    if (typeof collected !== "undefined" && collected && collected.length) {
      results = collected.slice();
      $("bar").style.width = "100%";
      renderResults();
    }
    setStatus("已暂停 · " + (searchProgressText || "搜索中"), results.length || "");
    notifyStop();
    toast("已暂停，再点继续恢复");
  } else {
    if (!results.length) setStatus(searchProgressText || "继续搜索", "");
    toast("继续搜索");
  }
}
let searchProgressText = "";
async function doSearch(allSearch, forceRefresh) {
  if (searching) return;
  await favsReady;
  await loadLocalDB();
  // 没选任何关键词时自动按「全部搜索」处理
  const noKw = keywords.length === 0;
  if (noKw) allSearch = true;
  const loggedIn = isLoggedIn();
  // 本地库低于阈值：自动触发一次全量补全（抓全部公示账号的详情），本次启动只自动一次
  let autoFull = false;
  if (loggedIn && !forceRefresh && localDB.map.size < LOCAL_DB_AUTO_FULL_MIN && !sessionAutoFullAt) {
    forceRefresh = true; autoFull = true; sessionAutoFullAt = Date.now();
  }
  clearResultCache(false);
  cancel = false; paused = false; setBusy(true); results = []; collected = []; renderResults();
  // 本地库已有数据：先秒出本地结果，再同步列表与详情，完成后自动刷新
  if (localDB.map.size) {
    results = buildLocalResults(allSearch); searchedOnce = true;
    renderResults();
    setStatus(`本地结果 ${results.length} · 正在同步最新列表…`, results.length);
  }
  const workers = Math.max(1, Math.min(64, Number(cfg.workers || 32)));
  const maxPages = Number(cfg.pages || 0);
  let listMap = new Map(), listComplete = false, found = 0, page = 0, pageSize = 100, context = null;
  let hitInfo = "";
  const setProgress = (main, barPct) => {
    searchProgressText = main;
    if (paused) return;
    setStatus(main, hitInfo);
    if (barPct !== undefined) $("bar").style.width = Math.max(0, Math.min(100, barPct)) + "%";
  };
  // 本次启动 1 分钟内刚完整同步过列表：直接秒出本地结果；重启后首次点击一定会重新同步
  // 例外：本地库还有记录缺新版详情（属性/背包/宠物/外观/称号/头像框）时不能直接复用，必须补拉详情
  const detailMissingInDB = Array.from(localDB.map.values()).some(rec => !rec._gone && !hasFullDetail(rec));
  if (loggedIn && !forceRefresh && localDB.map.size && sessionFullSyncAt && (Date.now() - sessionFullSyncAt < 60000) && !detailMissingInDB) {
    results = buildLocalResults(allSearch); searchedOnce = true;
    updateFilterStatus(`完成 · 本地库 ${localDB.map.size}（1 分钟内已同步）`);
    $("bar").style.width = "100%";
    notifyStop(); setBusy(false);
    updateLocalDBInfo();
    renderResults();
    saveResultCache();
    return;
  }
  notifyStart("搜索中 · 正在拉取列表");
  try {
    /* 阶段 1：拉当前在售/公示列表（接口 pageSize 上限 30；context 里带 Skip，可并行翻页） */
    if (loggedIn) {
      setStatus("正在拉取列表…", ""); $("bar").style.width = "0%";
      const LIST_PAGE = 30;
      const addRoles = list => {
        (list || []).forEach(role => { const b = roleBrief(role); if (b.sn) listMap.set(String(b.sn), b); });
      };
      const d0 = await api("QueryRoleSummary", {gameID:GAMEID, pageSize:LIST_PAGE, sSort:"sort_rank=desc"}, 20000);
      const l0 = parseJson(d0.roleList, []) || [];
      addRoles(l0); found = listMap.size; page = 1;
      let listTs = 0;
      try {
        const c = d0.context;
        let str = typeof c === "string" ? c : "";
        if (!str && c && c.length) {
          try { str = new TextDecoder().decode(new Uint8Array(c)); }
          catch(e) { str = String.fromCharCode.apply(null, c); }
        }
        listTs = Number((JSON.parse(str) || {}).Ts || 0);
      } catch(e) { listTs = 0; }
      if (d0.isEnd || !l0.length) {
        listComplete = true;
      } else if (listTs) {
        /* 并行：按 Skip = 30,60,90... 同时取多页，把 2 分钟的翻页压缩到十几秒 */
        const ctxFor = skip => {
          const str = JSON.stringify({Skip: skip, Ts: listTs});
          const out = []; for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i));
          return out;
        };
        const conc = Math.max(4, Math.min(16, workers));
        const known = Math.max(localDB.map.size + 300, 300);
        let limitSkip = Math.ceil(known / LIST_PAGE) * LIST_PAGE;
        if (maxPages) limitSkip = Math.min(limitSkip, maxPages * LIST_PAGE);
        // page 0 已取；nextPage 是下一个要取的页号（页号 p 对应 Skip = p * LIST_PAGE）
        let nextPage = 1, pageErr = 0, maxFullSkip = (l0.length >= LIST_PAGE ? 0 : -1), listEnded = false;
        let totalPages = Math.max(1, Math.ceil(limitSkip / LIST_PAGE));
        const fetchPage = async skip => {
          for (let attempt = 0; attempt < 2; attempt++) {
            if (cancel) return null;
            try {
              const d = await api("QueryRoleSummary", {gameID:GAMEID, pageSize:LIST_PAGE, sSort:"sort_rank=desc", context:ctxFor(skip)}, 20000);
              return {skip, list:parseJson(d.roleList, []) || [], end:!!d.isEnd};
            } catch(e) { if (attempt === 1) { pageErr++; return null; } }
          }
          return null;
        };
        const updateListUI = () => {
          found = listMap.size;
          const done = Math.min(nextPage, totalPages);
          setProgress(`拉取列表 ${found}（${done}/${totalPages} 页）`, Math.min(95, done / totalPages * 100));
          notifyUpdate(`拉取列表 ${found}`, done, totalPages);
        };
        updateListUI();
        while (!cancel && nextPage < totalPages) {
          if (paused) { await waitIfPaused(); continue; }
          const batchPages = [];
          for (let p = nextPage; p < totalPages && batchPages.length < conc; p++) batchPages.push(p);
          const res = await Promise.all(batchPages.map(p => fetchPage(p * LIST_PAGE)));
          res.forEach((r, i) => {
            if (!r) return;
            if (r.end) listEnded = true;
            if (!r.list.length) return;
            addRoles(r.list);
            if (r.list.length >= LIST_PAGE) maxFullSkip = Math.max(maxFullSkip, batchPages[i] * LIST_PAGE);
          });
          nextPage += batchPages.length;
          updateListUI();
          if (listEnded) break;
          // 覆盖范围最后一页仍是满页 → 后面可能还有账号，继续向后扩
          if (!maxPages && maxFullSkip + LIST_PAGE >= limitSkip && limitSkip < 30000) {
            limitSkip += 20 * LIST_PAGE; // 再加 20 页（600 个）
            totalPages = Math.ceil(limitSkip / LIST_PAGE);
          }
        }
        listComplete = !cancel && pageErr === 0;
      } else {
        /* 兜底：context 里取不到 Ts 时，退回串行翻页 */
        try {
          while (!cancel) {
            if (paused) { await waitIfPaused(); continue; }
            if (maxPages && page >= maxPages) break;
            const p = {gameID:GAMEID,pageSize:LIST_PAGE,sSort:"sort_rank=desc"};
            if (context) p.context = context;
            const d = await api("QueryRoleSummary", p, 20000);
            const list = parseJson(d.roleList, []) || [];
            if (!list.length) { listComplete = true; break; }
            addRoles(list);
            found = listMap.size; page++;
            context = d.context;
            setProgress(`拉取列表 ${found}`, Math.min(95, page / 10));
            notifyUpdate(`拉取列表 ${found}`, found, found + 30);
            if (!context || d.isEnd) { listComplete = true; break; }
          }
        } catch(e) { listComplete = false; }
      }
    } else if (!localDB.map.size) {
      throw new Error("请先扫码登录自己的账号");
    }

    /* 阶段 2：列表 vs 本地库比对，决定谁需要重新拉详情 */
    const now = Date.now();
    const toFetch = [];
    let backfillCount = 0;   // 旧版本落库的记录缺属性/官方扩展信息，需要重拉详情
    listMap.forEach((brief, sn) => {
      const rec = localDB.map.get(sn);
      let need = false;
      const fullOld = hasFullDetail(rec);
      if (!rec || rec._gone || forceRefresh) need = true;                      // 新上架 / 下架后又重新上架 / 实时搜索强制重拉
      else if (!fullOld) { need = true; backfillCount++; }                     // v13.2 及更早：缺 atb 或 dinfo（背包/宠物/外观/称号/头像框）
      else if (Number(brief.status || 0) !== Number(rec.status || 0)) need = true; // 状态变化（公示期→购买期等）需要重拉详情
      else if (now - Number(rec._fetchedAt || 0) > LOCAL_DB_TTL) need = true;  // 超过 24 小时未更新
      else if (Math.abs(Number(rec.price || 0) - Number(brief.price || 0)) > 0.001) need = true; // 列表改价
      if (need) {
        toFetch.push(brief);
      } else {
        // 在售且详情仍新鲜：只刷新轻量字段，不调详情接口
        rec.price = Number(brief.price || 0);
        rec.status = Number(brief.status || 0);
        rec.fav = Number(brief.fav || 0);
        rec.power = brief.power; rec.level = brief.level;
        rec.partition = brief.partition; rec.platform = brief.platform; rec.channel = brief.channel;
        if (rec.partition === undefined || rec.partition === null || rec.partition === "") rec.server = brief.server;
        if (brief.tags && brief.tags.length) rec.tags = brief.tags;
        if (brief.lingyun) rec.lingyun = brief.lingyun;
        rec._lastSeen = now; rec._miss = 0; rec._gone = false;
        localDB.dirty = true;
      }
    });
    // 掉出列表：只有完整拉到列表时才判定；连续 2 次都没出现 → 已下架（提前卖出/卖家下架）
    if (listComplete) {
      localDB.map.forEach((rec, sn) => {
        if (listMap.has(sn) || rec._gone) return;
        rec._miss = Number(rec._miss || 0) + 1;
        if (rec._miss >= LOCAL_DB_GONE_MISS) rec._gone = true;
        localDB.dirty = true;
      });
      // 清理 7 天前就已下架的旧记录，避免本地库无限膨胀
      localDB.map.forEach((rec, sn) => {
        if (rec._gone && now - Number(rec._lastSeen || 0) > LOCAL_DB_PRUNE_MS) localDB.map.delete(sn);
      });
      // 已不在列表里的失败账号不再重试
      localDB.failed.forEach((b, sn) => { if (!listMap.has(sn)) localDB.failed.delete(sn); });
      localDB.lastFullSync = now;
      sessionFullSyncAt = now;
    }

    /* 阶段 3：只给「新号 / 公示期 / 超 24h / 改价」的账号补详情 */
    const totalFetch = toFetch.length, freshCount = Math.max(0, listMap.size - totalFetch);
    let detailDone = 0, detailOk = 0, detailFail = 0, _lastDbSaveAt = 0;
    const queue = toFetch.slice();
    const workerCount = Math.max(1, Math.min(workers, queue.length || 1));
    const fullUpdate = !!forceRefresh;
    const updateDetailProgress = () => {
      const main = totalFetch
        ? (fullUpdate ? `${autoFull ? "自动补全本地库" : "全量更新"} ${detailDone}/${totalFetch}` : `本地已有 ${freshCount} · 补详情 ${detailDone}/${totalFetch}` + (backfillCount ? `（含属性/官方信息补全 ${backfillCount}）` : ""))
        : (listMap.size ? `本地全部可用 ${listMap.size} 个，无需拉详情` : (loggedIn ? "正在读取本地库" : "未登录 · 仅搜索本地库"));
      hitInfo = "";
      setProgress(main, totalFetch ? detailDone / totalFetch * 100 : 100);
      if (totalFetch) notifyUpdate(main, detailDone, Math.max(1, totalFetch));
    };
    updateDetailProgress();
    const detailWorker = async () => {
      while (!cancel) {
        if (paused) { await waitIfPaused(); continue; }
        const brief = queue.shift();
        if (brief === undefined) break;
        try {
          const rec = await fetchRecordByBrief(brief);
          const prev = localDB.map.get(String(rec.sn));
          if (prev && prev._merchantAt) { rec.merchant_state = Number(prev.merchant_state||0); rec._merchantAt = prev._merchantAt; }
          localDB.map.set(String(rec.sn), rec);
          localDB.failed.delete(String(rec.sn));
          detailOk++; localDB.dirty = true;
        } catch(e) {
          detailFail++;
          localDB.failed.set(String(brief.sn), brief);   // 记下失败账号，供「失败重试」使用
          localDB.dirty = true;
        }
        detailDone++;
        updateDetailProgress();
        if (detailDone % 100 === 0 && Date.now() - _lastDbSaveAt > 8000) { _lastDbSaveAt = Date.now(); saveLocalDB(); }   // 边拉边存（限频，避免重复整库写盘）
      }
    };
    if (queue.length) await Promise.all(Array.from({length: workerCount}, detailWorker));
    if (localDB.dirty) await saveLocalDB();

    /* 阶段 4：全部在本地库上匹配关键词，下架 / 到期的直接不显示 */
    results = buildLocalResults(allSearch); searchedOnce = true;

    /* 阶段 5：检查商户异常（结果缓存 24 小时，本地搜索不再重复请求） */
    if (!cancel) await checkMerchants(results, workers);

    const dbN = localDB.map.size;
    const doneLabel = (cancel ? "已停止" : ((listComplete || !loggedIn) ? "完成" : "部分完成")) + (autoFull ? "（自动补全）" : "");
    const tail = totalFetch ? ` · 更新成功 ${detailOk}/${totalFetch}` + (detailFail ? `（失败 ${detailFail}）` : "") : "";
    setStatus(`${doneLabel} · 本地库 ${dbN}${tail}`, results.length);
    $("bar").style.width = "100%";
    notifyStop(); setBusy(false);
    updateLocalDBInfo();
    renderResults();
    saveResultCache();
  } catch(e) {
    if (localDB.dirty) { try { await saveLocalDB(); } catch(e2) {} }
    setStatus("出错："+e.message, ""); toast("搜索出错："+e.message);
    notifyStop(); setBusy(false);
    updateLocalDBInfo();
    renderResults();
    saveResultCache();
  }
}

/* 实时搜索（旧版行为）：直接实时拉取当前列表与详情，边拉边显示，不读取也不写入本地库 */
async function doRealtimeSearch(allSearch) {
  if (searching) return;
  await favsReady;
  // 没选任何关键词时自动按「全部搜索」处理
  const noKw = keywords.length === 0;
  if (noKw) allSearch = true;
  const kws = allSearch ? [] : keywords.slice();
  const opts = optional.slice();
  clearResultCache(false);
  cancel = false; paused = false; setBusy(true); results = []; collected = []; renderResults();
  notifyStart("实时搜索 · 正在拉取列表");
  let context = null, found = 0, page = 0, allRoles = [], pageSize = 100;
  const maxPages = Number(cfg.pages || 0), workers = Math.max(1,Math.min(64,Number(cfg.workers||32)));
  let detailDone = 0, hitCount = 0, dispatched = 0, queueClosed = false;
  const queue = [];
  const updateProgress = () => {
    if (paused) return;
    const main = `拉取 ${found} · 详情 ${detailDone}/${dispatched}`;
    setStatus(main, hitCount);
    $("bar").style.width = (dispatched ? detailDone/dispatched*100 : 0)+"%";
    notifyUpdate(main + ` · 找到了 ${hitCount} 个账号`, detailDone, Math.max(1, dispatched));
  };
  const detailWorker = async () => {
    while (!cancel) {
      if (paused) { await waitIfPaused(); continue; }
      const r = queue.shift();
      if (r === undefined) {
        if (queueClosed) break;
        await new Promise(res => setTimeout(res, 40));
        continue;
      }
      try {
        const v = await checkRole(r, kws, opts, allSearch);
        if (v) { collected.push(v); hitCount++; }
      } catch(e) {}
      detailDone++;
      updateProgress();
    }
  };
  const detailWorkers = Array.from({length:workers}, detailWorker);
  setStatus("正在拉取列表…", ""); $("bar").style.width = "0%";
  try {
    while(!cancel) {
      if (paused) { await waitIfPaused(); continue; }
      if (maxPages && page >= maxPages) break;
      const p = {gameID:GAMEID,pageSize:pageSize,sSort:"sort_rank=desc"};
      if (context) p.context = context;
      let d;
      try { d = await api("QueryRoleSummary",p); }
      catch(e) {
        if (pageSize > 30 && !cancel) {
          pageSize = pageSize === 100 ? 60 : 30;
          context = null; found = 0; page = 0; allRoles = [];
          queue.length = 0; collected.length = 0;
          detailDone = 0; hitCount = 0; dispatched = 0;
          continue;
        }
        throw e;
      }
      const list = parseJson(d.roleList, []) || [];
      if (!list.length && page === 0 && pageSize > 30 && !cancel) {
        pageSize = pageSize === 100 ? 60 : 30;
        context = null; found = 0; allRoles = [];
        continue;
      }
      if (!list.length) break;
      allRoles.push(...list); found += list.length; page++;
      const pageTargets = list.filter(briefPass);
      queue.push(...pageTargets); dispatched += pageTargets.length;
      context = d.context;
      updateProgress();
      if (!context || d.isEnd) break;
    }
    queueClosed = true;
    await Promise.all(detailWorkers);
    results = collected; searchedOnce = true;
    if (!results.length) {
      setStatus(cancel ? `已停止 · 扫描 ${found}` : (allRoles.length ? `筛选后无结果 · 扫描 ${found}` : `未找到在售账号 · 扫描 ${found}`), 0);
      notifyStop(); setBusy(false); renderResults(); saveResultCache();
      return;
    }
    results.sort((a,b)=>(b.opt_count-a.opt_count));

    if (!cancel && results.length) {
      let merchantDone = 0;
      setStatus(`检查商户 0/${results.length}`, results.length);
      const updateMerchantUI = () => {
        setStatus(`检查商户 ${merchantDone}/${results.length}`, results.length);
        notifyUpdate(`检查商户 ${merchantDone}/${results.length}`, merchantDone, results.length || 100);
      };
      await mapLimit(results, workers, async r => {
        if (cancel) return;
        if (paused) await waitIfPaused();
        const m = await merchantState(r.sn);
        r.merchant_state = m; r.supplier_ok = m === 0;
      }, done => { merchantDone = done; updateMerchantUI(); });
    }

    if (cancel) setStatus(`已停止 · 扫描 ${found}`, results.length);
    else updateFilterStatus(`完成 · 扫描 ${found}`);
    notifyStop();
    setBusy(false);
    renderResults();
    saveResultCache();
  } catch(e) { setStatus("出错："+e.message, ""); toast("搜索出错："+e.message); notifyStop(); setBusy(false); renderResults(); saveResultCache(); }
}

/* 失败重试：只重拉上次失败的账号详情，成功后写回本地库并刷新结果 */
async function retryFailed() {
  if (searching) return;
  await loadLocalDB();
  if (!localDB.failed.size) { toast("没有失败账号需要重试"); updateRetryBtn(); return; }
  const failedList = [...localDB.failed.values()];
  const workers = Math.max(1, Math.min(64, Number(cfg.workers || 32)));
  cancel = false; paused = false; setBusy(true);
  const queue = failedList.slice(), total = failedList.length;
  let done = 0, ok = 0, fail = 0, _lastDbSaveAt = 0;
  const upd = () => {
    const main = `重试失败账号 ${done}/${total}（成功 ${ok} · 仍失败 ${fail}）`;
    searchProgressText = main;
    if (paused) return;
    setStatus(main, results.length || "重试中");
    $("bar").style.width = (total ? done / total * 100 : 100) + "%";
    notifyUpdate(main, done, total);
  };
  notifyStart("重试失败账号");
  upd();
  try {
    const worker = async () => {
      while (!cancel) {
        if (paused) { await waitIfPaused(); continue; }
        const brief = queue.shift();
        if (brief === undefined) break;
        try {
          const rec = await fetchRecordByBrief(brief);
          const prev = localDB.map.get(String(rec.sn));
          if (prev && prev._merchantAt) { rec.merchant_state = Number(prev.merchant_state||0); rec._merchantAt = prev._merchantAt; }
          localDB.map.set(String(rec.sn), rec);
          localDB.failed.delete(String(rec.sn));
          ok++; localDB.dirty = true;
        } catch(e) { fail++; }
        done++;
        upd();
        if (done % 50 === 0 && Date.now() - _lastDbSaveAt > 8000) { _lastDbSaveAt = Date.now(); saveLocalDB(); }
      }
    };
    await Promise.all(Array.from({length: Math.max(1, Math.min(workers, queue.length))}, worker));
    if (localDB.dirty) await saveLocalDB();
    if (!cancel) {
      results = buildLocalResults(keywords.length === 0); searchedOnce = true;
      await checkMerchants(results, workers);
    }
    setStatus(cancel ? `已停止重试 · 成功 ${ok}` : `重试完成 · 成功 ${ok}` + (fail ? ` · 仍失败 ${fail}（可再次重试）` : ""), results.length || "");
    $("bar").style.width = "100%";
    notifyStop(); setBusy(false);
    updateLocalDBInfo();
    renderResults(); saveResultCache();
  } catch(e) {
    notifyStop(); setBusy(false);
    setStatus("重试出错：" + e.message, "");
    toast("重试出错：" + e.message);
    updateLocalDBInfo();
    renderResults(); saveResultCache();
  }
}

let lastRangeError = "";
function filtered() {
  const rangeErr = findInvalidRange();
  if (rangeErr) { lastRangeError = rangeErr; return []; }
  lastRangeError = "";
  const stage = $("stage").value, pcSet = getPcSet(), zoneSet = getZoneSet();
  const pmin = Number($("pmin").value||0), pmax = Number($("pmax").value||0), pminPrice = Number($("priceMin").value||0), pmaxPrice = Number($("priceMax").value||0);
  const emoRaw = $("emoGt") ? String($("emoGt").value||"").trim() : "", emoGt = Number(emoRaw);
  const lyMinRaw = $("lyMin") ? String($("lyMin").value||"").trim() : "", lyMin = Number(lyMinRaw);
  const lyMaxRaw = $("lyMax") ? String($("lyMax").value||"").trim() : "", lyMax = Number(lyMaxRaw);
  let arr = results.filter(r => !recordExpired(r) && (cfg.show_abnormal || r.supplier_ok) && keywordOkFor(r));
  if (emoRaw !== "" && isFinite(emoGt)) arr = arr.filter(r => (r.emotions||[]).length > emoGt);
  // 元素灵韵等级：6 个灵韵位合计（每槽 1-7 级，满分 42）；云端旧包无明细时用单值等级×6 兜底
  const lySum = r => {
    const lv = r.lingyunLevels;
    if (Array.isArray(lv) && lv.length) return lv.reduce((s,v)=>s+(Number(v)||0),0);
    const one = Number(r.lingyun||0);
    return (one >= 1 && one <= 7) ? one * 6 : one;
  };
  if (lyMinRaw !== "" && isFinite(lyMin)) arr = arr.filter(r => lySum(r) >= lyMin);
  if (lyMaxRaw !== "" && isFinite(lyMax)) arr = arr.filter(r => lySum(r) <= lyMax);
  // v16.9：神兽数量与神兵等级筛选（点「过滤」生效）
  const godMinRaw = $("godMin") ? String($("godMin").value||"").trim() : "", godMin = Number(godMinRaw);
  const godMaxRaw = $("godMax") ? String($("godMax").value||"").trim() : "", godMax = Number(godMaxRaw);
  if (godMinRaw !== "" && isFinite(godMin)) arr = arr.filter(r => godBeastCount(r) >= godMin);
  if (godMaxRaw !== "" && isFinite(godMax)) arr = arr.filter(r => godBeastCount(r) <= godMax);
  // v16.11：四件神兵各自独立输入框，按对应神兵等级分别判断
  SHENBING_FIELDS.forEach(([k, nm]) => {
    const mnRaw = $("sb_"+k+"_min") ? String($("sb_"+k+"_min").value||"").trim() : "";
    const mxRaw = $("sb_"+k+"_max") ? String($("sb_"+k+"_max").value||"").trim() : "";
    const mn = Number(mnRaw), mx = Number(mxRaw);
    if (mnRaw === "" && mxRaw === "") return;
    arr = arr.filter(r => {
      const lv = shenbingLevelsOf(r)[nm];
      if (!isFinite(lv)) return false;
      return (mnRaw === "" || (isFinite(mn) && lv >= mn)) && (mxRaw === "" || (isFinite(mx) && lv <= mx));
    });
  });
  if ($("zhaixing1") && $("zhaixing1").checked) arr = arr.filter(r => zhaixingCount(r) >= 1);
  if ($("hide-regress") && $("hide-regress").checked) arr = arr.filter(r => !isRegressServer(r));
  if (getAttrConds().length) arr = arr.filter(attrPass);
  if (getPetAttrConds().length || getPetAttrTargets().length) arr = arr.filter(petAttrPass);
  if (stage === "buy") arr = arr.filter(r=>r.status===400);
  if (stage === "announce") arr = arr.filter(r=>r.status===300);
  if (pcSet.size) arr = arr.filter(r=>{
    const pf = String(r.platform||"").toLowerCase(), ch = String(r.channel||"").toLowerCase();
    return pcSet.has(pf+"_"+ch);
  });
  if (zoneSet.size) arr = arr.filter(r=>zoneSet.has(zoneKeyOf(r.server)));
  if (pmin) arr = arr.filter(r=>Number(r.power||0)>=pmin);
  if (pmax) arr = arr.filter(r=>Number(r.power||0)<=pmax);
  if (pminPrice) arr = arr.filter(r=>Number(r.price||0)>=pminPrice);
  if (pmaxPrice) arr = arr.filter(r=>Number(r.price||0)<=pmaxPrice);
  const key = $("sort").value, rev = sortDir === "desc";
  const field = {nclothes:"n_clothes", netprice:"net_price", role:"role_name",
                 saletime:"publish_till", announcetime:"announce_till"}[key] || key;
  arr.sort((a,b)=>{
    if (key === "hits") {
      const av = (a.matched||[]).length, bv = (b.matched||[]).length;
      if (av === bv) {
        const ap = Number(a.net_price != null ? a.net_price : (a.price||0));
        const bp = Number(b.net_price != null ? b.net_price : (b.price||0));
        return ap - bp;
      }
      return rev ? (bv-av) : (av-bv);
    }
    if (key === "jade") {
      const av = Number(a.gou||0);
      const bv = Number(b.gou||0);
      if (av === bv) {
        const ap = Number(a.net_price != null ? a.net_price : (a.price||0));
        const bp = Number(b.net_price != null ? b.net_price : (b.price||0));
        return ap - bp;
      }
      return rev ? (bv-av) : (av-bv);
    }
    if (key === "lingyun") {
      // 元素灵蕴：按六个灵蕴等级合计排序（最高 42）；云端包只有 lingyun 总数时兜底
      const lvSum = r => {
        const arr = r.lingyunLevels;
        if (Array.isArray(arr) && arr.length) return arr.reduce((s,v)=>s+(Number(v)||0),0);
        return Number(r.lingyun||0);
      };
      const av = lvSum(a), bv = lvSum(b);
      if (av === bv) {
        const ap = Number(a.net_price != null ? a.net_price : (a.price||0));
        const bp = Number(b.net_price != null ? b.net_price : (b.price||0));
        return ap - bp;
      }
      return rev ? (bv-av) : (av-bv);
    }
    if (key === "emotions") {
      // 情绪数量：按账号情绪称号个数排序，同数量按折后价从低到高
      const av = (a.emotions||[]).length, bv = (b.emotions||[]).length;
      if (av === bv) {
        const ap = Number(a.net_price != null ? a.net_price : (a.price||0));
        const bp = Number(b.net_price != null ? b.net_price : (b.price||0));
        return ap - bp;
      }
      return rev ? (bv-av) : (av-bv);
    }
    if (key === "saletime" || key === "announcetime") {
      const as = secondsLeft(a[field]), bs = secondsLeft(b[field]);
      if (as === null && bs === null) return 0;
      if (as === null) return 1;   // 无剩余时间的排最后
      if (bs === null) return -1;
      return rev ? (bs - as) : (as - bs);
    }
    const av = a[field], bv = b[field];
    if (typeof av === "string" || typeof bv === "string") {
      return rev ? String(bv||"").localeCompare(String(av||"")) : String(av||"").localeCompare(String(bv||""));
    }
    return rev ? ((bv||0) - (av||0)) : ((av||0) - (bv||0));
  });
  return arr;
}
function resultCardHtml(r, favPage) {

    const highPowerTag = Number(r.power||0) >= 180000;
    const tags = (r.tags||[]).filter(t=>t==="全红装备"||t==="全橙装备").slice(0,3).map(t=>{
      const fx = highPowerTag ? (t==="全橙装备" ? " tag-orange-fx" : " tag-red-fx") : "";
      return `<span class="tag${fx}">${esc(t)}</span>`;
    }).join("");
    const hitCountTag = ($("sort").value === "hits") ? `<span class="tag hit">关键词 ${(r.matched||[]).length}</span>` : "";
    const hit = (r.matched||[]).filter(t=>String(t).indexOf("高定·")!==0).slice(0,4).map(t=>`<span class="tag hit">${esc(t)}</span>`).join("");
    const opt = (r.opt_matched||[]).slice(0,3).map(t=>`<span class="tag opt">${esc(t)}</span>`).join("");
    const stage = r.status===400?"购买期":r.status===300?"公示期":"其他";
    const stageFx = highPowerTag ? (r.status===300 ? " tag-public-fx" : (r.status===400 ? " tag-buy-fx" : "")) : "";
    const faved = favSet.has(r.sn);
    const god = godBeastCount(r);
    const bargain = r.can_bargain ? `<span class="bargain-tag"><i>¥</i>可还价</span>` : "";
    /* v17.9：「回归服」标记挪到「可还价」左侧同一行（右对齐），不再跟着区服行走，位置不会被区服行长短挤动 */
    const regressTag = serverTag(r);
    const priceBottom = (regressTag || bargain) ? `<div class="price-bottom">${regressTag}${bargain}</div>` : "";
    const godBadge = god ? `<span class="god-badge">神兽 <b>${god}</b>只</span>` : "";
    const cBlack = Number(r.power||0) >= 180000;
    const cAlt = god >= 4 && (r.emotions||[]).length >= 1;
    const cPink = Number(r.n_clothes||0) >= 100;
    const cDiamond = (r.emotions||[]).length >= 3;
    const tCount = [cBlack,cPink,cDiamond].filter(Boolean).length;
    // 备选条件单独达成时用纯色主题，不参与炫彩合并
    const cardTheme = cAlt && !cBlack && !cPink && !cDiamond ? "alt"
      : (tCount >= 2 ? "rainbow" : (cBlack ? "black" : (cPink ? "pink" : (cDiamond ? "diamond" : ""))));
    return `<div class="result ${r.status===300?"pending":"buy"} ${cardTheme?"theme-"+cardTheme:""}">
      <div class="rtop"><div class="rname"><div class="server-line ${isRegressServer(r)?"is-regress":""}" title="${esc(r.server)}">${serverParts(serverDisplayText(r.server))}</div></div><div class="price-box"><div class="price-line">${elemBadge(r)}${godBadge}<div class="rprice">¥${Number(r.price).toFixed(0)}</div></div>${priceBottom}</div></div>
      <div class="rmeta"><span class="tag${stageFx}">${stage}</span>${tags}${hitCountTag}${godBeastNames(r).map(n=>`<span class="god-beast-tag">${esc(n)}</span>`).join("")}${zhaixingNames(r).map(n=>`<span class="zhaixing-tag">${esc(n)}</span>`).join("")}${gdBadge(r)}${hit}${opt}</div>
      <div class="rgrid">
        <div class="kv ${Number(r.power||0)>=180000?"high-power":""}">${Number(r.power||0)>=180000?`<span class="hp-badge">高战</span>`:""}<b>${Number(r.power||0).toLocaleString()}</b><small>战力 / ${r.level}级</small></div>
        <div class="kv ${Number(r.n_clothes||0)>=100?"pink-fashion":""}">${Number(r.n_clothes||0)>=100?`<span class="pf-badge">时装多</span>`:""}<b>${r.n_clothes||0}</b><small>时装+幻兵</small></div>
        <div class="kv ${((godBeastNames(r)||[]).length||(zhaixingNames(r)||[]).length||Number(r.power||0)>=180000||Number(r.n_clothes||0)>=100)?"black-gold":""}"><b>¥${Number(r.net_price||0).toFixed(0)}</b><small>折后 / 折¥${Number(r.discount||0).toFixed(0)}</small></div>
        <div class="kv ${((godBeastNames(r)||[]).length||(zhaixingNames(r)||[]).length||Number(r.power||0)>=180000||(r.emotions||[]).length)?"red-flash":""}">${jadeCell(r)}<small>勾玉</small></div>
        <div class="kv ${((godBeastNames(r)||[]).length||(zhaixingNames(r)||[]).length||Number(r.power||0)>=180000||(r.emotions||[]).length)?"red-flash":""}"><b>${r.fav||0}</b><small>收藏 / ${r.n_pets||0}宠</small></div>
        ${SHOW_EMOTION?`<div class="kv ${(r.emotions||[]).length>=3?"diamond-cell":(cAlt?"diamond-solid":"")}"><button class="emotion-btn ${(r.emotions||[]).length?"has":""} ${(r.emotions||[]).length>=3?"diamond-btn":""}" type="button">${(r.emotions||[]).length} 个情绪</button><small>情绪数量</small></div>`:`<div class="kv" style="visibility:hidden"></div>`}
        <div class="kv ${((r.lingyunLevels||[]).reduce((a,b)=>a+b,0)===42)?"fourcolor-cell":""}"><button class="emotion-btn lingyun-btn ${(r.lingyunLevels||[]).length?"has":""}" type="button">${(r.lingyunLevels||[]).reduce((a,b)=>a+b,0)}<span style="font-size:11px;color:var(--muted)">/42</span></button><small>元素灵蕴</small></div>
        <div class="kv ${((godBeastNames(r)||[]).length||(zhaixingNames(r)||[]).length||Number(r.power||0)>=180000||(r.emotions||[]).length)?"red-flash":""}"><b>${esc(timeLeft(r.status===300?(r.announce_till||r.publish_till):r.publish_till))}</b><small>${r.status===300?"公示剩余":"在售剩余"}</small></div>
        ${yearPetBadges(r)}
        <div class="kv info-box"><div class="info-grid">${INFO_TABS.map(([k,label])=>`<button type="button" class="info-chip" data-sn="${esc(r.sn)}" data-itab="${k}">${label}</button>`).join("")}</div><small>官方信息</small></div>
      </div>
      ${(SHOW_EMOTION && (r.emotions||[]).length)?`<div class="emotion-list" style="display:none">${r.emotions.map(e=>`<span class="emotion-tag">${esc(e)}</span>`).join("")}</div>`:""}
      ${(r.lingyunLevels||[]).length?`<div class="emotion-list lingyun-list" style="display:none">${r.lingyunLevels.map((lv,i)=>{const gid=(r.lingyunIdList||[])[i];const nm=gid&&gemMap[String(gid)]?gemMap[String(gid)].name:"";return `<span class="emotion-tag">${esc(nm||("灵韵"+(i+1)+" · "+lv+"级"))}</span>`;}).join("")}</div>`:""}
      <div class="rfoot"><button class="btn secondary fav-btn ${faved?"on":""}" data-sn="${esc(r.sn)}" data-valid="${faved?"false":"true"}">${favPage?"★ 已收藏 · 点击取消":(faved?"★ 已收藏":"☆ 收藏")}</button><button class="btn detail-btn" data-sn="${esc(r.sn)}">官方详情 ↗</button><span>${cfg.show_sn?esc(r.sn):"SN已隐藏"}</span><span>${r.supplier_ok?"":"⚠ 商户异常"}</span></div>
    </div>`;

}
function bindResultCards(box, favPage) {
  box.querySelectorAll(".fav-btn").forEach(b => b.onclick = () => setFavorite(b.dataset.sn, b.dataset.valid === "true"));
  box.querySelectorAll(".detail-btn").forEach(b => b.onclick = () => openOfficialDetail(b.dataset.sn));
  box.querySelectorAll(".info-chip").forEach(b => b.onclick = () => openInfoModal(b.dataset.sn, b.dataset.itab));
  box.querySelectorAll(".emotion-btn").forEach(b => b.onclick = () => {
    const card = b.closest(".result");
    // 灵蕴按钮展开灵蕴列表，情绪按钮展开情绪列表
    const sel = b.classList.contains("lingyun-btn") ? ".lingyun-list" : ".emotion-list";
    const list = card.querySelector(sel);
    if (list) list.style.display = list.style.display === "none" ? "flex" : "none";
  });
}
/* v17.9：空结果提示——区分「还没搜过」与「搜过了但没搜到账号」。
   之前一律写「请先点开始搜索加载账号」，搜索其实已经跑完时属于误导。 */
function emptyNoResultMsg() {
  if (results.length) return "没有符合条件的账号";
  if (restoredEmpty) return "已恢复上次的搜索条件，点「开始搜索」重新搜一次";
  if (!searchedOnce) return "当前没有搜索结果，请先点「开始搜索」加载账号";
  const dbN = (localDB && localDB.map) ? localDB.map.size : 0;
  if (!dbN) return "本地库还没有账号，请先点「开始搜索」加载账号";
  const kwN = (keywords ? keywords.length : 0) + (optional ? optional.length : 0);
  if (!kwN) return `本地库 ${dbN} 个账号里没有满足当前筛选条件的账号，试试放宽数值区间或区服 / 阶段条件`;
  return `本地库 ${dbN} 个账号里没有同时满足这 ${kwN} 个关键词和筛选条件的账号。试试减少关键词，或在设置页把匹配方式改成「任一命中」`;
}
let _lastAliveCount = -1;
function renderResults() {
  /* 关键词改过之后先按新关键词重算命中，避免「过滤」沿用旧命中判定 */
  recomputeResultsHits();
  const box = $("results"), arr = filtered();
  _lastAliveCount = results.filter(r => !recordExpired(r)).length;
  if (!arr.length) {
    let emptyMsg = searching ? "搜索中…" : (lastRangeError ? ("筛选范围填写有误：" + lastRangeError) : (resultsCleared ? "已清空搜索结果，点「开始搜索」重新加载" : emptyNoResultMsg()));
    if (!searching) {
      const conds = getAttrConds();
      if (conds.length && results.length) {
        const miss = results.filter(r => !hasAttrData(r)).length;
        if (miss) emptyMsg = `本地库有 ${miss} 个账号缺少人物属性数据，请点「开始搜索」自动补全详情后再筛选`;
        else {
          const c = conds[0];
          let mn = Infinity, mx = -Infinity;
          results.forEach(r => { const v = attrVal(r, c.k); if (isFinite(v)) { if (v < mn) mn = v; if (v > mx) mx = v; } });
          if (isFinite(mn)) emptyMsg = `${ATTR_LABEL[c.k]} 在 ${results.length} 个账号中的范围是 ${mn} ~ ${mx}，当前条件（${c.min ? "≥"+c.min : ""}${c.min && c.max ? "，" : ""}${c.max ? "≤"+c.max : ""}）无命中`;
        }
      }
      if (!getAttrConds().length && (getPetAttrConds().length || getPetAttrTargets().length)) {
        const diag = petAttrDiagnose();
        emptyMsg = diag || (results.length ? `当前结果中没有同时拥有 ${getPetAttrTargets().join("、")} 的账号` : emptyNoResultMsg());
      }
    }
    box.innerHTML = `<div class="empty">${esc(emptyMsg)}</div>`; return;
  }
  box.innerHTML = arr.slice(0,300).map(r => resultCardHtml(r, false)).join("") + (arr.length>300?`<div class="empty">仅显示前 300 条，共 ${arr.length} 条</div>`:"");
  bindResultCards(box, false);
  return arr.length;
}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
/* v16.17：区间输入校验——「≥下限」不能大于或等于「≤上限」 */
const RANGE_PAIRS = [
  ["pmin","pmax","战力"],["priceMin","priceMax","价格"],
  ["godMin","godMax","神兽数量"],["lyMin","lyMax","元素灵韵等级"],
  ["sb_xy_min","sb_xy_max","轩辕剑等级"],["sb_sn_min","sb_sn_max","神农鼎等级"],
  ["sb_zr_min","sb_zr_max","祝融火等级"],["sb_cy_min","sb_cy_max","蚩尤旗等级"]
];
function rangeInvalidMsg(minStr, maxStr) {
  const a = String(minStr==null?"":minStr).trim(), b = String(maxStr==null?"":maxStr).trim();
  if (a === "" || b === "") return "";
  const x = Number(a), y = Number(b);
  if (!isFinite(x) || !isFinite(y)) return "";
  return x >= y ? `「≥下限」(${a}) 不能大于或等于「≤上限」(${b})` : "";
}
function findInvalidRange() {
  for (const [minId, maxId, label] of RANGE_PAIRS) {
    const a = $(minId), b = $(maxId);
    if (!a || !b) continue;
    const err = rangeInvalidMsg(a.value, b.value);
    if (err) return label + "：" + err;
  }
  return "";
}
function findCondRangeError(conds, labelOf) {
  for (const c of conds) {
    const err = rangeInvalidMsg(c.min, c.max);
    if (err) return (labelOf ? labelOf(c.k) : c.k) + "：" + err;
  }
  return "";
}
function checkRangeBeforeApply() {
  const err = findInvalidRange();
  if (err) { toast(err + "，请修改后再过滤"); return false; }
  return true;
}

/* ---------- QQ官方授权登录 ---------- */
const QQ_APPID = "101491592";
let qqLoginState = "";
function qqRedirect() {
  return "https://milo.qq.com/comm-htdocs/login/qc_redirect.html";
}
function qqAuthUrl(state) {
  return "https://graph.qq.com/oauth2.0/authorize?response_type=code"
    + "&client_id=" + QQ_APPID
    + "&redirect_uri=" + encodeURIComponent(qqRedirect())
    + "&state=" + encodeURIComponent(state)
    + "&scope=get_user_info&display=pc";
}
function xyRedirectUri() {
  // 与 PC 端 pc_login.py 一致的官方回调页（不带 s_url，登录后停在回调页，便于 App 捕获 code 换登录态）
  return "https://xinyue.qq.com/comm-htdocs/login/qc_redirect.html"
    + "?parent_domain=" + encodeURIComponent("https://xinyue.qq.com");
}
function xyQrAuthUrl(state) {
  // 心悦官网（心悦俱乐部）QQ互联授权页：桌面 UA 下显示「快捷登录」二维码 + 密码登录入口
  return "https://graph.qq.com/oauth2.0/authorize?response_type=code"
    + "&client_id=101478665"
    + "&redirect_uri=" + encodeURIComponent(xyRedirectUri())
    + "&state=" + encodeURIComponent(state || "STATE")
    + "&scope=get_user_info&display=pc";
}
function startQQLogin() {
  if (!window.AndroidLogin || !window.AndroidLogin.openLogin) { toast("当前版本不支持内置登录"); return; }
  qqLoginState = "wxs" + Date.now();
  setQQLoginStatus("正在生成登录二维码…（首次使用需允许「显示在其他应用上层」）");
  window.AndroidLogin.openLogin(xyQrAuthUrl(qqLoginState));
}
function qqJsonp(api, cbName, timeoutMs) {
  return new Promise((resolve, reject) => {
    const old = document.getElementById(cbName);
    if (old) old.remove();
    window[cbName] = ret => { resolve(ret); cleanup(); };
    const s = document.createElement("script");
    s.id = cbName; s.src = api + (api.indexOf("?") > -1 ? "&" : "?") + "callback=" + cbName;
    s.onerror = () => { reject(new Error("登录接口请求失败")); cleanup(); };
    document.head.appendChild(s);
    const timer = setTimeout(() => { reject(new Error("登录超时")); cleanup(); }, timeoutMs || 20000);
    function cleanup(){ clearTimeout(timer); if (s.parentNode) s.parentNode.removeChild(s); }
  });
}
function applyQQLoginRet(ret) {
  if (String(ret.iRet) === "0" && ret.openid && ret.access_token) {
    cfg.openid = ret.openid;
    cfg.token = ret.access_token;
    cfg.appid = "101478665";
    cfg.acct_type = "qc";
    localStorage.setItem("wxs_cfg", JSON.stringify(cfg));
    saveLoginStateFile();
    loginCheckResult = "valid";
    const tipMask = $("login-tip-mask");
    if (tipMask) tipMask.classList.remove("show"); // v17.9：扫码登录成功后自动关闭「登录态已失效」弹窗
    loadCfgUI();
    refreshQQLoginStatus();
    setQQLoginStatus("登录成功（登录态仅保存在本机，不会显示）");
    toast("QQ登录成功");
  } else {
    setQQLoginStatus("换取登录态失败：" + (ret.sMsg || ret.iRet || "未知错误"));
    toast("换取登录态失败");
  }
}
window.WXS_QQ_LOGIN_RESULT = function(raw) {
  try { applyQQLoginRet(typeof raw === "string" ? JSON.parse(raw) : raw); }
  catch(e) { setQQLoginStatus("登录结果解析失败：" + e.message); }
};
window.WXS_QQ_LOGIN = async function(code, state) {
  if (state && qqLoginState && state !== qqLoginState) {
    setQQLoginStatus("来源校验失败，请重新登录");
    toast("登录来源校验失败"); return;
  }
  setQQLoginStatus("授权成功，正在换取登录态…");
  const api = "https://ams.game.qq.com/ams/userLoginSvr?a=qcCodeToOpenId"
    + "&qc_code=" + encodeURIComponent(code)
    + "&appid=" + QQ_APPID
    + "&redirect_uri=" + encodeURIComponent(qqRedirect());
  try {
    const ret = await qqJsonp(api, "WXS_QQ_CB", 20000);
    applyQQLoginRet(ret);
  } catch(e) {
    setQQLoginStatus("登录失败：" + e.message);
    toast("登录失败：" + e.message);
  }
};

/* ---------- UI 事件 ---------- */
function unselectCatalogName(name) {
  [selected.must, selected.opt].forEach(list => {
    const i = list.indexOf(name);
    if (i >= 0) list.splice(i, 1);
  });
  if (typeof petAttrSyncedKws !== "undefined" && petAttrSyncedKws.includes(name)) {
    petAttrSyncedKws = petAttrSyncedKws.filter(x => x !== name);
    savePetAttrSyncedKws();
  }
  if (!selected.must.includes(name) && !selected.opt.includes(name)) setKwKind(name, null);
  renderCatalog();
}
/* ---------- 云端快速搜索（数据包由 PC 工具生成上传） ---------- */
let cloudAccounts = [];      // 已从数据包载入并转换的账号
let cloudMeta = null;        // {generated_at, generated_ts, count, total}
let cloudLoading = false;

function cloudDataUrl() { return (cfg.cloudUrl || "").trim() || DEFAULT_CFG.cloudUrl; }

/* 把数据包里的账号转成 results 结构（与实时搜索一致，复用筛选/排序/渲染） */
function cloudToResult(a) {
  const gou = Number(a.gou||0);
  const div = Math.max(1, Number(cfg.discount_div||4500));
  const discount = Math.round(gou/div*100*100)/100;
  const price = Number(a.price||0);
  const names = [...(a.pets||[]), ...(a.clothes||[])];
  const kws = keywords.slice(), opts = optional.slice();
  const cloudExtra = k => {
    if (isEmotionKey(k) && emotionHits(k, a.emotions||[])) return true;
    const mode = extraMatchMode(k);
    if (!mode || mode === "frame") return false;
    const x = extraKeywordInfo(k);
    return !!(x.titleIds && (a.emotions||[]).some(n => String(n) === String(k).trim() || x.titleIds.includes(String(EMOTIONS[n]))));
  };
  const cloudHit = k => {
    if (isEmotionKey(k)) return emotionHits(k, a.emotions||[]);
    if (isGdEquipKey(k)) return gdEquipHits(k, a.clothes||[]);
    if (isGdKey(k)) return gdHits(k, a.clothes||[]);
    if (extraOnlyMode(k)) return cloudExtra(k);
    return kwHitNames(k, a.pets||[], a.clothes||[]);
  };
  const hits = {}; let hitAny = false, hitAll = kws.length > 0;
  kws.forEach(k => {
    const ok = cloudHit(k);
    hits[k] = ok; if (ok) hitAny = true; else hitAll = false;
  });
  const optHits = {}; let optCount = 0;
  opts.forEach(k => {
    const ok = cloudHit(k);
    optHits[k] = ok; if (ok) optCount++;
  });
  // 灵蕴兜底：数据包没存6个等级时，用单个 lingyun 等级 ×6
  let cLv = a.lingyun_levels || [];
  if (!cLv.length && Number(a.lingyun) >= 1 && Number(a.lingyun) <= 7) {
    const v = Number(a.lingyun); cLv = [v, v, v, v, v, v];
  }
  return {
    sn:a.sn, level:a.level, power:a.power, price, server:a.server,
    platform:a.platform, channel:a.channel, fav:a.fav||0, status:a.status,
    lingyun:a.lingyun||0, lingyunLevels:cLv,
    tags:a.tags||[], pets:a.pets||[], clothes:a.clothes||[],
    gou, discount, net_price:Math.round((price-discount)*100)/100,
    n_pets:(a.pets||[]).length, n_clothes:(a.n_fashion||0)+(a.n_weapon||0),
    n_fashion:a.n_fashion||0, n_weapon:a.n_weapon||0,
    emotions:a.emotions||[], titleIds:[],
    matched:[...names.filter(n=>kws.some(k=>!isEmotionKey(k)&&!isGdKey(k)&&!isGdEquipKey(k)&&kwHitOne(k,n,a.pets||[],a.clothes||[]))), ...gdHitLabels(kws, a.clothes||[]), ...gdEquipHitLabels(kws, a.clothes||[])],
    opt_matched:[...names.filter(n=>opts.some(k=>!isEmotionKey(k)&&!isGdKey(k)&&!isGdEquipKey(k)&&kwHitOne(k,n,a.pets||[],a.clothes||[]))), ...gdHitLabels(opts, a.clothes||[]), ...gdEquipHitLabels(opts, a.clothes||[])],
    gaoding: gdOwned(a.clothes||[]),
    opt_count:optCount, hits, optHits, ok:(mode==="all"?hitAll:hitAny),
    supplier_ok:true, publish_till:a.publish_till, announce_till:a.announce_till,
    can_bargain:!!(a.can_bargain || a.allowBargain)
  };
}

function runCloudSearch() {
  if (!cloudAccounts.length) { toast("云端数据未载入，请点刷新"); return; }
  const kws = keywords.slice(), opts = optional.slice();
  // 没选关键词 = 全部展示（与实时搜索一致）
  const arr = cloudAccounts.map(a=>cloudToResult(a)).filter(r => {
    const vals = Object.values(r.hits||{});
    if (!vals.length) return true;
    return mode === "all" ? vals.every(Boolean) : vals.some(Boolean);
  });
  results = arr;
  updateFilterStatus(`云端数据 · 共 ${cloudAccounts.length}`, arr.length);
  $("bar").style.width = "100%";
  renderResults(); saveResultCache();
  updateCloudTimeUI();
}

function updateCloudTimeUI() {
  const el = $("cloud-time"); if (!el) return;
  if (!cloudMeta) { el.textContent = "云端数据未载入"; return; }
  el.textContent = "数据更新于 " + (cloudMeta.generated_at || "未知时间") + " · 共 " + (cloudMeta.count||0) + " 个号";
}

/* 云端数据包分块接收：Java 端把大数据包切成多块回调，这里拼接完成后再解析 */
let cloudBuf = [], cloudBufTotal = 0;
window.WXS_CLOUD_CHUNK = function(idx, total, part) {
  if (total <= 0) return;
  if (!cloudBuf.length || cloudBufTotal !== total) { cloudBuf = new Array(total); cloudBufTotal = total; }
  cloudBuf[idx] = part;
  const got = cloudBuf.filter(x => typeof x === "string").length;
  if (got === total) {
    const full = cloudBuf.join("");
    cloudBuf = []; cloudBufTotal = 0;
    window.WXS_CLOUD_DATA(full);
  }
};
window.WXS_CLOUD_DATA = function(text) {
  cloudLoading = false;
  try {
    const d = JSON.parse(text);
    if (!d || !Array.isArray(d.accounts)) throw new Error("数据包格式错误");
    cloudAccounts = d.accounts;
    cloudMeta = {generated_at:d.generated_at, generated_ts:d.generated_ts, count:d.count, total:d.total};
    updateCloudTimeUI();
    toast(`云端数据已载入：${d.count||d.accounts.length} 个号（${d.generated_at||"时间未知"}）`);
    runCloudSearch();
  } catch(e) {
    toast("云端数据解析失败：" + e.message);
  }
};
window.WXS_CLOUD_FAIL = function(msg) {
  cloudLoading = false;
  toast("云端数据下载失败：" + msg);
  updateCloudTimeUI();
};

function loadCloudData() {
  if (cloudLoading) return;
  cloudLoading = true;
  toast("正在下载云端数据包…");
  updateCloudTimeUI();
  if (window.AndroidUpdate && window.AndroidUpdate.fetchCloudData) {
    window.AndroidUpdate.fetchCloudData(cloudDataUrl());
  } else {
    toast("当前环境不支持云端数据（请在 App 内使用）");
    cloudLoading = false;
  }
}

/* 自定义关键词区显示与否（设置里开关，默认关） */
function applyCustomKwUI() {
  const area = $("custom-kw-area"), goto = $("goto-catalog-area");
  if (area) area.style.display = cfg.custom_kw ? "" : "none";
  if (goto) goto.style.display = cfg.custom_kw ? "none" : "";
  updateKwSummary();
}
function updateKwSummary() {
  // 默认状态下用 chip 样式展示已选关键词（与自定义输入区一致，带×可删）
  const box = $("selected-kw-chips"), el = $("selected-kw-summary");
  if (box) {
    const html = keywords.map((k,i)=>`<span class="chip">${esc(k)}<span data-i="${i}" data-t="must">×</span></span>`).join("")
      + optional.map((k,i)=>`<span class="chip opt">${esc(k)}<span data-i="${i}" data-t="opt">×</span></span>`).join("");
    box.innerHTML = html;
    box.querySelectorAll("span[data-i]").forEach(x=>x.onclick=()=>{
      const arr = x.dataset.t === "must" ? keywords : optional;
      const k = arr.splice(Number(x.dataset.i),1)[0];
      unselectCatalogName(k); renderChips();
    });
  }
  if (el) el.textContent = (keywords.length||optional.length) ? "点上方按钮可修改" : "在图鉴里勾选宠物/外观/情绪，或直接输入宠物/外观/情绪/称号/头像框名称";
}
function renderChips() {
  updateKwSummary();
  $("kw-chips").innerHTML = keywords.map((k,i)=>`<span class="chip">${esc(k)}<span data-i="${i}">×</span></span>`).join("");
  $("opt-chips").innerHTML = optional.map((k,i)=>`<span class="chip opt">${esc(k)}<span data-i="${i}">×</span></span>`).join("");
  $("kw-chips").querySelectorAll("span[data-i]").forEach(el=>el.onclick=()=>{
    const k = keywords.splice(Number(el.dataset.i),1)[0];
    unselectCatalogName(k); renderChips();
  });
  $("opt-chips").querySelectorAll("span[data-i]").forEach(el=>el.onclick=()=>{
    const k = optional.splice(Number(el.dataset.i),1)[0];
    unselectCatalogName(k); renderChips();
  });
}
function syncFromCatalog() {
  keywords = selected.must.slice(); optional = selected.opt.slice(); renderChips();
}
$("btn-add-kw").onclick = () => { splitKws($("kw").value).forEach(k=>{if(!keywords.includes(k))keywords.push(k)});$("kw").value="";renderChips(); };
$("btn-add-opt").onclick = () => { splitKws($("opt").value).forEach(k=>{if(!optional.includes(k))optional.push(k)});$("opt").value="";renderChips(); };
function switchPage(page) {
  const navBtn = document.querySelector('nav button[data-page="'+page+'"]');
  document.querySelectorAll("nav button").forEach(x=>x.classList.remove("on"));
  if (navBtn) navBtn.classList.add("on");
  document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));
  const target = $("page-"+page); if (target) target.classList.add("active");
  if (page === "favorites" && !favResults.length && !favoritesLoading) loadFavorites(false);
}
document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>switchPage(b.dataset.page));
if ($("btn-goto-catalog")) $("btn-goto-catalog").onclick = () => switchPage("catalog");
$("btn-refresh-fav").onclick = () => loadFavorites(true);
/* 搜索模式切换：本地快速搜索（默认，增量更新本地库） / 实时搜索（旧版行为：直接实时拉列表+详情，不依赖本地库） */
function applySearchModeUI() {
  const isFast = cfg.fastMode !== false;
  document.querySelectorAll("#search-mode-seg button").forEach(b=>{
    b.classList.toggle("on", b.dataset.smode === (isFast ? "local" : "realtime"));
  });
  const btn = $("btn-search");
  if (btn) btn.textContent = isFast ? "开始搜索" : "开始实时搜索";
  updateCloudTimeUI();
}
document.querySelectorAll("#search-mode-seg button").forEach(b=>b.onclick=()=>{
  cfg.fastMode = b.dataset.smode !== "realtime";
  cfg.cloudMode = false;
  localStorage.setItem("wxs_cfg", JSON.stringify(cfg));
  applySearchModeUI();
});
if ($("btn-clear-results")) $("btn-clear-results").onclick = () => {
  results = []; collected = []; resultsCleared = true;
  setStatus("已清空搜索结果", 0);
  $("bar").style.width = "0%";
  renderResults(); saveResultCache();
  toast("已清空本次搜索结果");
};
/* v17.9：点「开始搜索」后自动滑动到搜索结果区（状态栏 / 进度条 / 结果卡片都在这一块） */
function scrollToResults() {
  const el = $("results");
  if (!el) return;
  const card = (el.closest && el.closest(".card")) || el;
  try { card.scrollIntoView({ behavior: "smooth", block: "start" }); }
  catch(e) { try { card.scrollIntoView(); } catch(e2) {} }
}
$("btn-search").onclick = () => {
  resultsCleared = false;
  if (cfg.fastMode === false) doRealtimeSearch(false);   // 实时搜索：旧版实时拉取行为
  else doSearch(false, false);                          // 本地快速搜索：增量更新本地库
  setTimeout(scrollToResults, 80);
};
/* v18.3：筛选说明右侧「↑ 回到顶部」，一键平滑滚回页面顶部 */
function scrollToTop() {
  try { window.scrollTo({top:0, behavior:"smooth"}); }
  catch(e) { try { window.scrollTo(0,0); } catch(e2) {} }
}
/* v18.4：全局悬浮回顶按钮，滚动超过 240px 时显示（结果页深处也能一键回顶） */
function updateBackTopFab() {
  const fab = $("btn-fab-top"); if (!fab) return;
  const y = Number(window.scrollY || (document.documentElement && document.documentElement.scrollTop) || (document.body && document.body.scrollTop) || 0);
  fab.classList.toggle("show", y > 240);
}
if (typeof window.addEventListener === "function") window.addEventListener("scroll", updateBackTopFab, {passive:true});
if ($("btn-fab-top")) $("btn-fab-top").onclick = () => { scrollToTop(); updateBackTopFab(); };
updateBackTopFab();
/* v18.6：数值区间 / 更多条件 / 神兵等级折叠状态持久化，重进软件保持原状 */
const FOLD_STATE_KEY = "wxs_fold_state";
function getFoldState() {
  try { const o = JSON.parse(localStorage.getItem(FOLD_STATE_KEY) || "{}"); return o && typeof o === "object" ? o : {}; }
  catch(e) { return {}; }
}
function saveFoldState() {
  const st = getFoldState();
  [["ranges", $("fold-ranges")], ["more", $("fold-more")], ["sb", $("sb-fold")]].forEach(([k, el]) => {
    if (el) st[k] = !!el.open;
  });
  try { localStorage.setItem(FOLD_STATE_KEY, JSON.stringify(st)); } catch(e) {}
}
function initFoldState() {
  const st = getFoldState();
  [["ranges", $("fold-ranges")], ["more", $("fold-more")], ["sb", $("sb-fold")]].forEach(([k, el]) => {
    if (!el) return;
    el.open = (st[k] === true); // 无记录或未展开时默认折叠
    if (typeof el.addEventListener === "function") el.addEventListener("toggle", saveFoldState);
  });
}
$("btn-stop").onclick = () => { cancel=true; toast("已请求停止"); };
$("btn-pause").onclick = togglePause;
/* v16.7：搜索条件页的筛选控件不再逐字符/逐勾选实时重算，统一由「过滤」按钮生效 */
["stage","pmin","pmax","priceMin","priceMax","emoGt","lyMin","lyMax","godMin","godMax","sb_xy_min","sb_xy_max","sb_sn_min","sb_sn_max","sb_zr_min","sb_zr_max","sb_cy_min","sb_cy_max"].forEach(id=>{
  $(id).oninput = () => {};
  $(id).onchange = () => {};
});
if ($("zhaixing1")) $("zhaixing1").onchange = () => {};
if ($("hide-regress")) $("hide-regress").onchange = () => {};
if ($("btn-filter")) $("btn-filter").onclick = () => {
  if (!checkRangeBeforeApply()) return;
  const n = renderResults(); saveResultCache(); updateFilterStatus("过滤", n); refreshSbCount();
  toast("已应用筛选条件");
};
/* 排序位于结果区，保持即时生效 */
$("sort").oninput = () => { renderResults(); saveResultCache(); };
$("sort").onchange = () => {
  sortDir = "desc"; $("sort-dir").textContent = "↓";
  renderResults(); saveResultCache();
};
$("sort-dir").onclick = () => {
  sortDir = sortDir === "desc" ? "asc" : "desc";
  $("sort-dir").textContent = sortDir === "desc" ? "↓" : "↑";
  renderResults(); saveResultCache();
};

/* ---------- 图鉴 ---------- */
/* v13.5：把称号/头像框加入图鉴分类（按名称去重，选中名称即可搜索） */
function syncExtraCatalog() {
  if (!catalog) return;
  const build = (map) => {
    const seen = new Set(), out = [];
    Object.keys(map || {}).forEach(id => {
      const name = String(map[id] || "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      out.push({id: String(id), name, grade: "", sub: "", era: 9});
    });
    return out;
  };
  catalog.title = build(titleMap);
  catalog.frame = build(frameMap);
  _titleName2Ids = null; _frameName2Ids = null;
  if (typeof renderGrades === "function" && typeof renderCatalog === "function") {
    if (cat === "title" || cat === "frame") { renderGrades(); renderCatalog(); }
  }
}
function renderGrades() {
  const arr = catalog[cat] || [];
  const grades = [...new Set(arr.map(x=>x.grade).filter(Boolean))].sort((a,b)=>cmpList(gradeSortKey(a), gradeSortKey(b)));
  $("grade").innerHTML = `<option value="">全部档位</option>` + grades.map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join("");
}
const CLOTH_CATS = ["背饰","发型","幻兵","耳饰","腰饰","服饰","饰品","首饰","头饰","胸饰","高定","神兵"];
let clothSub = "";
/* v13.8：高定装备可多选（非单选）——每件装备独立勾选/取消；旧版整套关键词选中装备时清理 */
function toggleGdEquip(key) {
  const k = String(key||"").trim();
  const info = gdEquipInfo(k);
  if (!info) return selected[slot].slice();
  const list = selected[slot], i = list.indexOf(k);
  if (i >= 0) {
    list.splice(i, 1);
    syncFromCatalog();
    if (!selected.must.includes(k) && !selected.opt.includes(k)) setKwKind(k, null);
  } else {
    [info.set, info.name].forEach(x => {
      let j = list.indexOf(x);
      while (j >= 0) { list.splice(j, 1); j = list.indexOf(x); }
    });
    list.push(k);
    setKwKind(k, "normal");
    syncFromCatalog();
  }
  return list.slice();
}
function renderCatalog() {
  const q = getCatQ();
  const listEl = $("cat-list");
  /* v13.9：高定分类单独渲染——三套高定各占一排，每排分女装/男装两行，装备均可多选 */
  if (cat === "cloth" && clothSub === "高定") {
    const gradeOk = n => {
      if (!grade) return true;
      const it = (catalog.cloth || []).find(x => x.name === n && x.cc === "高定");
      return !!it && it.grade === grade;
    };
    const rows = GD_ORDER.map(setName => {
      const info = GAODING_INFO[setName] || {groups:[], fx:""};
      const showAll = !q || setName.includes(q) || String(info.fx||"").includes(q);
      const groups = (info.groups || []).map(g => {
        const labelHit = showAll || String(g.label||"").includes(q);
        const items = (g.items || []).filter(it => gradeOk(it.name) && (labelHit || it.name.includes(q) || String(it.slot||"").includes(q)));
        return {label: g.label, items};
      }).filter(g => g.items.length);
      return {setName, info, groups};
    }).filter(r => r.groups.length);
    const uniqKeys = {};
    rows.forEach(r => r.groups.forEach(g => g.items.forEach(it => { uniqKeys[it.key] = 1; })));
    const equipCount = Object.keys(uniqKeys).length;
    $("cat-count").textContent = `${rows.length} 套 · ${equipCount} 件装备 · 当前${slot==="must"?"★必有":"☆选有"}`;
    listEl.classList.add("gd-mode");
    listEl.innerHTML = rows.map(({setName, info, groups}) => {
      const selList = selected[slot] || [];
      const legacy = selList.includes(setName) ? `<span class="gd-legacy">已选整套</span>` : "";
      const lines = groups.map(g => {
        const btns = g.items.map(it => {
          const key = it.key || gdEquipKeyOf(it.name, it.slot);
          const sel = selList.includes(key);
          return `<button type="button" class="gd-eq-btn ${sel?"sel":""}" data-key="${esc(key)}" data-name="${esc(it.name)}" data-slot="${esc(it.slot)}" data-sex="${esc(g.label)}" data-gd="${esc(setName)}" aria-pressed="${sel}"><i class="gd-chk"></i><span class="gd-eq-name">${esc(it.name)}</span><small>${esc(it.slot)}</small></button>`;
        }).join("");
        return `<div class="gd-line" data-sex="${esc(g.label)}"><span class="gd-line-label">${esc(g.label)}</span><div class="gd-eq">${btns}</div></div>`;
      }).join("");
      return `<div class="gd-row gd-${esc(info.cls)}" data-gd="${esc(setName)}">
        <div class="gd-head"><span class="gd-name">${esc(setName)}</span>${legacy}</div>
        ${lines}
      </div>`;
    }).join("") || `<div class="empty">没有匹配项</div>`;
    listEl.querySelectorAll(".gd-eq-btn").forEach(btn => btn.onclick = () => {
      toggleGdEquip(btn.dataset.key);
      renderCatalog();
    });
    return;
  }
  listEl.classList.remove("gd-mode");
  const arr = (catalog[cat]||[]).filter(x=>(!grade||x.grade===grade) && (!q||String(x.name).includes(q))
    && (cat!=="cloth" || !clothSub || x.cc===clothSub));
  if (cat === "cloth") {
    arr.sort((a,b) => cmpList([CLOTH_CATS.indexOf(a.cc||""), ...gradeSortKey(a.grade), a.name], [CLOTH_CATS.indexOf(b.cc||""), ...gradeSortKey(b.grade), b.name]));
  } else {
    arr.sort((a,b) => cat === "pet"
      ? cmpList([Number(a.era ?? 9), ...gradeSortKey(a.grade), a.name], [Number(b.era ?? 9), ...gradeSortKey(b.grade), b.name])
      : cmpList([...gradeSortKey(a.grade), a.name], [...gradeSortKey(b.grade), b.name]));
  }
  $("cat-count").textContent = `${arr.length} 项${cat==="cloth"&&clothSub?" · "+clothSub:""} · 当前${slot==="must"?"★必有":"☆选有"}`;
  $("cat-list").innerHTML = arr.slice(0,2500).map(x=>{
    const gdMeta = (x.cc === "高定" && x.gd && x.slot) ? {key: gdEquipKeyOf(x.name, x.slot), set: x.gd} : null;
    const itemKey = gdMeta ? gdMeta.key : x.name;
    const sel = selected[slot].includes(itemKey);
    const setName = gdMeta ? gdMeta.set : (GD_ALIAS[x.name] || (GAODING_INFO[x.name] ? x.name : ""));
    const gd = setName ? GAODING_INFO[setName] : null;
    const fx = gdMeta ? `${String(setName).replace(/高定$/,"")}·${x.slot}` : (gd ? (GAODING_INFO[x.name] ? gd.fx : String(setName).replace(/高定$/,"")) : (x.grade||x.cc||""));
    return `<div class="item ${sel?"sel":""} ${gd?`gd-item gd-${gd.cls}`:""}" data-name="${esc(itemKey)}" ${gdMeta?`data-gdkey="${esc(itemKey)}"`:""}>${esc(x.name)}<small>${esc(fx)}</small></div>`;
  }).join("") || `<div class="empty">没有匹配项</div>`;
  $("cat-list").querySelectorAll(".item").forEach(el=>el.onclick=()=>{
    const n=el.dataset.name;
    if (el.dataset.gdkey) { toggleGdEquip(el.dataset.gdkey); renderCatalog(); return; }
    const list=selected[slot], i=list.indexOf(n);
    if(i>=0){ list.splice(i,1); syncFromCatalog(); if (!selected.must.includes(n) && !selected.opt.includes(n)) setKwKind(n, null); }
    else {
      list.push(n);
      const kind = cat === "title" ? "title" : (cat === "frame" ? "frame" : (cat === "emotion" ? "emotion" : (isGdKey(n) ? "gaoding" : "normal")));
      setKwKind(n, kind);
      syncFromCatalog();
    }
    renderCatalog();
  });
}
const catQueries = {};   // 每个大分类独立的搜索词
function getCatQ(){ return String(catQueries[cat]||""); }
function syncCatSearchUI(){
  const inp=$("cat-search"), clr=$("cat-search-clear");
  if (inp) inp.value = getCatQ();
  if (clr) clr.style.display = getCatQ() ? "block" : "none";
}
document.querySelectorAll("#cat-seg button").forEach(b=>b.onclick=()=>{
  document.querySelectorAll("#cat-seg button").forEach(x=>x.classList.remove("on"));b.classList.add("on");
  cat=b.dataset.cat; grade="";clothSub="";
  const cs=$("cloth-seg");
  if (cs) {
    cs.style.display = (cat==="cloth") ? "flex" : "none";
    cs.querySelectorAll("button").forEach(x=>x.classList.toggle("on", x.dataset.cc===""));
  }
  syncCatSearchUI();
  renderGrades();renderCatalog();
});
document.querySelectorAll("#cloth-seg button").forEach(b=>b.onclick=()=>{
  document.querySelectorAll("#cloth-seg button").forEach(x=>x.classList.remove("on"));b.classList.add("on");
  clothSub=b.dataset.cc||""; grade=""; renderGrades(); renderCatalog();
});
document.querySelectorAll("#slot-seg button").forEach(b=>b.onclick=()=>{
  document.querySelectorAll("#slot-seg button").forEach(x=>x.classList.remove("on"));b.classList.add("on");slot=b.dataset.slot;renderCatalog();
});
$("cat-search").oninput = e => {
  catQueries[cat] = e.target.value.trim();
  const clr=$("cat-search-clear"); if (clr) clr.style.display = e.target.value ? "block" : "none";
  renderCatalog();
};
if ($("cat-search-clear")) $("cat-search-clear").onclick = () => {
  catQueries[cat] = "";
  const inp=$("cat-search"); if (inp) inp.value = "";
  $("cat-search-clear").style.display = "none";
  renderCatalog();
};
$("grade").onchange = e => {grade=e.target.value;renderCatalog();};
$("btn-clear").onclick = () => {selected.must=[];selected.opt=[];kwKinds={};saveKwKinds();syncFromCatalog();renderCatalog();toast("已清空图鉴选择");};

/* ---------- 启动开屏动画 ---------- */
const SPLASH_SEEN_KEY = "wxs_splash_seen";
const SPLASH_DAILY_KEY = "wxs_splash_daily";
function todayStr() { const d=new Date(); return d.getFullYear()+"-"+(d.getMonth()+1)+"-"+d.getDate(); }
function shouldShowSplash() {
  let seen = false;
  try { seen = localStorage.getItem(SPLASH_SEEN_KEY) === "1"; } catch(e) {}
  if (!seen) return true; // 首次安装无论设置如何都展示一次
  const mode = cfg.splashMode || "never";
  if (mode === "always") return true;
  if (mode === "daily") {
    let last = ""; try { last = localStorage.getItem(SPLASH_DAILY_KEY) || ""; } catch(e) {}
    return last !== todayStr();
  }
  return false;
}
function markSplashShown() {
  try { localStorage.setItem(SPLASH_SEEN_KEY,"1"); localStorage.setItem(SPLASH_DAILY_KEY, todayStr()); } catch(e) {}
}
let afterSplash = null;
function initSplash() {
  const wrap = $("splash"), video = $("splash-video"), skip = $("splash-skip"), cnt = $("splash-count");
  if (!wrap || !video) { if (afterSplash) afterSplash(); return; }
  // 首帧是否展示由 head 内联脚本决定（data-splash=1）；若未设置则兜底判断
  const headDecision = document.documentElement.getAttribute("data-splash");
  const show = headDecision === null ? shouldShowSplash() : headDecision === "1";
  if (!show) {
    document.documentElement.setAttribute("data-splash","0");
    if (afterSplash) afterSplash();
    return;
  }
  markSplashShown();
  let left = Math.ceil(video.duration || 19);
  if (!isFinite(left) || left <= 0) left = 19;
  if (cnt) cnt.textContent = left;
  const tick = setInterval(() => {
    left--;
    if (cnt && left >= 0) cnt.textContent = left;
    if (left <= 0) clearInterval(tick);
  }, 1000);
  const close = () => {
    clearInterval(tick);
    document.documentElement.setAttribute("data-splash","0");
    try { video.pause(); video.currentTime = 0; } catch(e) {}
    if (skip) skip.onclick = null;
    video.onended = null;
    wrap.onclick = null;
    if (afterSplash) { const cb = afterSplash; afterSplash = null; setTimeout(cb, 150); }
  };
  // 首帧加载出来前保持透明，避免露出 WebView 默认播放按钮占位图
  const reveal = () => video.classList.add("ready");
  if (video.readyState >= 2) reveal();
  else {
    video.addEventListener("loadeddata", reveal, {once:true});
    video.addEventListener("canplay", reveal, {once:true});
    video.addEventListener("playing", reveal, {once:true});
  }
  if (skip) skip.onclick = close;
  video.onended = close;
  wrap.onclick = e => { if (e.target === video) close(); };
  const p = video.play();
  if (p && p.catch) p.catch(() => {});
}

/* ---------- 首次启动免责弹窗 ---------- */
const FIRST_KEY = "wxs_first_agreed";
const TERMS_WAIT = 10;   // 首次启动条款倒计时秒数
let firstTimer = null;
function fillLegalTerms() {
  const t = window.WXS_TERMS || {};
  const map = {disclaimer:"legal-disclaimer", agreement:"legal-agreement", privacy:"legal-privacy"};
  Object.keys(map).forEach(k => { const el = $(map[k]); if (el) el.textContent = t[k] || ""; });
}
function fillFirstTerms() {
  const t = window.WXS_TERMS || {};
  const body = $("first-body"); if (!body) return;
  const map = {disclaimer:t.disclaimer||"", agreement:t.agreement||"", privacy:t.privacy||""};
  body.innerHTML = Object.keys(map).map((k,i) =>
    `<div data-fpane="${k}" style="display:${i===0?"block":"none"}">${esc(map[k])}</div>`
  ).join("");
}
function startFirstTerms() {
  let agreed = false;
  try { agreed = localStorage.getItem(FIRST_KEY) === "1"; } catch(e) {}
  if (agreed) { afterOnboarding(); return; }
  const mask = $("first-mask"); if (!mask) { afterOnboarding(); return; }
  fillFirstTerms();
  mask.classList.add("show");
  const btn = $("first-yes");
  let left = TERMS_WAIT;
  btn.disabled = true; btn.textContent = "请阅读 " + left + "s";
  if (firstTimer) clearInterval(firstTimer);
  firstTimer = setInterval(() => {
    left--;
    if (left <= 0) { clearInterval(firstTimer); firstTimer=null; btn.disabled=false; btn.textContent="同意并使用"; }
    else btn.textContent = "请阅读 " + left + "s";
  }, 1000);
}
function initFirstLaunch() {
  const mask = $("first-mask"); if (!mask) return;
  document.querySelectorAll(".modal-tabs button[data-ftab]").forEach(b => {
    b.onclick = () => {
      document.querySelectorAll(".modal-tabs button[data-ftab]").forEach(x=>x.classList.remove("on"));
      b.classList.add("on");
      document.querySelectorAll("#first-body [data-fpane]").forEach(p => {
        p.style.display = (p.getAttribute("data-fpane")===b.dataset.ftab)?"block":"none";
      });
      $("first-body").scrollTop = 0;
    };
  });
  $("first-yes").onclick = () => {
    if ($("first-yes").disabled) return;
    try { localStorage.setItem(FIRST_KEY,"1"); } catch(e) {}
    if (firstTimer) { clearInterval(firstTimer); firstTimer=null; }
    mask.classList.remove("show");
    afterOnboarding();
  };
  $("first-no").onclick = () => {
    if (window.AndroidUpdate && window.AndroidUpdate.exitApp) window.AndroidUpdate.exitApp();
    else mask.classList.add("show");
  };
}

/* ---------- 设置 ---------- */
function applyNoFx(){
  if (document.body) document.body.classList.toggle("no-fx", !!cfg.noFx);
}
/* 界面主题：mori=森屿（默认）/ desk=数据台 / classic=经典（原版） */
function themeName(t){ return t === "classic" ? "经典" : (t === "desk" ? "数据台" : (t === "sakura" ? "樱花" : "森屿")); }
function applyTheme(){
  var t = cfg.theme || "mori";
  if (t !== "classic" && t !== "desk" && t !== "sakura") t = "mori";
  var el = document.documentElement;
  if (el && el.classList) {
    el.classList.toggle("theme-desk", t === "desk");
    el.classList.toggle("theme-mori", t === "mori");
    el.classList.toggle("theme-sakura", t === "sakura");
    return;
  }
  if (document.body && document.body.classList) {
    document.body.classList.toggle("theme-desk", t === "desk");
    document.body.classList.toggle("theme-sakura", t === "sakura");
  }
}
function loadCfgUI(){
  $("cfg-abnormal").checked=!!cfg.show_abnormal; $("cfg-sn").checked=!!cfg.show_sn;
  $("cfg-custom-kw").checked=!!cfg.custom_kw; applyCustomKwUI();
  if ($("cfg-no-fx")) $("cfg-no-fx").checked=!!cfg.noFx;
  if ($("cfg-match-mode")) $("cfg-match-mode").value = (cfg.matchMode === "any") ? "any" : "all";
  refreshMatchModeHint();
  applyNoFx();
  if ($("cfg-theme")) $("cfg-theme").value = (cfg.theme === "classic") ? "classic" : ((cfg.theme === "desk") ? "desk" : ((cfg.theme === "sakura") ? "sakura" : "mori"));
  applyTheme();
  $("cfg-workers").value=cfg.workers; $("cfg-pages").value=cfg.pages;
  $("cfg-discount-div").value=cfg.discount_div || 4500;
  $("discount-div-text").textContent=cfg.discount_div || 4500;
  $("cfg-update-url").value=cfg.updateUrl || "";
  $("cfg-splash").value=cfg.splashMode || "never";
  if ($("cfg-cloud-url")) $("cfg-cloud-url").value=cfg.cloudUrl || "";
}
/* 主题下拉：选完立即生效并落盘（不必再点「保存设置」也能立刻看到效果） */
if ($("cfg-theme")) $("cfg-theme").onchange=()=>{
  var tv = $("cfg-theme").value;
  cfg.theme = (tv === "classic" || tv === "desk" || tv === "sakura") ? tv : "mori";
  applyTheme();
  try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  toast("界面主题已切换为「" + themeName(cfg.theme) + "」");
};
$("btn-save-cfg").onclick=()=>{
  cfg.show_abnormal=$("cfg-abnormal").checked; cfg.show_sn=$("cfg-sn").checked;
  cfg.custom_kw=$("cfg-custom-kw").checked; applyCustomKwUI();
  if ($("cfg-no-fx")) cfg.noFx=$("cfg-no-fx").checked;
  if ($("cfg-theme")) { var tv = $("cfg-theme").value; cfg.theme = (tv === "classic" || tv === "desk" || tv === "sakura") ? tv : "mori"; }
  if ($("cfg-match-mode")) { cfg.matchMode = $("cfg-match-mode").value === "any" ? "any" : "all"; mode = cfg.matchMode; }
  refreshMatchModeHint();
  cfg.workers=Number($("cfg-workers").value||32); cfg.pages=Number($("cfg-pages").value||0);
  cfg.discount_div=Math.max(1,Number($("cfg-discount-div").value||4500));
  cfg.updateUrl=$("cfg-update-url").value.trim();
  cfg.splashMode=$("cfg-splash").value || "never";
  if ($("cfg-cloud-url")) cfg.cloudUrl=$("cfg-cloud-url").value.trim();
  applyNoFx(); applyTheme(); recalcDiscounts();
  localStorage.setItem("wxs_cfg",JSON.stringify(cfg)); renderResults(); saveResultCache();
  $("discount-div-text").textContent=cfg.discount_div;
  toast("设置已保存");
};
$("btn-reset-cfg").onclick=()=>{
  const login = {openid:cfg.openid, token:cfg.token, appid:cfg.appid, acct_type:cfg.acct_type};
  cfg={...DEFAULT_CFG, ...login};
  localStorage.setItem("wxs_cfg",JSON.stringify(cfg));
  loadCfgUI(); applyNoFx(); recalcDiscounts(); renderResults(); saveResultCache();
  toast("显示设置已恢复默认");
};
$("btn-clear-cache").onclick = () => {
  if (searching) { toast("搜索中，请停止后再清空"); return; }
  clearResultCache(true);
  toast("搜索缓存已清空");
};
if ($("btn-retry-failed")) $("btn-retry-failed").onclick = retryFailed;
/* 设置页：更新数据库（全量获取）——忽略 24 小时有效期，强制重拉当前列表全部账号详情；两次点击确认 */
let dbFullArmAt = 0;
if ($("btn-db-full")) $("btn-db-full").onclick = async () => {
  if (searching) { toast("搜索中，请先等待完成或停止"); return; }
  if (!isLoggedIn()) { toast("请先到「登录」扫码登录自己的账号"); return; }
  const btn = $("btn-db-full"), t = Date.now();
  if (t - dbFullArmAt > 4000) {
    dbFullArmAt = t;
    btn.textContent = "再点一次开始全量更新";
    toast("将重新拉取全部账号详情，账号多时需要几分钟，再点一次确认");
    setTimeout(() => { if (Date.now() - dbFullArmAt >= 3900) btn.textContent = "更新数据库（全量获取）"; }, 4000);
    return;
  }
  dbFullArmAt = 0; btn.textContent = "更新数据库（全量获取）";
  switchPage("search");
  toast("开始全量更新数据库…");
  doSearch(true, true);
};
/* 清空本地账号库（两次点击确认，防误触） */
let dbClearArmAt = 0;
if ($("btn-db-clear")) $("btn-db-clear").onclick = async () => {
  if (searching) { toast("搜索中，请停止后再清空"); return; }
  const btn = $("btn-db-clear"), t = Date.now();
  if (t - dbClearArmAt > 4000) {
    dbClearArmAt = t;
    btn.textContent = "再点一次确认清空本地库";
    setTimeout(() => { if (Date.now() - dbClearArmAt >= 3900) btn.textContent = "清空本地数据库"; }, 4000);
    return;
  }
  dbClearArmAt = 0; btn.textContent = "清空本地数据库";
  await clearLocalDB();
  clearResultCache(true);
  toast("本地数据库已清空，下次搜索将全量重建");
};
/* 停留页面时每 30 秒检查一次：有账号到下架/公示结束时间就自动隐藏 */
setInterval(() => {
  if (searching || !results.length) return;
  const alive = results.filter(r => !recordExpired(r)).length;
  if (_lastAliveCount >= 0 && alive < _lastAliveCount) {
    renderResults(); saveResultCache();
    toast("有账号已到下架时间，已自动隐藏");
  } else if (_lastAliveCount < 0) {
    _lastAliveCount = alive;
  }
}, 30000);
$("btn-qq-login").onclick = startQQLogin;
const GROUPS = [
  {label:"一群", num:"249354616"},
  {label:"二群", num:"1085757002"},
  {label:"三群", num:"497859655"},
  {label:"四群", num:"1128245806"},
  {label:"五群", num:"836823658"}
];
function copyGroupNum(num) {
  const ok = copyText(num);
  toast(ok ? "群号已复制："+num : "复制失败，请手动复制群号");
}
function renderGroups() {
  const box = $("group-list"); if (!box) return;
  box.innerHTML = GROUPS.map(g =>
    `<div class="group-row"><span class="g-label">${esc(g.label)}</span><span class="g-num" title="点击复制">${esc(g.num)}</span><button class="g-copy" data-num="${esc(g.num)}">复制</button></div>`
  ).join("");
  box.querySelectorAll(".g-copy").forEach(b => b.onclick = () => copyGroupNum(b.dataset.num));
  box.querySelectorAll(".g-num").forEach(el => el.onclick = () => copyGroupNum(el.textContent.trim()));
}
renderGroups();
// 兼容旧元素（若其它页面仍引用）
function copyGroup() { if (GROUPS[0]) copyGroupNum(GROUPS[0].num); }
if ($("btn-copy-group")) $("btn-copy-group").onclick = copyGroup;
if ($("group-num")) $("group-num").onclick = copyGroup;
$("btn-check-update").onclick = checkUpdate;
if ($("force-retry")) $("force-retry").onclick = () => { if (gateVersion) forceDownload(); };

/* ---------- init ---------- */
(async function init(){
  // 远程开关：启动即检查一次（异步，不阻塞界面）
  try { checkControl(); } catch(e) {}
  let cfgChanged = false;
  if (!cfg.updateUrl) { cfg.updateUrl = DEFAULT_CFG.updateUrl; cfgChanged = true; }
  if (cfg.appid !== "101478665") { cfg.appid = "101478665"; cfgChanged = true; }
  if (cfg.workers === 16) { cfg.workers = 32; cfgChanged = true; }
  if (cfg.openid === LEGACY_OPENID || cfg.token === LEGACY_TOKEN) {
    cfg.openid = ""; cfg.token = ""; cfgChanged = true;
  }
  // v18.1：覆盖安装后 localStorage 可能丢失，从独立文件恢复登录态
  if (restoreLoginStateFromFile()) cfgChanged = true;
  if (cfgChanged) {
    try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
  }
  refreshQQLoginStatus();
  loadCfgUI();
  initFoldState(); // v18.6：恢复数值区间/更多条件/神兵折叠状态
  applySearchModeUI();
  // 云端搜索已停用，启动不自动拉数据包
  // 每次启动检查更新：发现 force 强更时拦截，必须更新后才能进入
  setTimeout(() => { try { checkUpdateOnStart(); } catch(e) {} }, 1500);
  // v16.16：每次启动检测登录态是否有效，无效提示重新登录（强更拦截时不弹）
  setTimeout(() => { try { checkLoginValidOnStartup(); } catch(e) {} }, 2200);
  fillLegalTerms();
  initFirstLaunch();
  initTutorial();   // 教程按钮先绑定，避免无开屏时教程回调早于绑定
  initPcPicker();
  initZonePicker();
  afterSplash = startFirstTerms;   // 开屏结束（跳过或播完）后才弹条款并重新计时
  initSplash();
  if (window.AndroidUpdate && window.AndroidUpdate.appVersion) {
    try {
      const parts = window.AndroidUpdate.appVersion().split("|");
      CUR_VERSION = {name: parts[0]||"3.0", code: Number(parts[1]||21)};
    } catch(e) {}
  }
  $("app-version").textContent = CUR_VERSION.name+" ("+CUR_VERSION.code+")";
  restoreResultCache();
  /* v16.5/v16.6：清理旧版误注入的关键词标签；当前二次筛选仍选中的宠物保留同步勾选 */
  if (Array.isArray(cfg.petAttrSyncedKws) && cfg.petAttrSyncedKws.length) {
    const activeTargets = new Set((Array.isArray(cfg.petAttrTargets) ? cfg.petAttrTargets : []).map(petBaseNameOf));
    const stale = cfg.petAttrSyncedKws.filter(k => !activeTargets.has(petBaseNameOf(k)));
    stale.forEach(k => {
      const i = selected.must.indexOf(k); if (i >= 0) selected.must.splice(i, 1);
      const j = keywords.indexOf(k); if (j >= 0) keywords.splice(j, 1);
      if (!selected.must.includes(k) && !selected.opt.includes(k)) setKwKind(k, null);
    });
    cfg.petAttrSyncedKws = cfg.petAttrSyncedKws.filter(k => !stale.includes(k));
    try { localStorage.setItem("wxs_cfg", JSON.stringify(cfg)); } catch(e) {}
    if (stale.length) syncFromCatalog();
  }
  loadLocalDB().then(() => { updateLocalDBInfo(); }).catch(() => {});
  // 价格下限默认值：缓存里没有价格条件时，默认填101（只看101元以上的号）
  if ($("priceMin") && !$("priceMin").value) {
    const def = Number(cfg.priceMinDefault || 0);
    if (def > 0) $("priceMin").value = def;
  }
  recalcDiscounts();
  try {
    catalog = window.WXS_CATALOG || {};
    _petKwSet = null; _itemKwSet = null;
    // 情绪作为图鉴的一个分类：名字=称号名，id=称号ID
    catalog.emotion = Object.keys(EMOTIONS).map(n => ({id:String(EMOTIONS[n]), name:n, grade:"情绪", sub:"", era:9}));
    renderGrades(); renderCatalog();
    console.log("catalog ready");
  } catch(e){ toast("图鉴加载失败："+e.message); console.log("catalog failed: "+e.message); }
  mapsReady = Promise.all([loadScript("petlist_data.js"), loadScript("item_data.js"), loadScript("gem_data.js"), loadScript("weaponskin_data.js"), loadScript("frame_data.js"), loadScript("title_data.js")]).then(() => {
    petMap = window.WXS_PETLIST || {};
    itemMap = window.WXS_ITEM || {};
    gemMap = window.WXS_GEM || {};
    weaponSkinMap = window.WXS_WEAPON_SKIN || {};
    frameMap = window.WXS_FRAMES || {};
    titleMap = window.WXS_TITLES || {};
    _titleName2Ids = null; _frameName2Ids = null;
    syncExtraCatalog();
    console.log("search maps ready");
  }).catch(e => {
    toast("搜索资源加载失败："+e.message);
    console.log("maps failed: "+e.message);
  });
  favsReady = loadFavorites(false);
})();
/* 远程开关：切回前台、定时轮询（每 60 秒）都检查一次，实现后台实时控制 */
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { try { checkControl(); } catch(e) {} }
});
setInterval(() => { if (!document.hidden) { try { checkControl(); } catch(e) {} } }, 60000);

bindAttrPicker();
bindPetAttrPicker();
bindInfoModal();
