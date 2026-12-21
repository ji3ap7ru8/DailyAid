import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand, paintAvatar } from "../../assets/apps.js";
import { holdAwake, releaseAwake } from "../../assets/tools/wakelock.js";

// 家庭定位：families/{家庭ID}/locations/{uid} = { name, lat, lng, acc, updatedAt }，只有開啟分享的人才有資料
// 地圖：Leaflet + OpenStreetMap（免金鑰），成員即時位置直接標記在網頁地圖上，不需開啟 Google 地圖。
const $ = (id) => document.getElementById(id);
const esc = (s = "") => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const LF_JS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js";
const LF_CSS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css";
const STALE = 300000; // 超過 5 分鐘沒更新視為「最後位置」
const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

let F, A, auth, db, uid = "", fid = "", nick = "", photo = "", myRef = null;
let me = null, watchId = null, sharing = false, sent = null, focus = "", zoomNext = false;
let L = null, map = null, tiles = null, tileErr = 0, didFit = false;
let members = [], locs = {};
const marks = {}, rings = {}, unsubs = [];
let meet = null, meetRef = null, flag = null, battery = null, pickFor = "me";
let found = [], fake = null, picking = false, sheetIds = null, sheetView = "", sayTimer = 0; // fake：手動指定的位置；sheetView：list／menu／ids
const NEAR = 46; // 畫面上距離小於此像素的成員合併成一個標記
const shareKey = () => "dailyaid.location.share." + uid;
const offKey = () => "dailyaid.location.off." + uid;
const fakeKey = () => "dailyaid.location.fake." + uid;
const load = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const save = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* 無痕模式 */ } };
const locating = () => load(offKey()) !== "1";
const say = (t) => {
  const m = $("msg");
  m.textContent = t;
  m.hidden = !t;
  clearTimeout(sayTimer);
  if (t) sayTimer = setTimeout(() => { m.hidden = true; m.textContent = ""; }, 6000);
};
const meters = (a, b) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos(a.lat * Math.PI / 180)) * 111320;
const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? "剛剛" : m < 60 ? m + " 分鐘前" : m < 1440 ? Math.floor(m / 60) + " 小時前" : Math.floor(m / 1440) + " 天前"; };
const dist = (m) => (m < 1000 ? Math.round(m) + " 公尺" : (m / 1000).toFixed(1) + " 公里");
const untilKey = () => "dailyaid.location.until." + uid;
const durationKey = () => "dailyaid.location.duration." + uid;
const until = () => Number(load(untilKey())) || 0; // 0 = 一直分享
const alive = (p) => (p && !(p.until && p.until < Date.now()) ? p : undefined); // 限時分享到期就不再顯示
const posOf = (id) => (id === uid && me) || alive(locs[id]);
const batText = (id) => {
  const p = id === uid && battery ? { bat: Math.round(battery.level * 100), chg: battery.charging } : alive(locs[id]);
  return p && Number.isFinite(p.bat) ? "・電量 " + p.bat + "%" + (p.chg ? "⚡" : "") : "";
};
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請檢查 Firestore 規則。" : "同步失敗，請檢查網路。");

