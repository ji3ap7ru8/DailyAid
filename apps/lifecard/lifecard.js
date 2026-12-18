import { firebaseConfig } from "../../assets/firebase-config.js";
import { APPS } from "../../assets/apps.js";
import { $, esc, ic, toast, modal, fixImgs } from "./util.js";
import cards from "./cards.js";
import menus from "./menus.js";

// 生活卡（圖卡＋菜單）：資料存在 families/{家庭ID}/cards、families/{家庭ID}/menus，
// 只有已加入該家庭的成員能讀寫；未綁定家庭 ID 不能使用。
const SECTIONS = { cards, menus };
const VIEW_OK = { mode: ["card", "list"], size: ["l", "m", "s"], cols: [2, 3] };
const DEF = { mode: "card", size: "m", cols: 2, sort: "default" };
const SORTS = [["default", "預設"], ["name", "名稱"], ["custom", "自訂"]];
const PKEY = "lifecard.prefs";

let F = null, AU = null, db = null, auth = null;
let famId = "", uid = "", nick = "";
let tab = "cards";
const data = { cards: [], menus: [] };
const loaded = { cards: false, menus: false };
const unsubs = [];
let local = { cards: {}, menus: {} };                          // 這台裝置上使用者自己選的瀏覽方式 / 排序
const server = { cards: { order: [] }, menus: { order: [] } }; // 伺服器 default/default 的預設值（有就套用）

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const colOf = (t) => F.collection(db, "families", famId, t);
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已加入生活卡（cards／menus）。" : (e && e.message) || "儲存失敗，請稍後再試");

/* ---------------- 偏好（瀏覽方式 / 排序） ---------------- */
try { const raw = JSON.parse(localStorage.getItem(PKEY) || "{}"); if (isObj(raw)) local = { cards: isObj(raw.cards) ? raw.cards : {}, menus: isObj(raw.menus) ? raw.menus : {} }; } catch (e) { /* 無痕模式讀不到就用預設 */ }
const savePrefs = () => { try { localStorage.setItem(PKEY, JSON.stringify(local)); } catch (e) { /* ignore */ } };
function pref(t) {
  const p = Object.assign({}, DEF, server[t].view || {}, local[t] || {});
  Object.keys(VIEW_OK).forEach((k) => { if (VIEW_OK[k].indexOf(p[k]) < 0) p[k] = DEF[k]; });
  if (!SORTS.some((s) => s[0] === p.sort) || (p.sort === "custom" && !server[t].order.length)) p.sort = "default";
  return p;
}
function applyServer(t, s) {
  if (!isObj(s)) return;
  const v = {};
  if (isObj(s.view)) Object.keys(VIEW_OK).forEach((k) => { const x = k === "cols" ? Number(s.view[k]) : s.view[k]; if (VIEW_OK[k].indexOf(x) >= 0) v[k] = x; });
  server[t].view = v;
  if (SORTS.some((x) => x[0] === s.sort)) server[t].view.sort = s.sort;
  server[t].order = (Array.isArray(s.order) ? s.order : []).filter((id, i, a) => typeof id === "string" && id && a.indexOf(id) === i);
}

let collator = null;
const byName = (a, b) => {
  if (!collator) { try { collator = new Intl.Collator("zh-Hant-TW-u-co-stroke"); } catch (e) { collator = new Intl.Collator("zh-Hant"); } }
  return collator.compare(a.name || "", b.name || "");
};
function sorted(t) {
  const sec = SECTIONS[t];
  const base = data[t].map((x, i) => ({ x, i }));
  const sort = pref(t).sort;
  if (sort === "name") base.sort((a, b) => byName(a.x, b.x) || a.i - b.i);
  else if (sort === "custom") {
    const rank = {}; server[t].order.forEach((id, i) => { rank[id] = i; });
    const r = (o) => (rank[o.x.id] === undefined ? 1e9 : rank[o.x.id]);
    base.sort((a, b) => r(a) - r(b) || a.i - b.i);
  }
  return base.map((o) => sec.norm(o.x));
}

/* ---------------- 主畫面 ---------------- */
function render() {
  const sec = SECTIONS[tab], p = pref(tab), list = sorted(tab);
  document.body.setAttribute("data-tab", tab);
  $("menuHead").hidden = tab !== "menus";
  Object.keys(SECTIONS).forEach((t) => {
    const b = document.querySelector(`#tabs [data-tab="${t}"]`);
    b.setAttribute("aria-selected", t === tab ? "true" : "false");
    b.textContent = `${SECTIONS[t].label} ${data[t].length}`;
  });
  $("count").textContent = `${list.length} ${sec.unit}`;
  $("sorts").innerHTML = SORTS.filter((s) => s[0] !== "custom" || server[tab].order.length)
    .map((s) => `<button type="button" data-sort="${s[0]}" aria-pressed="${p.sort === s[0]}">${s[1]}</button>`).join("");
  document.querySelectorAll("#vtog [data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-mode") === p.mode)));
  const box = $("items");
  box.className = `${p.mode === "list" ? "list" : "c" + p.cols} sz-${p.size}`;
  box.innerHTML = list.length
    ? list.map((x) => sec.tile(x, p)).join("")
    : `<div class="empty">${loaded[tab] ? esc(sec.empty) : "載入中…"}</div>`;
  fixImgs(box);
}
function refreshViews() {
  render();
  if ($("layer").querySelector("[data-manage]")) openManage();
}
function setTab(t) {
  if (!SECTIONS[t] || t === tab) return;
  tab = t;
  try { history.replaceState(null, "", "#" + t); } catch (e) { /* ignore */ }
  render();
  if ($("layer").querySelector("[data-manage]")) openManage();
  $("main").scrollTop = 0;
}

