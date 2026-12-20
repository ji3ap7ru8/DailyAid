// 換誰洗碗（由 OurHome 搬來）— 家庭限定成員服務。畫面、排班規則、自動保存、發送內容與 OurHome 相同，只換三件事：
//   1. 進入條件：改為「帳號已綁定家庭 ID」（OurHome 是電子郵件名單）；資料存在 families/{家庭ID} 底下，見 data.js。
//   2. 發送：沿用 DailyAid 的 LINE 發送流程（apps/linepush/send.js；設定來自 家庭設定 > LINE Notify）。
//   3. 沒有「你是哪一位」身分選擇：能進入的人都看得到排班，也都能調整排班。
import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand } from "../../assets/apps.js";
import { VACATION_COLOR, bowlApi, onBowlChange } from "./data.js";
import { sendLineMessages, openSendDialog, closeSendDialog, parseLineCfg } from "../linepush/send.js";
import { MAX_AHEAD, WINDOW, autoSchedule, clearFuture, daysGrid, isEmptyDay, owed, tally, toggleOff, toggleTask, ymd } from "./engine.js";
import { showNotice } from "./notice.js";

let members = [];
let records = {};
let root = null;
let alive = false;
let offData = null;


const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const byId = (id) => members.find((m) => m.id === id);
const chores = () => members.filter((m) => m.chore);
const colorOf = (id) => (byId(id) || {}).color || "#64748b";
const who = (id) => (id ? (byId(id) ? `${byId(id).emoji} ${esc(byId(id).name)}` : "（已移除）") : "---");
// 收碗 / 洗碗圖示（Font Awesome，顏色固定：橘＝收碗、藍＝洗碗，比表情符號好辨識）
const ICON = {
  clear: `<i class="fa-solid fa-bowl-food" style="color:#ea580c"></i>`,
  wash: `<i class="fa-solid fa-hands-bubbles" style="color:#0284c7"></i>`,
};
const WD = ["日", "一", "二", "三", "四", "五", "六"];
const weekday = (s) => { const [y, m, d] = s.split("-").map(Number); return WD[new Date(y, m - 1, d).getDay()]; };

const toast = (msg, ms = 2500) => showNotice({ msg, ms });

// ---------- 畫面 ----------
// 版面與公告欄相同：全寬、依螢幕寬度自動調整欄數（手機 1~2 欄、平板與電腦多欄），不再固定手機直向窄欄。

function statLines(days) {
  const order = chores().map((m) => m.id);
  const t = tally(days, records, order);
  const line = (task, icon, label) => {
    const o = owed(t[task], order);
    let txt;
    if (o.state === "none") txt = `${label}：尚無安排`;
    else if (o.state === "even") txt = `${label}平衡（各 ${o.each} 次）`;
    else {
      const counts = order.map((id) => `${byId(id).emoji} ${t[task][id]}`).join(" vs ");
      txt = `${o.owers.map(who).join("、")} 欠 <span class="owe">${o.diff} 次</span> ${label}（${counts}）`;
    }
    return `<div class="stat">${icon}<span>${txt}</span></div>`;
  };
  return line("clear", ICON.clear, "收碗") + line("wash", ICON.wash, "洗碗");
}