/* ---------------- 定位（iOS：需 HTTPS、只能在前景取得；進入頁面自動定位，使用者關閉過則不定位） ---------------- */
function useFake() {
  stopWatch();
  me = { lat: fake.lat, lng: fake.lng, acc: 10, updatedAt: Date.now() };
  say("");
  upload(true);
}
function startWatch() {
  if (fake) { useFake(); draw(); return; }
  if (watchId !== null) return;
  if (!navigator.geolocation || !window.isSecureContext) { say("無法定位，請使用 HTTPS 並允許定位。"); return; }
  $("hint").textContent = "定位中…";
  $("hint").hidden = false;
  watchId = navigator.geolocation.watchPosition((p) => {
    const acc = Math.round(p.coords.accuracy);
    if (me && acc > 1000 && Date.now() - me.updatedAt < 60000) return; // 忽略瞬間的粗略定位，避免位置亂跳
    const first = !me;
    me = { lat: p.coords.latitude, lng: p.coords.longitude, acc: acc, updatedAt: Date.now() };
    say("");
    upload();
    if (first && focus === uid) zoomNext = true;
    draw(first && focus === uid);
  }, (err) => {
    if (err.code === 1) {
      stopWatch();
      setShare(false);
      say("請到「設定 › 隱私權與安全性 › 定位服務 › Safari 網站」允許定位。");
    } else say("暫時定位不到，會自動重試。");
    $("hint").hidden = true;
    draw();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function stopWatch() {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}
// 節流：移動超過 5 公尺且間隔 3 秒，或滿 30 秒才寫入
function upload(force) {
  if (!sharing || !me) return;
  const dt = sent ? Date.now() - sent.at : Infinity;
  if (!force && dt < 30000 && !(dt >= 3000 && meters(sent, me) > 5)) return;
  sent = { lat: me.lat, lng: me.lng, acc: me.acc, at: Date.now() };
  const data = { name: nick, lat: me.lat, lng: me.lng, acc: me.acc, updatedAt: Date.now() };
  if (until()) data.until = until();
  if (battery) { data.bat = Math.round(battery.level * 100); data.chg = battery.charging; }
  F.setDoc(myRef, data)
    .catch((e) => say(errText(e)));
}
async function setShare(on) {
  sharing = on;
  sent = null;
  on ? holdAwake("location") : releaseAwake("location"); // 分享中保持螢幕不休眠，定位才不會中斷
  save(shareKey(), on ? "1" : null);
  if (!on) save(untilKey(), null);
  else if (!until()) {
    const preset = Number(load(durationKey())) || 0;
    if (preset) save(untilKey(), String(Date.now() + preset * 60000));
  }
  renderSheet();
  if (on) { save(offKey(), null); startWatch(); upload(true); }
  else await F.deleteDoc(myRef).catch((e) => say(errText(e)));
  draw();
}

// 限時分享：到期自動停止
function checkExpiry() {
  if (until() && until() <= Date.now()) setShare(false);
}
function setDuration(min) {
  save(durationKey(), String(min));
  if (sharing) {
    save(untilKey(), min ? String(Date.now() + min * 60000) : null);
    upload(true);
  }
  draw();
}
function setFake(pos) {
  fake = pos;
  save(fakeKey(), pos ? JSON.stringify(pos) : null);
  save(offKey(), null);
  me = null;
  sent = null;
  focus = uid;
  zoomNext = true;
  startWatch();
  draw(true);
}

/* ---------------- 指定位置：拖動地圖，讓中央圖釘停在想要的地點 ---------------- */
function setPicking(on, what = "me") {
  picking = on;
  pickFor = what;
  $("pickText").textContent = what === "me" ? "搜尋或拖動地圖，選擇你的位置" : "搜尋或拖動地圖，選擇集合點";
  $("pickTop").hidden = !on;
  if (!on) { $("pickRes").hidden = true; $("pickRes").innerHTML = ""; $("pickQ").value = ""; $("pickQ").blur(); found = []; }
  focus = "";
  $("pick").hidden = !on;
  $("cross").hidden = !on;
  document.body.classList.toggle("picking", on);
}

/* ---------------- 搜尋地點（OpenStreetMap Nominatim，免金鑰；需按搜尋，不即時查詢） ---------------- */
async function searchPlace(q) {
  q = q.trim();
  if (!q) return;
  const box = $("pickRes");
  box.hidden = false;
  box.innerHTML = '<li class="tip">搜尋中…</li>';
  $("pickQ").blur();
  try {
    const r = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=zh-TW&q=" + encodeURIComponent(q));
    if (!r.ok) throw new Error("http");
    found = (await r.json()).filter((d) => Number.isFinite(Number(d.lat)) && Number.isFinite(Number(d.lon)));
  } catch (e) {
    found = [];
    box.innerHTML = '<li class="tip">搜尋失敗，請檢查網路</li>';
    return;
  }
  if (!found.length) { box.innerHTML = '<li class="tip">找不到這個地點</li>'; return; }
  box.innerHTML = found.map((d, i) => {
    const full = d.display_name || "", name = d.name || full.split(",")[0];
    return '<li><button type="button" data-i="' + i + '"><b>' + esc(name) + "</b><small>" + esc(full) + "</small></button></li>";
  }).join("");
}

/* ---------------- 底部彈窗：家人清單／設定／單一成員 ---------------- */
function openSheet(v) {
  if (Array.isArray(v)) {
    if (v.length === 1 && v[0] === uid) v = "menu";
    else { sheetIds = v; sheetView = "ids"; }
  }
  if (typeof v === "string") { sheetIds = null; sheetView = v; }
  renderSheet();
  $("sheet").hidden = false;
}
function closeSheet() {
  sheetView = "";
  sheetIds = null;
  $("sheet").hidden = true;
}
function renderControls() {
  const preset = Number(load(durationKey())) || 0;
  const n = members.filter((m) => (m.uid === uid ? sharing && !!me : !!posOf(m.uid))).length;
  $("shareAction").textContent = sharing ? "停止分享" : "分享位置";
  $("shareAction").classList.toggle("on", sharing);
  $("live").hidden = !sharing;
  $("shareAction").setAttribute("aria-pressed", sharing ? "true" : "false");
  $("memberCount").textContent = n ? String(n) : "";
  $("durSeg").querySelectorAll("[data-min]").forEach((b) => b.setAttribute("aria-pressed", Number(b.dataset.min) === preset ? "true" : "false"));
  $("meetBtn").disabled = !map;
  $("meetBtn").textContent = meet ? "移動集合點" : "設定集合點";
  $("meetShow").hidden = !meet;
  $("pickBtn").disabled = !map;
  $("realBtn").hidden = !fake;
}

function showAllMembers() {
  if (!map) return;
  focus = "";
  const pts = members.map((m) => posOf(m.uid)).filter(Boolean).map((p) => [p.lat, p.lng]);
  if (!pts.length) { say("還沒有人分享位置"); return; }
  if (pts.length === 1) map.setView(pts[0], 16, { animate: true });
  else map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 17, animate: true });
  renderList();
}

function showMyLocation() {
  if (!map) return;
  focus = uid;
  zoomNext = true;
  if (!me) { save(offKey(), null); startWatch(); return; }
  draw(true);
}

function renderSheet() {
  if (!sheetView) return;
  const ids = sheetView === "ids" ? sheetIds : [];
  const one = ids.length === 1 ? ids[0] : "";
  const isMeet = one === "_meet";
  const m = members.find((x) => x.uid === one);
  const target = isMeet ? meet : one && posOf(one);
  if (one && !target) { closeSheet(); return; } // 對方停止分享或集合點已移除
  $("people").hidden = sheetView !== "list";
  $("menu").hidden = sheetView !== "menu";
  $("goBox").hidden = !target;
  $("group").hidden = !(ids.length > 1);
  $("sheetTitle").textContent = sheetView === "list" ? "家人" : sheetView === "menu" ? "設定" : isMeet ? "集合點" : one ? (m ? m.name : "家人") : ids.length + " 位家人在這裡";
  if (target) {
    const at = target.lat + "," + target.lng, mine = posOf(uid);
    $("goInfo").textContent = isMeet ? meet.name + " 設定・" + ago(meet.updatedAt) : ago(target.updatedAt) + batText(one) + (mine ? "・距你 " + dist(meters(mine, target)) : "");
    $("appleGo").href = "https://maps.apple.com/?daddr=" + at;
    $("googleGo").href = "https://www.google.com/maps/dir/?api=1&destination=" + at;
    $("meetDel").hidden = !isMeet;
    return;
  }
  if (ids.length > 1) {
    $("group").innerHTML = ids.map((id) => {
      const mm = members.find((x) => x.uid === id), p = posOf(id);
      if (!mm || !p) return "";
      return '<li><button type="button" data-id="' + esc(id) + '"><b>' + esc(mm.name) + (id === uid ? "（你）" : "") + "</b><small>" + ago(p.updatedAt) + batText(id) + "</small></button></li>";
    }).join("");
  }
}

function loadLeaflet() {
  return new Promise((res, rej) => {
    if (window.L) { res(); return; }
    const c = document.createElement("link");
    c.rel = "stylesheet";
    c.href = LF_CSS;
    document.head.append(c);
    const s = document.createElement("script");
    s.src = LF_JS;
    s.onload = res;
    s.onerror = rej;
    document.head.append(s);
  });
}
function setTiles() {
  tileErr = 0;
  tiles = L.tileLayer(OSM, { maxZoom: 19, attribution: "&copy; OpenStreetMap", crossOrigin: false });
  tiles.on("tileerror", () => { tileErr++; if (tileErr === 8) say("地圖載入不順，請檢查網路。"); });
  tiles.on("tileload", () => { if (tileErr) { tileErr = 0; if ($("msg").textContent.indexOf("地圖載入") >= 0) say(""); } });
  tiles.addTo(map);
}
async function initMap() {
  try { await loadLeaflet(); } catch (e) {
    say("地圖載入失敗，請檢查網路。");
    ["fitBtn", "myMapBtn"].forEach((id) => { $(id).hidden = true; });
    return;
  }
  L = window.L;
  map = L.map("map", { zoomControl: false, attributionControl: false, worldCopyJump: true }).setView([23.7, 121], 7);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  L.control.attribution({ position: "bottomright", prefix: false }).addTo(map);
  setTiles();
  map.on("dragstart", () => { focus = ""; renderList(); }); // 使用者自己拖動地圖後，就不再自動跟隨
  map.on("zoomend", syncMarks);
  map.on("click", (e) => { if (picking) map.panTo(e.latlng); });
  const fix = () => { if (map) map.invalidateSize(); };
  window.addEventListener("resize", fix);
  window.addEventListener("orientationchange", () => setTimeout(fix, 300));
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(fix).observe($("mapBox"));
  setTimeout(fix, 200);
  draw(true);
}
// 依畫面像素距離分組，縮放後會重新分組
function groups() {
  const out = [];
  members.forEach((m) => {
    const p = posOf(m.uid);
    if (!p) return;
    const pt = map.project([p.lat, p.lng], map.getZoom());
    const g = out.find((x) => x.pt.distanceTo(pt) < NEAR);
    if (g) g.list.push(m);
    else out.push({ pt: pt, p: p, list: [m] }); // 自己排在最前面，重疊時以自己的座標為準
  });
  return out;
}
function makeMark(list) {
  const mineIn = list.some((m) => m.uid === uid), many = list.length > 1;
  const el = document.createElement("div");
  el.className = "pin-av" + (mineIn ? " me" : "");
  const stack = document.createElement("div");
  stack.className = "stack";
  list.slice(0, 3).forEach((m) => {
    const av = document.createElement("span");
    paintAvatar(av, many ? 36 : 44, m.name, m.photo);
    stack.append(av);
  });
  if (list.length > 3) {
    const more = document.createElement("em");
    more.textContent = "+" + (list.length - 3);
    stack.append(more);
  }
  if (!many) {
    const dot = document.createElement("i");
    dot.className = "dot";
    stack.append(dot);
  }
  const tag = document.createElement("b");
  tag.textContent = many ? (mineIn ? "你和 " + (list.length - 1) + " 位家人" : list.length + " 位家人") : list[0].name + (mineIn ? "（你）" : "");
  el.append(stack, tag);
  const mk = L.marker([0, 0], { icon: L.divIcon({ className: "pin-wrap", html: el, iconSize: [0, 0] }), zIndexOffset: mineIn ? 1000 : 0, keyboard: false }).addTo(map);
  const ids = list.map((m) => m.uid);
  mk.on("click", () => {
    if (picking) return;
    if (!many) { focus = ids[0]; zoomNext = true; draw(true); if (!mineIn) openSheet(ids); return; }
    openSheet(ids);
  });
  return { mk: mk, el: el };
}
function syncMarks() {
  if (!map) return;
  const livePins = {}, liveRings = {};
  groups().forEach((g) => {
    const key = g.list.map((m) => m.uid + m.name + m.photo).join("|");
    livePins[key] = true;
    const k = marks[key] || (marks[key] = makeMark(g.list));
    k.mk.setLatLng([g.p.lat, g.p.lng]);
    k.el.classList.toggle("old", g.list.every((m) => Date.now() - posOf(m.uid).updatedAt > STALE));
    g.list.forEach((m) => {
      const p = posOf(m.uid);
      liveRings[m.uid] = true;
      const r = rings[m.uid] || (rings[m.uid] = L.circle([p.lat, p.lng], { radius: 1, weight: 1, color: "#2f62b8", fillColor: "#2f62b8", fillOpacity: 0.1, interactive: false }).addTo(map));
      const show = p.acc && p.acc < 2000;
      r.setLatLng([p.lat, p.lng]);
      r.setRadius(Math.max(p.acc || 0, 1));
      r.setStyle({ opacity: show ? 0.5 : 0, fillOpacity: show ? 0.1 : 0 });
    });
  });
  Object.keys(marks).forEach((key) => {
    if (livePins[key]) return;
    map.removeLayer(marks[key].mk);
    delete marks[key];
  });
  Object.keys(rings).forEach((id) => {
    if (liveRings[id]) return;
    map.removeLayer(rings[id]);
    delete rings[id];
  });
}
function center(fit) {
  if (!map) return;
  const f = focus && posOf(focus);
  if (f) {
    if (fit || zoomNext) { map.setView([f.lat, f.lng], Math.max(map.getZoom(), 16), { animate: true }); zoomNext = false; }
    else map.panTo([f.lat, f.lng]);
    return;
  }
  if (!fit) return;
  const pts = members.map((m) => posOf(m.uid)).filter(Boolean).map((p) => [p.lat, p.lng]);
  if (!pts.length) return;
  if (pts.length === 1) map.setView(pts[0], 16);
  else map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 17 });
}

