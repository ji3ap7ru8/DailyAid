import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps } from "../../assets/apps.js";
import { $, esc, ic, toast, modal, fixImgs } from "./util.js";
import cards from "./cards.js";
import menus from "./menus.js";
const LOADING = '<div class="hud-load in"><span class="ios-spin" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span class="hud-txt">載入中…</span></div>'; // 載入中：iOS 風格轉圈圈＋文字

// 生活卡（圖卡＋菜單合併顯示）：資料存在 families/{家庭ID}/cards、families/{家庭ID}/menus，
// 只有已加入該家庭的成員能讀寫；未綁定家庭 ID 不能使用。
const SECTIONS = { cards, menus };
const VIEW_OK = { size: ["l", "m", "s"], cols: [2, 3] };
const DEF = { size: "m", cols: 2, sort: "default" };
const SORTS = [["cards", "圖卡"], ["menus", "菜單"], ["custom", "自訂"]]; // 圖卡／菜單：只顯示該類（再按一次回到全部）；自訂：全部依自訂順序
const sortOk = (v) => v === "default" || SORTS.some((s) => s[0] === v);
const PKEY = "lifecard.prefs";

let F = null, AU = null, db = null, auth = null;
let famId = "", uid = "", nick = "";
const data = { cards: [], menus: [] };
const loaded = { cards: false, menus: false };
const T = Object.keys(SECTIONS);
const allLoaded = () => T.every((t) => loaded[t]);
const unsubs = [];
let local = { cards: {}, menus: {} };                          // 這台裝置上使用者自己選的瀏覽方式 / 排序
const server = { cards: { order: [] }, menus: { order: [] } }; // 伺服器 default/default 的預設值（有就套用）

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const colOf = (t) => F.collection(db, "families", famId, t);
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已加入生活卡（cards／menus）。" : (e && e.message) || "儲存失敗，請稍後再試");

/* ---------------- 偏好（瀏覽方式 / 排序） ---------------- */
try { const raw = JSON.parse(localStorage.getItem(PKEY) || "{}"); if (isObj(raw)) local = { cards: isObj(raw.cards) ? raw.cards : {}, menus: isObj(raw.menus) ? raw.menus : {} }; } catch (e) { /* 無痕模式讀不到就用預設 */ }
const savePrefs = () => { try { localStorage.setItem(PKEY, JSON.stringify(local)); } catch (e) { /* ignore */ } };
function pref() {
  const t = "cards";
  const p = Object.assign({}, DEF, server[t].view || {}, local[t] || {});
  Object.keys(VIEW_OK).forEach((k) => { if (VIEW_OK[k].indexOf(p[k]) < 0) p[k] = DEF[k]; });
  if (!sortOk(p.sort) || (p.sort === "custom" && !customOrder().length)) p.sort = "default";
  return p;
}
function applyServer(t, s) {
  if (!isObj(s)) return;
  const v = {};
  if (isObj(s.view)) Object.keys(VIEW_OK).forEach((k) => { const x = k === "cols" ? Number(s.view[k]) : s.view[k]; if (VIEW_OK[k].indexOf(x) >= 0) v[k] = x; });
  server[t].view = v;
  if (sortOk(s.sort)) server[t].view.sort = s.sort;
  server[t].order = (Array.isArray(s.order) ? s.order : []).filter((id, i, a) => typeof id === "string" && id && a.indexOf(id) === i);
}

const customOrder = () => server.cards.order.concat(server.menus.order);

function sorted() {
  const base = [];
  T.forEach((t) => data[t].forEach((x) => base.push({ x: Object.assign({}, SECTIONS[t].norm(x), { _t: t }) })));
  base.sort((a, b) => (a.x.createdAt || 0) - (b.x.createdAt || 0));
  base.forEach((o, i) => { o.i = i; });
  const sort = pref().sort;
  if (sort === "custom") {
    const rank = {}; customOrder().forEach((id, i) => { if (rank[id] === undefined) rank[id] = i; });
    const r = (o) => (rank[o.x.id] === undefined ? 1e9 : rank[o.x.id]);
    base.sort((a, b) => r(a) - r(b) || a.i - b.i);
  }
  return base.map((o) => o.x);
}
const keyOf = (x) => `${x._t}:${x.id}`;
const visible = () => { const s = pref().sort; return sorted().filter((x) => s !== "cards" && s !== "menus" ? true : x._t === s); };