let curAhead = WINDOW.ahead; // 目前畫面顯示到「今天 + N 天」
let extraAhead = 0;          // 使用者按「新增一天」後要求的天數
const dayOffset = (s) => { const [y, m, d] = s.split("-").map(Number); const t = new Date(); return Math.round((new Date(y, m - 1, d) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); };
const md = (s) => s.slice(5).replace("-", "/");

const avatar = (id, off) => {
  const m = id && byId(id);
  if (off) return `<span class="av" style="--c:${VACATION_COLOR}">🏖️</span>`;
  if (!m) return `<span class="av none">?</span>`;
  return `<span class="av" style="--c:${m.color}">${m.emoji}</span>`;
};

const SAVE_TXT = { idle: "", pending: "（待保存…）", saving: "（保存中…）", saved: "（已保存 ✓）", error: "（保存失敗，稍後自動重試）" };
function syncHtml() {
  if (!bowlApi.synced()) return `<p class="sync warn"><i class="fa-solid fa-triangle-exclamation"></i><span>尚未連上伺服器 Firebase：目前只暫存在此畫面，重新整理會清除。</span></p>`;
  return `<p class="sync"><i class="fa-solid fa-cloud-arrow-up okc"></i><span>數據會 1.5 秒自動保存至伺服器。<span class="${saveState === "error" ? "err" : "okc"}">${SAVE_TXT[saveState]}</span></span></p>`;
}

function renderMain() {
  const maxRec = Math.max(0, ...Object.keys(records).map(dayOffset));
  curAhead = Math.min(MAX_AHEAD, Math.max(WINDOW.ahead, extraAhead, maxRec));
  const days = daysGrid(new Date(), curAhead);
  const todayStr = days.find((d) => d.offset === 0).dateStr;
  const td = records[todayStr] || { clear: null, wash: null, off: false };
  const rec = (s) => records[s] || { clear: null, wash: null, off: false };
  const dateHead = (dateStr, badge) => `<div class="dh"><b>${md(dateStr)}<small>週${weekday(dateStr)}</small></b>${badge}</div>`;

  // 歷史：唯讀
  const histCard = ({ dateStr }) => {
    const r = rec(dateStr);
    const tint = r.off ? `${VACATION_COLOR}1f` : r.clear ? `${colorOf(r.clear)}14` : "";
    const line = (v, icon) => `<div class="ln">${icon} ${r.off ? "🏖️ 休假" : v ? who(v) : `<span class="none">無紀錄</span>`}</div>`;
    return `<div class="hc" style="${tint ? `--t:${tint}` : ""}">${dateHead(dateStr, `<span class="pill old">歷史</span>`)}${line(r.clear, ICON.clear)}${line(r.wash, ICON.wash)}</div>`;
  };

  // 今日與未來：可編輯
  const editCard = ({ dateStr, offset }) => {
    const r = rec(dateStr), today = offset === 0;
    const tint = r.off ? `${VACATION_COLOR}26` : r.clear ? `${colorOf(r.clear)}1a` : "";
    const badge = today ? `<span class="pill now">今日</span>` : `<span class="pill fut">未來</span>`;
    const row = (task, icon, label) => `
      <div class="task"><span>${icon} ${label}</span>
        <div class="pick">${chores().map((m) => {
          const on_ = r[task] === m.id;
          return `<button type="button" class="mb${on_ ? " on" : ""}" data-a="set" data-date="${dateStr}" data-task="${task}" data-id="${m.id}" ${r.off ? "disabled" : ""} aria-pressed="${on_}" aria-label="${label} ${esc(m.name)}" style="--c:${m.color}"><span class="em">${m.emoji}</span><span class="nm">${esc(m.name)}</span></button>`;
        }).join("")}</div></div>`;
    return `<div class="dc${today ? " today" : ""}" style="${tint ? `--t:${tint}` : ""}">
      ${dateHead(dateStr, badge)}${row("clear", ICON.clear, "收碗")}${row("wash", ICON.wash, "洗碗")}
      <button type="button" data-a="vac" data-date="${dateStr}" class="vac${r.off ? " on" : ""}">${r.off ? "🏖️ 已休假" : "🏖️ 休假"}</button></div>`;
  };

  const hist = days.filter((d) => d.offset < 0).reverse(); // 最近的在前面
  const future = days.filter((d) => d.offset >= 0);
  const canAdd = curAhead < MAX_AHEAD;

  return `<div class="top">
      <div class="card">
        <div class="duty-hd">
          <b><i class="fa-solid fa-thumbtack"></i> 今日執勤</b>
          <span class="chip">${md(todayStr)} 週${weekday(todayStr)}</span>
          <button type="button" class="sendbtn" data-a="send"><i class="fa-solid fa-paper-plane"></i> 發送</button>
        </div>
        <div class="duty">
          ${[["clear", `${ICON.clear} 收碗`], ["wash", `${ICON.wash} 洗碗`]].map(([k, l]) => `<div><div class="lb">${l}</div>${avatar(td[k], td.off)}<div class="nm" style="color:${td.off ? VACATION_COLOR : td[k] && byId(td[k]) ? colorOf(td[k]) : "var(--sub)"}">${td.off ? "休假" : td[k] && byId(td[k]) ? esc(byId(td[k]).name) : "尚未安排"}</div></div>`).join("")}
        </div>
      </div>
      <div class="card info">
        <h3><i class="fa-solid fa-scale-balanced"></i> 欠碗統計</h3>
        ${statLines(days)}
        <div class="statnote">統計範圍：近 ${days.length} 天（含今天與已排定的未來）</div>
        ${syncHtml()}
      </div>
    </div>

    <div class="tools">
      <button type="button" class="pri" data-a="auto"><i class="fa-solid fa-bolt"></i> 自動排班</button>
      <button type="button" class="sec" data-a="reset"><i class="fa-solid fa-rotate-left"></i> 重設未來</button>
    </div>

    <div class="sh"><h2><i class="fa-solid fa-pen-to-square"></i>今日與未來</h2><span>點頭像指派・可編輯</span></div>
    <div class="days">${future.map(editCard).join("")}${canAdd ? `<button type="button" data-a="addday" class="addday"><i class="fa-solid fa-plus"></i>新增一天</button>` : ""}</div>

    <div class="sh"><h2><i class="fa-solid fa-clock-rotate-left"></i>歷史 ${WINDOW.back} 日</h2><span>不可修改</span></div>
    <div class="days hist">${hist.map(histCard).join("")}</div>`;
}

function render() {
  if (!root) return;
  root.innerHTML = renderMain();
}

// ---------- 資料與事件 ----------
let saveState = "idle"; // idle | pending | saving | saved | error
let dirty = false;      // 畫面上有還沒保存的修改
let saving = false;
let saveTimer = null;
const SAVE_DELAY = 1500;
const clone = (o) => JSON.parse(JSON.stringify(o));

async function reload() {
  if (dirty || saving) return; // 有還沒保存的修改時，不要用伺服器資料蓋掉
  try {
    const d = await bowlApi.load();
    members = d.members; records = d.records; extraAhead = d.ahead || 0;
  } catch (e) {
    members = []; records = {};
    if (alive) toast("讀取失敗：" + (e.message || e));
  }
  if (alive) render();
}

// 畫面上的修改：先改畫面（馬上看到），停手 1.5 秒後自動存進伺服器
function edit(fn) {
  fn();
  dirty = true; saveState = "pending";
  clearTimeout(saveTimer); saveTimer = setTimeout(flush, SAVE_DELAY);
  render();
}

async function flush() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!dirty || saving) return;
  saving = true; dirty = false; saveState = "saving"; if (alive) render();
  try {
    await bowlApi.saveAll({ records: clone(records), ahead: extraAhead });
    saveState = dirty ? "pending" : "saved";
  } catch (ex) {
    dirty = true; saveState = "error";
    if (alive) toast("保存失敗：" + (ex.message || ex));
    saveTimer = setTimeout(flush, 5000); // 5 秒後自動重試
  } finally {
    saving = false;
    if (alive) render();
  }
}