/* ---------------- 集合點：families/{家庭ID}/locations/_meet ---------------- */
function syncFlag() {
  if (map) {
    if (meet && !flag) {
      // 旗子畫在座標下方，避免和成員頭像互相遮住
      flag = L.marker([meet.lat, meet.lng], { icon: L.divIcon({ className: "pin-wrap", html: '<div class="meet-flag">🚩<b>集合點</b></div>', iconSize: [0, 0] }), zIndexOffset: -100, keyboard: false }).addTo(map);
      flag.on("click", () => { if (!picking) openSheet(["_meet"]); });
    }
    if (meet) flag.setLatLng([meet.lat, meet.lng]);
    else if (flag) { map.removeLayer(flag); flag = null; }
  }
}
function setMeet(pos) {
  const job = pos ? F.setDoc(meetRef, { name: nick, lat: pos.lat, lng: pos.lng, updatedAt: Date.now() }) : F.deleteDoc(meetRef);
  job.catch((e) => say(errText(e)));
}

/* ---------------- 家人清單（在彈窗中） ---------------- */
function renderList() {
  const mine = posOf(uid);
  $("people").innerHTML = members.map((m) => {
    const id = m.uid, p = posOf(id);
    let info;
    if (!p) info = id === uid ? "未定位" : "未分享";
    else if (id === uid) info = (fake ? "指定位置" : "實際位置") + "・" + (sharing ? "分享中" : "未分享");
    else info = (Date.now() - p.updatedAt > STALE ? "最後位置・" : "") + ago(p.updatedAt) + batText(id) + (mine ? "・距你 " + dist(meters(mine, p)) : "");
    return '<li><button type="button" data-id="' + esc(id) + '"' + (p ? "" : " disabled") + '><span class="txt"><b>' + esc(m.name) + (id === uid ? "（你）" : "") + "</b><small>" + info + '</small></span><span class="go-i" aria-hidden="true">›</span></button></li>';
  }).join("");
  $("people").querySelectorAll("li").forEach((li, i) => {
    const av = document.createElement("span");
    paintAvatar(av, 40, members[i].name, members[i].photo);
    av.style.flex = "none";
    li.firstChild.prepend(av);
  });
  if (members.some((m) => posOf(m.uid))) $("hint").hidden = true;
}
function draw(fit) {
  syncMarks();
  syncFlag();
  renderControls();
  renderList();
  renderSheet();
  center(fit);
}

