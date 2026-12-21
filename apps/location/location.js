import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand, paintAvatar } from "../../assets/apps.js";
import { mapsKey } from "./config.js";
import { holdAwake, releaseAwake } from "../../assets/tools/wakelock.js";

// 家庭定位：families/{家庭ID}/locations/{uid} = { name, lat, lng, acc, updatedAt }，只有開啟分享的人才有資料
const $ = (id) => document.getElementById(id);
const esc = (s = "") => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let F, A, auth, db, uid = "", fid = "", nick = "", photo = "", Pin = null, myRef = null;
let me = null, watchId = null, sharing = false, sent = null, focus = "", map = null, shown = "";
let members = [], locs = {};
const marks = {}, unsubs = [];
const shareKey = () => `dailyaid.location.share.${uid}`;
const say = (t) => { $("msg").textContent = t; $("msg").hidden = !t; };
const meters = (a, b) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos(a.lat * Math.PI / 180)) * 111320;
const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? "剛剛" : m < 60 ? `${m} 分鐘前` : m < 1440 ? `${Math.floor(m / 60)} 小時前` : `${Math.floor(m / 1440)} 天前`; };
const posOf = (id) => (id === uid && me) || locs[id];

/* ---------------- 定位（iOS：需 HTTPS、由使用者點按後才詢問權限、只能在前景取得） ---------------- */
function startWatch() {
  if (watchId !== null) return;
  if (!navigator.geolocation || !window.isSecureContext) { say("此瀏覽器無法定位，請以 https 網址開啟。"); return; }
  $("hint").textContent = "定位中…";
  $("hint").hidden = false;
  watchId = navigator.geolocation.watchPosition((p) => {
    me = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), updatedAt: Date.now() };
    say("");
    upload();
    draw();
  }, (err) => {
    if (err.code === 1) {
      stopWatch();
      setShare(false);
      say("定位權限未開啟。請到 iPhone「設定 → 隱私權與安全性 → 定位服務」開啟定位服務，並將「Safari 網站」設為「使用 App 期間」、開啟「精確位置」，再回來重試。");
    } else say("暫時抓不到位置，會自動再試。");
    draw();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function stopWatch() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}
// 節流：移動超過 5 公尺且間隔 3 秒，或滿 30 秒才寫入
function upload(force) {
  if (!sharing || !me || document.hidden) return;
  const dt = sent ? Date.now() - sent.at : Infinity;
  if (!force && dt < 30000 && !(dt >= 3000 && meters(sent, me) > 5)) return;
  sent = { ...me, at: Date.now() };
  F.setDoc(myRef, { name: nick, lat: me.lat, lng: me.lng, acc: me.acc, updatedAt: Date.now() })
    .catch((e) => say(errText(e)));
}
async function setShare(on) {
  sharing = on;
  sent = null;
  $("shareSw").checked = on;
  on ? holdAwake("location") : releaseAwake("location"); // 分享中保持螢幕不休眠，定位才不會中斷
  try { on ? localStorage.setItem(shareKey(), "1") : localStorage.removeItem(shareKey()); } catch (e) { /* 無痕模式 */ }
  if (on) { startWatch(); upload(true); }
  else await F.deleteDoc(myRef).catch((e) => say(errText(e)));
}
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已開放 families/{家庭ID}/locations。" : "同步失敗，請檢查網路。");