const orderIds = () => chores().map((m) => m.id);
const inWindow = (dateStr) => dayOffset(dateStr) >= -WINDOW.back;

// 覆蓋儲存：先刪掉伺服器上整份「換誰洗碗」資料，再存入目前畫面的資料（只留歷史 5 日之後的日子）
async function overwriteSave() {
  if (!alive) return;
  if (!bowlApi.synced()) { toast("尚未連上伺服器 Firebase，無法覆蓋儲存"); return; }
  clearTimeout(saveTimer); saveTimer = null;
  const keep = Object.fromEntries(Object.entries(records).filter(([d]) => inWindow(d)));
  saving = true; dirty = false; saveState = "saving"; render();
  try {
    await bowlApi.overwrite({ members: clone(members), records: keep, ahead: extraAhead });
    records = keep; saveState = "saved";
    toast("已覆蓋儲存");
  } catch (ex) {
    dirty = true; saveState = "error";
    toast("覆蓋儲存失敗：" + (ex.message || ex), 4000);
    saveTimer = setTimeout(flush, 5000);
  } finally {
    saving = false; render();
  }
}

function onClick(e) {
  const t = e.target.closest("[data-a]");
  if (!t || t.disabled) return;
  const a = t.dataset.a, d = t.dataset;
  if (a === "set") { if (d.date < ymd()) return; edit(() => { const r = toggleTask(records[d.date], d.task, d.id); if (isEmptyDay(r)) delete records[d.date]; else records[d.date] = r; }); return; }
  if (a === "vac") { if (d.date < ymd()) return; edit(() => { const r = toggleOff(records[d.date]); if (isEmptyDay(r)) delete records[d.date]; else records[d.date] = r; }); return; }
  if (a === "auto") { edit(() => { records = autoSchedule(daysGrid(new Date(), curAhead), clone(records), orderIds()); }); toast("已自動排班"); return; }
  if (a === "reset") { edit(() => { records = clearFuture(daysGrid(new Date(), curAhead), clone(records)); }); toast("已清空未來的安排"); return; }
  if (a === "send") { openSendModal(); return; }
  if (a === "addday") { edit(() => { extraAhead = Math.min(MAX_AHEAD, curAhead + 1); }); return; }
}