/* ---------------- 左側欄（電腦版顯示）：展開所有應用程式，點擊即切換 ---------------- */
const root = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root).pathname === location.pathname).map(({ name, icon, url }) => {
  const href = new URL(url, root), here = href.pathname === location.pathname;
  return '<li><a href="' + esc(href.href) + '"' + (here ? ' aria-current="page" class="on"' : "") + '><img src="' + esc(new URL(icon, root).href) + '" alt="" width="28" height="28">' + esc(name) + "</a></li>";
}).join("");
// 左側欄「應用程式」與「帳號」：點哪個就展開哪個；把展開中的收合時，另一個自動展開
const SECS = [["secApps", "sideList"], ["secAcct", "sideAcct"]];
const setSection = (openId) => SECS.forEach(([btn, box]) => {
  const on = btn === openId;
  $(btn).setAttribute("aria-expanded", on);
  $(btn).classList.toggle("on", on);
  $(box).hidden = !on;
});
SECS.forEach(([btn], i) => $(btn).addEventListener("click", () => {
  const isOpen = $(btn).getAttribute("aria-expanded") === "true";
  setSection(isOpen ? SECS[1 - i][0] : btn);
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!A || !confirm("確定要登出嗎？")) return;
  if (sharing) await setShare(false);
  stopWatch();
  unsubs.forEach((u) => u());
  try { await A.signOut(auth); location.replace("../../"); } catch (err) { say("登出失敗。"); }
});