/* ---------------- 主畫面 ---------------- */
function render() {
  const p = pref(), list = visible();
  $("count").textContent = `${list.length} 張`;
  $("sorts").innerHTML = SORTS.filter((s) => s[0] !== "custom" || customOrder().length)
    .map((s) => `<button type="button" data-sort="${s[0]}" aria-pressed="${p.sort === s[0]}">${s[1]}</button>`).join("");
  const box = $("items");
  box.className = `c${p.cols} sz-${p.size}`;
  box.innerHTML = list.length
    ? list.map((x) => SECTIONS[x._t].tile(x, p, keyOf(x))).join("")
    : `<div class="empty">${allLoaded() ? (p.sort === "cards" ? "還沒有圖卡" : p.sort === "menus" ? "還沒有菜單" : "還沒有生活卡") + '<br><button type="button" class="emptybtn" data-act="manage">立即新增</button>' : LOADING}</div>`;
  fixImgs(box);
}
function refreshViews() {
  render();
  if ($("layer").querySelector("[data-manage]")) openManage();
}

const mkApi = (t) => ({
  errText,
  save: async (rec) => {
    const col = colOf(t);
    const r = Object.assign({}, rec);
    if (!r.id) r.id = F.doc(col).id;
    if (!r.createdAt) r.createdAt = Date.now();
    await F.setDoc(F.doc(col, r.id), r);
  },
});
const splitKey = (k) => { const i = k.indexOf(":"); return [k.slice(0, i), k.slice(i + 1)]; };

/* ---------------- 管理：新增 / 編輯 / 刪除 ---------------- */
function openManage() {
  $("layer").querySelectorAll("[data-manage]").forEach((x) => x.remove());
  const list = sorted();
  const m = modal(`
    <div class="mgr">
      <div class="head">
        <h3>生活卡管理 <b>${list.length} 張</b></h3>
        <button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button>
      </div>
      <div class="newrow">
        <button type="button" data-new="cards" class="newbtn">${ic("plus")} 新增圖卡</button>
        <button type="button" data-new="menus" class="newbtn">${ic("plus")} 新增菜單</button>
      </div>
      ${list.length ? list.map((n) => `
        <div class="mrow">
          <div class="tx"><div class="tt">${esc(n.name || "（未命名）")}</div><div class="by">${esc(SECTIONS[n._t].label)}・${esc(SECTIONS[n._t].sub(n))}</div></div>
          <button type="button" class="ib ed" data-edit="${esc(keyOf(n))}" aria-label="編輯">${ic("pen")}</button>
          <button type="button" class="ib del" data-del="${esc(keyOf(n))}" aria-label="刪除">${ic("trash")}</button>
        </div>`).join("") : `<p class="none">還沒有生活卡</p>`}
    </div>`);
  m.setAttribute("data-manage", "");
  m.addEventListener("click", async (e) => {
    const nw = e.target.closest("[data-new]");
    if (nw) { const t = nw.getAttribute("data-new"); m.remove(); SECTIONS[t].form(null, mkApi(t)); return; }
    const ed = e.target.closest("[data-edit]");
    if (ed) {
      const k = ed.getAttribute("data-edit");
      const n = sorted().filter((x) => keyOf(x) === k)[0];
      if (n) { m.remove(); SECTIONS[n._t].form(n, mkApi(n._t)); }
      return;
    }
    const del = e.target.closest("[data-del]");
    if (!del) return;
    if (!del.getAttribute("data-sure")) { // 3 秒內再按一次才刪除
      del.setAttribute("data-sure", "1"); del.classList.add("sure");
      setTimeout(() => { del.removeAttribute("data-sure"); del.classList.remove("sure"); }, 3000);
      return;
    }
    del.disabled = true;
    const [t, id] = splitKey(del.getAttribute("data-del"));
    try { await F.deleteDoc(F.doc(colOf(t), id)); }
    catch (err) { del.disabled = false; toast(errText(err)); }
  });
}

/* ---------------- 家庭成員（左側「帳號」底下） ---------------- */
async function loadMembers() {
  if (!famId || !F) return;
  const box = $("members"), list = $("memList");
  box.hidden = false;
  try {
    const snap = await F.getDocs(F.query(F.collection(db, "users"), F.where("familyId", "==", famId)));
    const rows = snap.docs.map((d) => Object.assign({ uid: d.id }, d.data()))
      .map((u) => ({ uid: u.uid, owner: u.familyRole === "owner", name: u.displayName || (u.email || "").split("@")[0] || "家人" }))
      .sort((a, b) => (b.uid === uid) - (a.uid === uid) || b.owner - a.owner || a.name.localeCompare(b.name, "zh-Hant"));
    $("memCount").textContent = `${rows.length} 人`;
    list.innerHTML = rows.map((r) => `<li><span class="mn">${esc(r.name)}${r.uid === uid ? "<em>你</em>" : ""}</span>${r.owner ? '<span class="role">建立者</span>' : ""}</li>`).join("");
  } catch (err) {
    $("memCount").textContent = "";
    list.innerHTML = `<li class="memerr">${err && err.code === "permission-denied" ? "無法讀取成員（請先更新 Firestore 規則）" : "成員讀取失敗"}</li>`;
  }
}