// ---------- 發送今日執勤到 LINE（經 Google Apps Script 中繼站）----------
// 設定（中繼站 URL、Bot Token、接收對象）來自 家庭設定 > LINE Notify（families/{家庭ID}/settings/lineNotify），與 LINE 推送、公告欄共用
let cfg = { relayUrl: "", botToken: "", targets: [] };
const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(String(c || "").trim()) ? String(c).trim() : d);

// 與畫面上「今日執勤」卡片相同的 LINE Flex Message（不含發送按鈕）
function buildDutyFlex() {
  const todayStr = ymd();
  const td = records[todayStr] || { clear: null, wash: null, off: false };
  const primary = hex(getComputedStyle(document.documentElement).getPropertyValue("--primary-color"), "#059669");
  const vac = hex(VACATION_COLOR, "#d97706");
  const col = (label, labelColor, id) => {
    const m = id && byId(id);
    const emoji = td.off ? "🏖️" : m ? m.emoji : "?";
    const color = td.off ? vac : m ? hex(m.color, "#64748b") : "#94a3b8";
    const name = td.off ? "休假" : m ? m.name : "尚未安排";
    return {
      type: "box", layout: "vertical", flex: 1, spacing: "md", alignItems: "center",
      contents: [
        { type: "text", text: label, size: "sm", weight: "bold", color: labelColor, align: "center" },
        { type: "box", layout: "vertical", width: "64px", height: "64px", cornerRadius: "32px", borderWidth: "3px", borderColor: color, backgroundColor: "#ffffff", justifyContent: "center", alignItems: "center",
          contents: [{ type: "text", text: emoji, size: "3xl", align: "center" }] },
        { type: "text", text: name, size: "lg", weight: "bold", color, align: "center", wrap: true },
      ],
    };
  };
  const dateTxt = `${todayStr.slice(5)} 週${weekday(todayStr)}`;
  const name = (id) => (td.off ? "休假" : id && byId(id) ? byId(id).name : "尚未安排");
  return {
    type: "flex",
    altText: `今日執勤 ${dateTxt}：收碗 ${name(td.clear)}、洗碗 ${name(td.wash)}`,
    contents: {
      type: "bubble", size: "kilo",
      header: { type: "box", layout: "horizontal", backgroundColor: primary, paddingAll: "12px", alignItems: "center",
        contents: [
          { type: "text", text: "📌 今日執勤", weight: "bold", size: "md", color: "#ffffff", flex: 1 },
          { type: "text", text: dateTxt, size: "xs", color: "#ffffff", align: "end" },
        ] },
      body: { type: "box", layout: "horizontal", paddingAll: "16px", spacing: "md",
        contents: [col("🍜 收碗", "#ea580c", td.clear), { type: "separator" }, col("🧼 洗碗", "#0284c7", td.wash)] },
    },
  };
}

function openSendModal() {
  if (!cfg.relayUrl || !cfg.botToken) return toast("還沒設定中繼站 URL 或 Bot Token（家庭設定 > LINE Notify）", 3600);
  openSendDialog({
    title: "今日執勤",
    subtitle: "把今天的收碗、洗碗發送到 LINE",
    targets: cfg.targets,
    buildMessages: () => [buildDutyFlex()], // 按下「確定發送」當下才組訊息，內容一定是最新的
    send: (ids, messages) => sendLineMessages(cfg, ids, messages),
    onDone: (n) => toast(`已發送給 ${n} 位`),
  });
}

function mount(el) {
  alive = true;
  root = document.createElement("div");
  el.appendChild(root);
  root.addEventListener("click", onClick);
  offData = onBowlChange(() => { if (alive) reload(); }); // 伺服器同步 / 其他家人修改時即時更新
  reload();
}