function showState(msg, action = "") {
  $("board").hidden = true;
  $("state").hidden = false;
  $("state").innerHTML = esc(msg) + action;
}

async function boot() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const [{ initializeApp }, Au, Fs] = await Promise.all(["app", "auth", "firestore"].map((n) => import(V + "/firebase-" + n + ".js")));
  A = Au; F = Fs;
  const app = initializeApp(firebaseConfig);
  auth = A.getAuth(app); db = F.getFirestore(app);
  const user = await new Promise((res) => { const off = A.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { location.replace("../../"); return; }
  uid = user.uid;
  const prof = (await F.getDoc(F.doc(db, "users", uid))).data() || {};
  nick = user.displayName || prof.displayName || (user.email || "").split("@")[0] || "家人";
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  fid = prof.familyId || "";
  if (!fid) {
    showState("請先加入家庭\n回首頁點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }
  myRef = F.doc(db, "families", fid, "locations", uid);
  meetRef = F.doc(db, "families", fid, "locations", "_meet");
  photo = prof.photoURL || "";
  members = [{ uid: uid, name: nick, photo: photo }];
  $("state").hidden = true;
  $("board").hidden = false;
  renderList();
  initMap();
  unsubs.push(F.onSnapshot(F.query(F.collection(db, "users"), F.where("familyId", "==", fid)), (s) => {
    members = s.docs.map((d) => ({ uid: d.id, name: d.data().displayName || (d.data().email || "").split("@")[0] || "家人", photo: d.data().photoURL || "" }))
      .sort((a, b) => (b.uid === uid) - (a.uid === uid) || a.name.localeCompare(b.name, "zh-Hant"));
    draw(!didFit);
  }, (e) => say(errText(e))));
  unsubs.push(F.onSnapshot(F.collection(db, "families", fid, "locations"), (s) => {
    locs = {};
    s.docs.forEach((d) => { locs[d.id] = d.data(); });
    meet = locs._meet || null;
    const has = members.some((m) => posOf(m.uid));
    draw(!didFit && has); // 第一次收到位置時，自動縮放到看得到全家
    if (has && map) didFit = true;
  }, (e) => say(errText(e))));
  try {
    const f = JSON.parse(load(fakeKey()));
    if (f && Number.isFinite(f.lat) && Number.isFinite(f.lng)) fake = f;
  } catch (e) { /* 資料損毀就用實際位置 */ }
  // 電量：Android／電腦版 Chrome 支援，iPhone 不支援
  if (navigator.getBattery) navigator.getBattery().then((b) => {
    battery = b;
    const changed = () => { upload(true); draw(); };
    b.addEventListener("levelchange", changed);
    b.addEventListener("chargingchange", changed);
    changed();
  }).catch(() => {});
  checkExpiry();
  if (locating()) {
    focus = uid;
    zoomNext = true;
    if (load(shareKey()) === "1") setShare(true);
    else startWatch();
  }
  draw();
  setInterval(() => {
    checkExpiry();
    if (fake && me) me.updatedAt = Date.now();
    // 巡檢：分享中卻超過 90 秒沒有新位置、或定位已中斷，就自動重新定位
    if (!fake && locating() && (sharing || me)) {
      if (watchId === null || (me && Date.now() - me.updatedAt > 90000 && !document.hidden)) { stopWatch(); startWatch(); }
    }
    upload();
    if (!document.hidden) draw();
  }, 30000);
}

$("fitBtn").addEventListener("click", showAllMembers);
$("myMapBtn").addEventListener("click", showMyLocation);
$("shareAction").addEventListener("click", () => setShare(!sharing));
$("peopleBtn").addEventListener("click", () => openSheet("list"));
$("moreBtn").addEventListener("click", () => openSheet("menu"));
$("durSeg").addEventListener("click", (e) => {
  const b = e.target.closest("[data-min]");
  if (b) setDuration(Number(b.dataset.min));
});
$("pickBtn").addEventListener("click", () => { closeSheet(); setPicking(true); });
$("realBtn").addEventListener("click", () => { setFake(null); closeSheet(); });
$("pickCancel").addEventListener("click", () => setPicking(false));
$("pickSearch").addEventListener("submit", (e) => { e.preventDefault(); searchPlace($("pickQ").value); });
$("pickRes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-i]");
  const d = b && found[Number(b.dataset.i)];
  if (!d || !map) return;
  focus = "";
  map.setView([Number(d.lat), Number(d.lon)], 17, { animate: true });
  $("pickRes").hidden = true; // 圖釘已移到該地點，再微調後按「確定」
});
$("pickOk").addEventListener("click", () => {
  const c = map.getCenter().wrap();
  const what = pickFor;
  setPicking(false);
  if (what === "me") setFake({ lat: c.lat, lng: c.lng });
  else setMeet({ lat: c.lat, lng: c.lng });
});
$("meetBtn").addEventListener("click", () => { closeSheet(); setPicking(true, "meet"); });
$("meetShow").addEventListener("click", () => {
  if (!meet || !map) return;
  focus = "";
  renderList();
  map.setView([meet.lat, meet.lng], Math.max(map.getZoom(), 16));
  openSheet(["_meet"]);
});
$("meetDel").addEventListener("click", () => { closeSheet(); setMeet(null); });
$("sheetClose").addEventListener("click", closeSheet);
$("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) closeSheet(); });
$("group").addEventListener("click", (e) => {
  const b = e.target.closest("[data-id]");
  if (!b) return;
  focus = b.dataset.id;
  zoomNext = true;
  if (focus === uid) closeSheet(); else openSheet([focus]);
  draw(true);
});
$("people").addEventListener("click", (e) => {
  const b = e.target.closest("[data-id]");
  if (!b) return;
  focus = b.dataset.id;
  zoomNext = true;
  closeSheet();
  draw(true);
});
// 回到前景：iOS 可能已悄悄停掉定位，一律重新啟動並立即回報位置（分享中的狀態會一直保留，直到你按「停止分享」）
const resume = () => {
  if (document.hidden || !uid) return;
  checkExpiry();
  if (map) map.invalidateSize();
  if (sharing) holdAwake("location");
  sent = null;
  if (fake && me) me.updatedAt = Date.now();
  if (!fake && locating() && (sharing || me)) { stopWatch(); startWatch(); }
  upload(true);
  draw();
};
document.addEventListener("visibilitychange", resume);
window.addEventListener("focus", resume);
window.addEventListener("pagehide", () => { stopWatch(); unsubs.forEach((u) => u()); });
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

boot().catch((err) => { console.error(err); showState("載入失敗，請檢查網路後重新開啟。"); });