const api = {
  errText,
  save: async (rec) => {
    const col = colOf(tab);
    const r = Object.assign({}, rec);
    if (!r.id) r.id = F.doc(col).id;
    if (!r.createdAt) r.createdAt = Date.now();
    await F.setDoc(F.doc(col, r.id), r);
  },
};

/* ---------------- 管理：新增 / 編輯 / 刪除 / 匯入舊資料 ---------------- */
function openManage() {
  $("layer").querySelectorAll("[data-manage]").forEach((x) => x.remove());
  const sec = SECTIONS[tab], list = sorted(tab);
  const m = modal(`
    <div class="mgr">
      <div class="head">
        <h3>${esc(sec.label)}管理 <b>${list.length} ${sec.unit}</b></h3>
        <button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button>
      </div>
      <button type="button" data-new class="newbtn">${ic("plus")} 新增${esc(sec.label)}</button>
      ${list.length ? list.map((n) => `
        <div class="mrow">
          <div class="tx"><div class="tt">${esc(n.name || "（未命名）")}</div><div class="by">${esc(sec.sub(n))}</div></div>
          <button type="button" class="ib ed" data-edit="${esc(n.id)}" aria-label="編輯">${ic("pen")}</button>
          <button type="button" class="ib del" data-del="${esc(n.id)}" aria-label="刪除">${ic("trash")}</button>
        </div>`).join("") : `<p class="none">還沒有${esc(sec.label)}</p>`}
      <button type="button" data-import class="impbtn">${ic("down")} 從舊版 OurHome 匯入圖卡與菜單</button>
    </div>`);
  m.setAttribute("data-manage", "");
  m.querySelector("[data-new]").addEventListener("click", () => { m.remove(); sec.form(null, api); });
  m.querySelector("[data-import]").addEventListener("click", (e) => importLegacy(e.currentTarget));
  m.addEventListener("click", async (e) => {
    const ed = e.target.closest("[data-edit]");
    if (ed) {
      const n = sorted(tab).filter((x) => x.id === ed.getAttribute("data-edit"))[0];
      if (n) { m.remove(); sec.form(n, api); }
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
    try { await F.deleteDoc(F.doc(colOf(tab), del.getAttribute("data-del"))); }
    catch (err) { del.disabled = false; toast(errText(err)); }
  });
}

// 把舊版 OurHome 伺服器上的 cards / menus 集合（根目錄）複製到目前家庭底下；同 ID 會覆蓋，不會刪除舊資料
async function importLegacy(btn) {
  if (!confirm("要把舊版 OurHome 的圖卡與菜單匯入目前的家庭嗎？\n（相同 ID 的項目會被覆蓋，舊資料不會被刪除）")) return;
  btn.disabled = true;
  let total = 0;
  try {
    for (const name of ["cards", "menus"]) {
      const snap = await F.getDocs(F.collection(db, name));
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = F.writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => {
          const v = Object.assign({}, d.data(), { id: d.id });
          if (!v.createdAt) v.createdAt = Date.now();
          batch.set(F.doc(db, "families", famId, name, d.id), v);
        });
        await batch.commit();
      }
      total += docs.length;
    }
    toast(total ? `已匯入 ${total} 筆` : "舊資料庫裡沒有可匯入的資料", 3500);
  } catch (err) {
    toast(err && err.code === "permission-denied" ? "沒有權限讀取舊資料，請確認 Firestore 規則。" : errText(err), 4500);
  }
  btn.disabled = false;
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
$("sideList").innerHTML = APPS.map((a) => {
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
$("tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.getAttribute("data-tab")); });
$("main").addEventListener("click", (e) => {
  const s = e.target.closest("[data-sort]");
  if (s) { local[tab] = Object.assign({}, local[tab], { sort: s.getAttribute("data-sort") }); savePrefs(); render(); return; }
  const v = e.target.closest("[data-mode]");
  if (v) { local[tab] = Object.assign({}, local[tab], { mode: v.getAttribute("data-mode") }); savePrefs(); render(); return; }
  const o = e.target.closest("[data-open]");
  if (o) {
    const item = sorted(tab).filter((x) => x.id === o.getAttribute("data-open"))[0];
    if (item) SECTIONS[tab].open(item, api);
  }
});

/* ---------------- 啟動 ---------------- */
function showState(msg, action) {
  $("board").hidden = true; $("manageBtn").hidden = true; $("tabs").hidden = true;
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

  const h = location.hash.replace("#", "");
  if (SECTIONS[h]) tab = h;
  $("state").hidden = true; $("board").hidden = false; $("manageBtn").hidden = false; $("tabs").hidden = false;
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
boot().catch((err) => { console.error(err); showState("無法連線，請檢查網路後重新整理。"); });