function unmount() {
  closeSendDialog();
  flush();
  alive = false; saveState = "idle";
  if (offData) { offData(); offData = null; }
  if (root) { root.remove(); root = null; }
  extraAhead = 0;
}

/* ---------------- 頁面外殼：頂部列、︙ 換誰洗碗設定、左側欄、啟動（DailyAid 的頁面架構） ---------------- */
const $ = (id) => document.getElementById(id);
let AU = null, F = null, db = null, auth = null, unsubCfg = null;
let famId = "", ready = false, cfgErrShown = false;

// 深色模式：跟著系統（OurHome 的 dark 樣式掛在最外層 #page）
const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const applyDark = () => { const on = !!(mq && mq.matches); $("page").classList.toggle("dark", on); $("layer").classList.toggle("dark", on); };
applyDark();
if (mq) { if (mq.addEventListener) mq.addEventListener("change", applyDark); else if (mq.addListener) mq.addListener(applyDark); }

const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已開放 families/{家庭ID} 底下的 bowl_members、bowl_days、bowl_settings。" : (e && e.message) || "操作失敗，請稍後再試");

function showState(msg, action) {
  $("board").hidden = true;
  $("headerBowlBtn").hidden = true;
  $("headerBowlSaveBtn").hidden = true;
  $("state").hidden = false;
  $("state").innerHTML = `<div class="state-msg">${esc(msg)}${action || ""}</div>`;
}

/* ---- ︙ 換誰洗碗設定（右側滑出；成員權限 = 綁定同一個家庭 ID 的家庭成員名單，只能查看） ---- */
const panelHtml = `
  <aside id="bowlOptionsPage" class="drawer" aria-hidden="true" aria-label="換誰洗碗設定">
    <div class="dr-hd">
      <h2><i class="fa-solid fa-ellipsis-vertical"></i>換誰洗碗設定</h2>
      <a class="rb" href="../../#family" title="家庭設定" aria-label="家庭設定"><i class="fa-solid fa-gear"></i></a>
      <button type="button" class="rb" data-a="close-options" title="關閉設定" aria-label="關閉設定"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="dr-bd">
      <div class="acc-card">
        <button type="button" id="bmTrigger" class="acc-trg" aria-expanded="false" aria-controls="contentBMembers">
          <span class="ico"><i class="fa-solid fa-user-gear"></i></span>
          <span class="tx"><h3>成員權限</h3><p>可進入的家庭成員（僅供查看）</p></span>
          <i class="fa-solid fa-chevron-down acc-arrow"></i>
        </button>
        <div id="contentBMembers" class="acc-body">
          <div class="acc-inner">
            <div id="bowlMembersBody" class="acc-in"><p class="center-note">讀取中…</p></div>
          </div>
        </div>
      </div>
    </div>
  </aside>`;

let famMembers = null, famMembersBusy = false;
function renderFamMembers() {
  const box = $("bowlMembersBody");
  if (!box) return;
  const intro = `<p class="hint">只有綁定這個家庭 ID 的帳號才能進入「換誰洗碗」。這裡只能查看，家人請到「家庭設定」加入或退出。</p>`;
  const note = (t) => `<p class="center-note">${t}</p>`;
  if (!famMembers) { box.innerHTML = intro + note(famMembersBusy ? "讀取中…" : "讀取失敗，請稍後再開啟。"); return; }
  if (!famMembers.length) { box.innerHTML = intro + note("找不到家庭成員。"); return; }
  box.innerHTML = intro + `<p class="hint">可進入的成員（${famMembers.length}）</p>` + famMembers.map((m) => `
    <div class="mem"><span class="ico"><i class="fa-solid fa-user"></i></span><span class="n">${esc(m.name)}${m.me ? " <small>（你）</small>" : ""}</span>${m.owner ? "<small>建立者</small>" : ""}</div>`).join("");
}
async function loadFamMembers() {
  if (!db || !famId || famMembersBusy) return;
  famMembersBusy = true;
  try {
    const snap = await F.getDocs(F.query(F.collection(db, "users"), F.where("familyId", "==", famId)));
    const me = auth.currentUser && auth.currentUser.uid;
    famMembers = snap.docs.map((d) => { const o = d.data(); return { uid: d.id, me: d.id === me, owner: o.familyRole === "owner", name: o.displayName || (o.email || "").split("@")[0] || "家人" }; })
      .sort((x, y) => (y.me - x.me) || (y.owner - x.owner) || x.name.localeCompare(y.name, "zh-Hant"));
  } catch (e) { famMembers = null; }
  famMembersBusy = false;
  renderFamMembers();
}
let optionsOpen = false;
function setOptions(open) {
  optionsOpen = open;
  const page = $("bowlOptionsPage"), bd = $("backdrop");
  page.classList.toggle("open", open);
  page.setAttribute("aria-hidden", String(!open));
  bd.classList.toggle("show", open);
  if (open) {
    $("bmTrigger").setAttribute("aria-expanded", "true"); // 打開時先展開「成員權限」
    $("contentBMembers").classList.add("is-open");
    renderFamMembers();
    loadFamMembers();
  }
}
$("optionsMount").innerHTML = panelHtml;
$("bmTrigger").addEventListener("click", () => {
  const on = $("bmTrigger").getAttribute("aria-expanded") !== "true";
  $("bmTrigger").setAttribute("aria-expanded", String(on));
  $("contentBMembers").classList.toggle("is-open", on);
});
$("optionsMount").addEventListener("click", (e) => { if (e.target.closest('[data-a="close-options"]')) setOptions(false); });
$("backdrop").addEventListener("click", () => setOptions(false));
$("headerBowlBtn").addEventListener("click", () => setOptions(true));
$("headerBowlSaveBtn").addEventListener("click", () => overwriteSave());
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && optionsOpen) setOptions(false); });