/* ---------------- 地圖 ---------------- */
function loadMap() {
  if (!mapsKey) return;
  window.gm_authFailure = () => { map = null; $("map").hidden = true; shown = ""; say("Google 地圖金鑰無效，已改用簡易地圖。"); draw(); };
  window.daMapReady = () => {
    // 大頭貼標記：自訂圖層，圖片失敗時顯示名稱第一個字
    Pin = class extends google.maps.OverlayView {
      constructor() {
        super();
        this.el = document.createElement("div");
        this.el.className = "pin-av";
        this.av = document.createElement("span");
        this.tag = document.createElement("b");
        this.el.append(this.av, this.tag);
      }
      update(p, name, url, old) {
        this.pos = new google.maps.LatLng(p.lat, p.lng);
        this.el.classList.toggle("old", old);
        if (this.key !== `${name}|${url}`) { this.key = `${name}|${url}`; paintAvatar(this.av, 44, name, url); this.tag.textContent = name; }
        this.draw();
      }
      onAdd() { this.getPanes().overlayMouseTarget.append(this.el); }
      draw() {
        const pr = this.getProjection();
        if (!pr || !this.pos) return;
        const q = pr.fromLatLngToDivPixel(this.pos);
        this.el.style.left = `${q.x}px`;
        this.el.style.top = `${q.y}px`;
      }
      onRemove() { this.el.remove(); }
    };
    map = new google.maps.Map($("map"), { center: { lat: 23.7, lng: 121 }, zoom: 7, disableDefaultUI: true, zoomControl: true, gestureHandling: "greedy" });
    draw(true);
  };
  const s = document.createElement("script");
  s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(mapsKey)}&language=zh-TW&region=TW&loading=async&callback=daMapReady`;
  s.onerror = () => say("Google 地圖載入失敗。");
  document.head.append(s);
}
function center(fit) {
  const list = members.map((m) => posOf(m.uid)).filter(Boolean);
  if (map) {
    if (focus && posOf(focus)) { const f = posOf(focus); map.panTo({ lat: f.lat, lng: f.lng }); if (fit || map.getZoom() < 10) map.setZoom(16); }
    else if (fit && list.length) {
      const b = new google.maps.LatLngBounds();
      list.forEach((p) => b.extend({ lat: p.lat, lng: p.lng }));
      map.fitBounds(b, 60);
      if (list.length === 1) map.setZoom(16);
    }
    return;
  }
  // 免金鑰嵌入地圖：位置明顯改變才重新載入，避免閃爍
  const p = posOf(focus) || posOf(uid) || list[0];
  if (!p) return;
  if (!shown || meters(shown, p) > 30) {
    shown = p;
    $("embed").src = `https://maps.google.com/maps?q=${p.lat},${p.lng}&z=16&hl=zh-TW&output=embed`;
    $("embed").hidden = false;
  }
}
function draw(fit) {
  members.forEach(({ uid: id, name, photo: url }) => {
    const p = posOf(id);
    if (map && p) {
      if (!marks[id]) { marks[id] = new Pin(); marks[id].setMap(map); }
      marks[id].update(p, name, url, Date.now() - p.updatedAt > 300000);
    } else if (marks[id]) { marks[id].setMap(null); delete marks[id]; }
  });
  Object.keys(marks).forEach((id) => { if (!members.some((m) => m.uid === id)) { marks[id].setMap(null); delete marks[id]; } });
  $("people").innerHTML = members.map(({ uid: id, name }) => {
    const p = posOf(id);
    const info = !p ? (id === uid ? "尚未定位" : "未分享位置") : `${Date.now() - p.updatedAt > 300000 ? "最後位置 " : ""}${ago(p.updatedAt)}，誤差約 ${p.acc} 公尺`;
    return `<li><button type="button" class="go" data-id="${esc(id)}"${p ? "" : " disabled"}><b>${esc(name)}${id === uid ? "（你）" : ""}</b><small>${info}</small></button>${p ? `<a href="https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}" target="_blank" rel="noopener">Google 地圖</a>` : ""}</li>`;
  }).join("");
  $("people").querySelectorAll("li").forEach((li, i) => {
    const av = document.createElement("span");
    paintAvatar(av, 36, members[i].name, members[i].photo);
    av.style.marginRight = "10px";
    li.prepend(av);
  });
  if (members.some((m) => posOf(m.uid))) $("hint").hidden = true;
  center(fit);
}

/* ---------------- 左側欄（電腦版顯示）：展開所有應用程式，點擊即切換 ---------------- */
const root = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root).pathname === location.pathname).map(({ name, icon, url }) => {
  const href = new URL(url, root), here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(icon, root).href)}" alt="" width="28" height="28">${esc(name)}</a></li>`;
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
  const next = isOpen ? SECS[1 - i][0] : btn;
  setSection(next);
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
  $("state").innerHTML = `${esc(msg)}${action}`;
}

async function boot() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const [{ initializeApp }, Au, Fs] = await Promise.all(["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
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
    showState("家庭定位只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }
  myRef = F.doc(db, "families", fid, "locations", uid);
  photo = prof.photoURL || "";
  members = [{ uid, name: nick, photo }];
  $("state").hidden = true;
  $("board").hidden = false;
  loadMap();
  draw();
  unsubs.push(F.onSnapshot(F.query(F.collection(db, "users"), F.where("familyId", "==", fid)), (s) => {
    members = s.docs.map((d) => ({ uid: d.id, name: d.data().displayName || (d.data().email || "").split("@")[0] || "家人", photo: d.data().photoURL || "" }))
      .sort((a, b) => (b.uid === uid) - (a.uid === uid) || a.name.localeCompare(b.name, "zh-Hant"));
    draw(true);
  }, (e) => say(errText(e))));
  unsubs.push(F.onSnapshot(F.collection(db, "families", fid, "locations"), (s) => {
    const first = !Object.keys(locs).length;
    locs = Object.fromEntries(s.docs.map((d) => [d.id, d.data()]));
    draw(first);
  }, (e) => say(errText(e))));
  let was = false;
  try { was = localStorage.getItem(shareKey()) === "1"; } catch (e) { /* 無痕模式 */ }
  if (was) setShare(true);
  setInterval(() => { if (!document.hidden) { upload(); draw(); } }, 30000);
}

$("meBtn").addEventListener("click", () => { if (!myRef) return; focus = uid; shown = ""; startWatch(); draw(true); });
$("allBtn").addEventListener("click", () => { focus = ""; shown = ""; draw(true); });
$("shareSw").addEventListener("change", (e) => setShare(e.target.checked));
$("people").addEventListener("click", (e) => {
  const b = e.target.closest("[data-id]");
  if (b) { focus = b.dataset.id; shown = ""; draw(true); }
});
// iOS 會在背景暫停定位：離開時停止，回到前景重新開始
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { if (watchId !== null) { stopWatch(); document.body.dataset.resume = "1"; } }
  else if (document.body.dataset.resume) { delete document.body.dataset.resume; sent = null; startWatch(); }
});
window.addEventListener("pagehide", () => { stopWatch(); unsubs.forEach((u) => u()); });
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

boot().catch((err) => { console.error(err); showState("載入失敗，請檢查網路後重新開啟。"); });