/* ---------------- 左側欄（電腦版顯示） ---------------- */
const root = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root).pathname === location.pathname).map((a) => {
  const href = new URL(a.url, root), here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(a.icon, root).href)}" alt="" width="28" height="28">${esc(a.name)}</a></li>`;
}).join("");
const SECS = [["secApps", "sideList"], ["secAcct", "sideAcct"]];
const setSection = (openId) => SECS.forEach((s) => {
  const on = s[0] === openId;
  $(s[0]).setAttribute("aria-expanded", String(on));
  $(s[0]).classList.toggle("on", on);
  $(s[1]).hidden = !on;
});
SECS.forEach((s, i) => $(s[0]).addEventListener("click", () => {
  const isOpen = $(s[0]).getAttribute("aria-expanded") === "true";
  const next = isOpen ? SECS[1 - i][0] : s[0];
  setSection(next);
  if (next === "secAcct") loadMembers();
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err)); }
});

/* ---------------- 事件 ---------------- */
$("manageBtn").addEventListener("click", () => openManage());
$("main").addEventListener("click", (e) => {
  if (e.target.closest("[data-act=\"manage\"]")) { openManage(); return; }
  const s = e.target.closest("[data-sort]");
  if (s) { const v = s.getAttribute("data-sort"); local.cards = Object.assign({}, local.cards, { sort: pref().sort === v ? "default" : v }); savePrefs(); render(); return; }
  const o = e.target.closest("[data-open]");
  if (o) {
    const k = o.getAttribute("data-open");
    const item = sorted().filter((x) => keyOf(x) === k)[0];
    if (item) SECTIONS[item._t].open(item, mkApi(item._t));
  }
});

/* ---------------- 啟動 ---------------- */
function showState(msg, action) {
  $("board").hidden = true; $("manageBtn").hidden = true;
  $("state").hidden = false;
  $("state").innerHTML = `${esc(msg)}${action || ""}`;
}

async function boot() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const mods = await Promise.all(["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
  const initializeApp = mods[0].initializeApp;
  AU = mods[1]; F = mods[2];
  const app = initializeApp(firebaseConfig);
  auth = AU.getAuth(app); db = F.getFirestore(app);

  const user = await new Promise((res) => { const off = AU.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { location.replace("../../"); return; } // 回主頁登入
  uid = user.uid;

  const snap = await F.getDoc(F.doc(db, "users", uid));
  const prof = snap.data() || {};
  nick = user.displayName || prof.displayName || (user.email || "").split("@")[0] || "家人";
  $("acctWho").innerHTML = `<b>${esc(nick)}</b>${esc(user.email || "")}`;
  $("logoutBtn").disabled = false;
  famId = prof.familyId || "";
  loadMembers();
  if (!famId) { // 必須綁定家庭 ID 才能使用
    showState("生活卡只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../#account">前往綁定家庭 ID</a>');
    return;
  }

  $("state").hidden = true; $("board").hidden = false; $("manageBtn").hidden = false;
  render();

  // 伺服器預設值（default/default：cards / menu 的格式、排序、自訂順序）；讀不到就用內建預設
  try {
    const d = await F.getDoc(F.doc(db, "default", "default"));
    const v = d.exists() ? d.data() : null;
    if (isObj(v)) { applyServer("cards", v.cards); applyServer("menus", v.menu); render(); }
  } catch (e) { /* 沒有權限或不存在：略過 */ }

  Object.keys(SECTIONS).forEach((t) => {
    unsubs.push(F.onSnapshot(colOf(t), (s) => {
      data[t] = s.docs.map((x) => Object.assign({}, x.data(), { id: x.id }))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      loaded[t] = true; refreshViews();
    }, (err) => { loaded[t] = true; render(); toast(errText(err), 4000); }));
  });
}

window.addEventListener("pagehide", () => unsubs.forEach((u) => u()));
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache），即時監聽已在 pagehide 中斷：還原時重新載入才會繼續同步
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
boot().catch((err) => { console.error(err); showState("無法連線，請檢查網路後重新整理。"); });