/* ---- 離開頁面前先把還沒保存的修改存完（OurHome 是單頁切換時 unmount 會保存；這裡是換頁，所以多等一下） ---- */
const hasPending = () => dirty || saving;
document.addEventListener("click", async (e) => {
  const a = e.target.closest("a[href]");
  if (!a || a.target === "_blank" || !hasPending() || !alive) return;
  e.preventDefault();
  const href = a.href;
  toast("正在保存…", 1500);
  try { await Promise.race([flush(), new Promise((r) => setTimeout(r, 6000))]); } catch (err) { /* 保存失敗就照常離開 */ }
  location.href = href;
}, true);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && alive) flush(); });

/* ---- 左側欄（電腦版顯示）：展開所有應用程式，點擊即切換 ---- */
const root_ = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root_).pathname === location.pathname).map(({ name, icon, url }) => {
  const href = new URL(url, root_), here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(icon, root_).href)}" alt="" width="28" height="28">${esc(name)}</a></li>`;
}).join("");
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
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { if (hasPending()) await flush(); await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err), 3600); }
});

/* ---------------- 啟動 ---------------- */
async function boot() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const [{ initializeApp }, A, Fs] = await Promise.all(["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
  F = Fs; AU = A;
  const app = initializeApp(firebaseConfig);
  auth = A.getAuth(app); db = F.getFirestore(app);

  const user = await new Promise((res) => { const off = A.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { location.replace("../../"); return; } // 回主頁登入

  const snap = await F.getDoc(F.doc(db, "users", user.uid));
  const prof = snap.data() || {};
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  const fid = famId = prof.familyId || "";
  if (!fid) { // 只有綁定家庭 ID 才能使用
    showState("換誰洗碗只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }

  // 家庭設定 > LINE Notify 的資料（發送用）：即時同步
  unsubCfg = F.onSnapshot(F.doc(db, "families", fid, "settings", "lineNotify"), (s) => { cfg = parseLineCfg(s.data()); },
    (err) => { if (!cfgErrShown) { cfgErrShown = true; toast(errText(err), 4500); } });

  // 換誰洗碗資料：families/{家庭ID}/bowl_*，即時同步
  await bowlApi.bind(F, db, fid);
  $("state").hidden = true; $("board").hidden = false;
  $("headerBowlBtn").hidden = false; $("headerBowlSaveBtn").hidden = false;
  ready = true;
  mount($("board"));
}

window.addEventListener("pagehide", () => { if (alive) flush(); if (unsubCfg) unsubCfg(); closeSendDialog(); bowlApi.unbind(); });
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache），即時監聽已在 pagehide 中斷：還原時重新載入才會繼續同步
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

Promise.race([boot(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10000))])
  .catch((err) => {
    console.error(err);
    if (!ready) showState(err && err.code === "permission-denied" ? errText(err) : "無法連線，請檢查網路後重新整理。", '<br><a href="../../">回到首頁</a>');
  });
