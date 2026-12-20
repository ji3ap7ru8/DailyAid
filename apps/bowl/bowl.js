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
// 頁面標題「換誰洗碗」已移到頂部列（components/header.js 的 headerBowlTitle）

function statLines(days) {
  const order = chores().map((m) => m.id);
  const t = tally(days, records, order);
  const line = (task, icon, label) => {
    const o = owed(t[task], order);
    if (o.state === "none") return `${icon} ${label}：尚無安排`;
    if (o.state === "even") return `${icon} ${label}平衡（各 ${o.each} 次）`;
    const counts = order.map((id) => `${byId(id).emoji} ${t[task][id]}`).join(" vs ");
    return `${icon} ${o.owers.map(who).join("、")} 欠 <span class="font-black text-orange-600">${o.diff} 次</span> ${label}（${counts}）`;
  };
  return `<div>${line("clear", ICON.clear, "收碗")}</div><div>${line("wash", ICON.wash, "洗碗")}</div>`;
}

let curAhead = WINDOW.ahead; // 目前畫面顯示到「今天 + N 天」
let statOpen = false; // 欠碗統計：預設收合，點標題列展開
let scrollLaterEnd = false;
let extraAhead = 0;          // 使用者按「新增一天」後要求的天數
const dayOffset = (s) => { const [y, m, d] = s.split("-").map(Number); const t = new Date(); return Math.round((new Date(y, m - 1, d) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); };

const avatarDot = (id, off, size = "w-14 h-14 text-3xl") => {
  const m = id && byId(id);
  if (off) return `<span class="${size} rounded-full flex items-center justify-center" style="background:${VACATION_COLOR}26;box-shadow:0 0 0 3px ${VACATION_COLOR}">🏖️</span>`;
  if (!m) return `<span class="${size} rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-700 text-slate-400 font-black">?</span>`;
  return `<span class="${size} rounded-full flex items-center justify-center bg-white dark:bg-slate-700" style="box-shadow:0 0 0 3px ${m.color}">${m.emoji}</span>`;
};

const SAVE_TXT = { idle: "", pending: "（待保存…）", saving: "（保存中…）", saved: "（已保存 ✓）", error: "（保存失敗，稍後自動重試）" };
function noticeHtml() {
  const base = "mx-1 mb-3 text-xs font-bold leading-relaxed rounded-xl px-3 py-2";
  if (!bowlApi.synced()) return `<p class="${base} bg-amber-100/80 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200"><i class="fa-solid fa-triangle-exclamation"></i> 尚未連上伺服器 Firebase：目前只暫存在此畫面，重新整理會清除。</p>`;
  return `<p class="${base} bg-white/60 dark:bg-slate-700/60 text-slate-600 dark:text-slate-300"><i class="fa-solid fa-cloud-arrow-up theme-text-primary"></i> 數據會 1.5 秒自動保存至伺服器。<span class="${saveState === "error" ? "text-red-600" : "theme-text-primary"}">${SAVE_TXT[saveState]}</span></p>`;
}

function renderMain() {
  const maxRec = Math.max(0, ...Object.keys(records).map(dayOffset));
  curAhead = Math.min(MAX_AHEAD, Math.max(WINDOW.ahead, extraAhead, maxRec));
  const days = daysGrid(new Date(), curAhead);
  const todayStr = days.find((d) => d.offset === 0).dateStr;
  const td = records[todayStr] || { clear: null, wash: null, off: false };
  const heroColor = td.off ? VACATION_COLOR : td.clear ? colorOf(td.clear) : "var(--primary-color)";
  const rec = (s) => records[s] || { clear: null, wash: null, off: false };
  // 日期標題：日期與星期各自不換行；窄螢幕（今日與未來 2 日一排三張）放不下時，標籤自動掉到下一行並靠左，不會把字擠成直排
  const dateHead = (dateStr, badge) => `<div class="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 mb-2"><span class="whitespace-nowrap text-sm font-black text-slate-800 dark:text-slate-100">${dateStr.slice(5)}<span class="ml-1 text-xs font-bold text-slate-500 dark:text-slate-400">週${weekday(dateStr)}</span></span>${badge}</div>`;
  const pill = (t, cls) => `<span class="whitespace-nowrap shrink-0 text-[0.65rem] font-black px-1.5 py-0.5 rounded-md ${cls}">${t}</span>`;

  // 歷史：唯讀
  const histCard = ({ dateStr }) => {
    const r = rec(dateStr);
    const line = (v, icon) => `<div class="flex items-center justify-center gap-1.5 py-1.5 text-sm font-black text-slate-700 dark:text-slate-200">${icon} ${r.off ? "🏖️ 休假" : v ? who(v) : `<span class="text-slate-400 font-bold">無紀錄</span>`}</div>`;
    return `<div class="snap-start shrink-0 w-[8.25rem] rounded-2xl p-2.5 bg-white/75 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700" style="${r.off ? `background-image:linear-gradient(${VACATION_COLOR}1f,${VACATION_COLOR}1f)` : r.clear ? `background-image:linear-gradient(${colorOf(r.clear)}14,${colorOf(r.clear)}14)` : ""}">
      ${dateHead(dateStr, pill("歷史", "bg-slate-200 dark:bg-slate-600 text-slate-600 dark:text-slate-200"))}${line(r.clear, ICON.clear)}${line(r.wash, ICON.wash)}</div>`;
  };

  // 今日與未來：可編輯
  const editCard = ({ dateStr, offset }, w = "") => {
    const r = rec(dateStr), today = offset === 0;
    const tint = r.off ? `${VACATION_COLOR}26` : r.clear ? `${colorOf(r.clear)}1a` : "";
    const badge = today ? pill("今日", "theme-bg-primary text-white") : pill("未來", "bg-emerald-500 text-white");
    const row = (task, icon, label) => `
      <div class="mb-2"><div class="text-xs font-black text-slate-500 dark:text-slate-400 mb-1">${icon} ${label}</div>
        <div class="flex flex-wrap gap-1">${chores().map((m) => {
          const on_ = r[task] === m.id;
          return `<button data-a="set" data-date="${dateStr}" data-task="${task}" data-id="${m.id}" ${r.off ? "disabled" : ""} aria-pressed="${on_}" aria-label="${label} ${esc(m.name)}"
            class="flex-1 min-w-[2.2rem] py-2 rounded-lg text-lg font-black shadow-sm transition active:scale-95 ${r.off ? "opacity-35 bg-slate-200 dark:bg-slate-700" : on_ ? "text-white" : "bg-white dark:bg-slate-700"}" style="${on_ ? `background:${m.color}` : ""}">${m.emoji}</button>`;
        }).join("")}</div></div>`;
    return `<div class="${w} rounded-2xl p-2.5 ${today ? "border-2 theme-border-primary" : "border-[1.5px] border-slate-200 dark:border-slate-700"} bg-white dark:bg-slate-800" style="${tint ? `background-image:linear-gradient(${tint},${tint})` : ""}">
      ${dateHead(dateStr, badge)}${row("clear", ICON.clear, "收碗")}${row("wash", ICON.wash, "洗碗")}
      <button data-a="vac" data-date="${dateStr}" class="w-full py-2 rounded-lg text-xs font-black ${r.off ? "text-white" : "border border-dashed border-slate-300 dark:border-slate-500 text-slate-600 dark:text-slate-300 bg-white/70 dark:bg-slate-700/60"}" style="${r.off ? `background:${VACATION_COLOR}` : ""}">${r.off ? "🏖️ 已休假" : "🏖️ 休假"}</button></div>`;
  };

  const hist = days.filter((d) => d.offset < 0);
  const near = days.filter((d) => d.offset >= 0 && d.offset <= 2);
  const later = days.filter((d) => d.offset >= 3);
  const arrow = (k, dir, ic) => `<button data-a="scroll" data-k="${k}" data-dir="${dir}" aria-label="${dir < 0 ? "往左" : "往右"}" class="w-7 h-7 rounded-full bg-white/80 dark:bg-slate-700 theme-text-primary text-xs shadow-sm active:scale-90"><i class="fa-solid ${ic}"></i></button>`;
  const section = (icon, title, hint, k) => `<div class="flex items-center justify-between mx-1 mt-5 mb-2"><h3 class="text-sm font-black text-slate-700 dark:text-slate-200"><i class="${icon} theme-text-primary"></i> ${title}</h3>${k ? `<span class="flex items-center gap-1.5"><span class="text-[0.7rem] font-bold text-slate-400 mr-1">${hint}</span>${arrow(k, -1, "fa-chevron-left")}${arrow(k, 1, "fa-chevron-right")}</span>` : `<span class="text-[0.7rem] font-bold text-slate-400">${hint}</span>`}</div>`;
  const canAdd = curAhead < MAX_AHEAD;

  return `<div class="pt-1"></div>
    ${noticeHtml()}
    <div class="rounded-3xl overflow-hidden bg-white/90 dark:bg-slate-800/90 soft-shadow-sm border border-white dark:border-slate-700">
      <div class="flex items-center justify-between px-4 py-2.5 text-white" style="background:linear-gradient(135deg,var(--primary-color),var(--primary-dark))">
        <span class="text-base font-black"><i class="fa-solid fa-thumbtack"></i> 今日執勤</span>
        <button type="button" data-a="send" class="ml-auto mr-2 text-xs font-black bg-white text-emerald-700 px-3 py-1 rounded-full active:scale-95"><i class="fa-solid fa-paper-plane"></i> 發送</button>
        <span class="text-xs font-black bg-white/25 px-2.5 py-1 rounded-full">${todayStr.slice(5)} 週${weekday(todayStr)}</span>
      </div>
      <div class="grid grid-cols-2 divide-x divide-slate-200 dark:divide-slate-700 px-2 py-4 text-center">
        ${[["clear", `${ICON.clear} 收碗`], ["wash", `${ICON.wash} 洗碗`]].map(([k, l]) => `<div class="flex flex-col items-center gap-2"><div class="text-xs font-black text-slate-500 dark:text-slate-400">${l}</div>${avatarDot(td[k], td.off)}<div class="text-lg font-black" style="color:${td.off ? VACATION_COLOR : td[k] ? colorOf(td[k]) : "#94a3b8"}">${td.off ? "休假" : td[k] && byId(td[k]) ? esc(byId(td[k]).name) : "尚未安排"}</div></div>`).join("")}
      </div>
      <div class="border-t border-dashed border-slate-300 dark:border-slate-600" style="background:color-mix(in srgb, var(--primary-light) 40%, transparent)">
        <button data-a="stat" aria-expanded="${statOpen}" class="w-full flex items-center justify-between px-4 py-2.5 text-sm font-black text-slate-600 dark:text-slate-300"><span><i class="fa-solid fa-scale-balanced theme-text-primary"></i> 欠碗統計</span><i data-stat-chev class="fa-solid fa-chevron-down text-xs text-slate-400" style="transition:transform .3s ease;transform:rotate(${statOpen ? 180 : 0}deg)"></i></button>
        <div data-stat-body style="display:grid;grid-template-rows:${statOpen ? "1fr" : "0fr"};opacity:${statOpen ? 1 : 0};transition:grid-template-rows .3s ease,opacity .3s ease">
          <div style="overflow:hidden;min-height:0"><div class="px-4 pb-3 text-sm font-bold text-slate-600 dark:text-slate-300 text-center space-y-1">
            ${statLines(days)}
            <div class="text-xs font-medium text-slate-400">統計範圍：近 ${days.length} 天（含今天與已排定的未來）</div>
          </div></div>
        </div>
      </div>
    </div>

    ${section("fa-solid fa-clock-rotate-left", `歷史 ${WINDOW.back} 日`, "左右滑動查看・不可修改", "hist")}
    <div class="flex gap-2.5 overflow-x-auto no-scrollbar pb-1 -mx-3.5 px-3.5 cursor-grab select-none" data-scroll="hist">${hist.map(histCard).join("")}</div>

    ${section("fa-solid fa-pen-to-square", "今日與未來 2 日", "可編輯")}
    <div class="grid grid-cols-3 gap-2.5">${near.map(editCard).join("")}</div>

    ${section("fa-solid fa-calendar-plus", "之後的日子", "左右滑動・可編輯・可新增", "later")}
    <div class="flex gap-2.5 overflow-x-auto no-scrollbar pb-1 -mx-3.5 px-3.5 cursor-grab" data-scroll="later">${later.map((d) => editCard(d, "shrink-0 w-[8.25rem]")).join("")}${canAdd ? `<button data-a="addday" class="shrink-0 w-[8.25rem] min-h-[8rem] rounded-2xl border-2 border-dashed theme-border-primary theme-text-primary bg-white/50 dark:bg-slate-800/50 flex flex-col items-center justify-center gap-1 font-black text-sm active:scale-95 transition"><i class="fa-solid fa-plus text-xl"></i>新增一天</button>` : ""}</div>

    <div class="flex gap-2.5 mt-6 pb-24">
      <button data-a="auto" class="flex-1 py-3.5 rounded-2xl theme-bg-primary text-white text-base font-black soft-shadow-sm active:scale-95 transition"><i class="fa-solid fa-bolt"></i> 自動排班</button>
      <button data-a="reset" class="flex-1 py-3.5 rounded-2xl bg-slate-300 dark:bg-slate-600 text-slate-800 dark:text-slate-100 text-base font-black active:scale-95 transition"><i class="fa-solid fa-rotate-left"></i> 重設未來</button>
    </div>`;
}

function render() {
  if (!root) return;
  const pos = {};
  root.querySelectorAll("[data-scroll]").forEach((el) => { pos[el.dataset.scroll] = el.scrollLeft; });
  root.querySelector("[data-view]").innerHTML = renderMain();
  root.querySelectorAll("[data-scroll]").forEach((el) => {
    const k = el.dataset.scroll;
    if (k === "hist" && pos.hist === undefined) el.scrollLeft = el.scrollWidth; // 歷史列第一次停在最近（昨天）
    else if (pos[k] !== undefined) el.scrollLeft = pos[k];
  });
  if (scrollLaterEnd) { const el = root.querySelector('[data-scroll="later"]'); if (el) el.scrollTo({ left: el.scrollWidth, behavior: "smooth" }); scrollLaterEnd = false; }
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
  if (a === "stat") { // 不重畫整頁，直接改樣式讓 CSS 動畫生效（展開 / 收合有滑動與淡入淡出）
    statOpen = !statOpen;
    t.setAttribute("aria-expanded", String(statOpen));
    const body = root.querySelector("[data-stat-body]"), chev = root.querySelector("[data-stat-chev]");
    if (body) { body.style.gridTemplateRows = statOpen ? "1fr" : "0fr"; body.style.opacity = statOpen ? "1" : "0"; }
    if (chev) chev.style.transform = `rotate(${statOpen ? 180 : 0}deg)`;
    return;
  }
  if (a === "addday") { scrollLaterEnd = true; edit(() => { extraAhead = Math.min(MAX_AHEAD, curAhead + 1); }); return; }
  if (a === "scroll") { const el = root.querySelector(`[data-scroll="${d.k}"]`); if (el) el.scrollBy({ left: Number(d.dir) * 270, behavior: "smooth" }); return; }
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
  root.className = "px-3.5 pb-6";
  root.innerHTML = `<div data-view></div>`;
  el.appendChild(root);
  root.addEventListener("click", onClick);
  // 電腦版：滑鼠按住拖曳也能左右捲動（手機用觸控原生捲動）
  let drag = null, moved = false;
  root.addEventListener("pointerdown", (e) => {
    const el = e.pointerType === "mouse" && e.button === 0 && e.target.closest("[data-scroll]");
    if (!el || e.target.closest("button")) return;
    drag = { el, x: e.clientX, left: el.scrollLeft }; moved = false;
  });
  root.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (Math.abs(dx) > 4) moved = true;
    if (moved) drag.el.scrollLeft = drag.left - dx;
  });
  const endDrag = () => { drag = null; };
  root.addEventListener("pointerup", endDrag); root.addEventListener("pointerleave", endDrag); root.addEventListener("pointercancel", endDrag);
  offData = onBowlChange(() => { if (alive) reload(); }); // 伺服器同步 / 其他家人修改時即時更新
  reload();
}

function unmount() {
  closeSendDialog();
  flush();
  alive = false; statOpen = false; saveState = "idle";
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
  <div id="bowlOptionsPage" class="translate-x-full absolute top-0 bottom-0 right-0 w-[91%] bg-[#fcfbf9] dark:bg-slate-900 rounded-l-[36px] z-50 flex flex-col soft-shadow-lg border-l border-slate-200/60 dark:border-slate-800 transition-transform duration-300 ease-out overflow-hidden" aria-hidden="true">
    <div class="pt-5 pb-3 px-5 border-b border-slate-200/60 dark:border-slate-800 flex items-center justify-between shrink-0 select-none">
      <div class="flex items-center gap-2">
        <i class="fa-solid fa-ellipsis-vertical text-base theme-text-primary"></i>
        <h1 class="text-base font-black text-slate-800 dark:text-slate-100 tracking-wider">換誰洗碗設定</h1>
      </div>
      <div class="flex items-center gap-2">
        <a href="../../#family" title="家庭設定" class="w-9 h-9 rounded-full bg-slate-200/60 dark:bg-slate-800 hover:bg-slate-300/70 theme-text-primary flex items-center justify-center transition-all active:scale-90">
          <i class="fa-solid fa-gear text-base"></i>
        </a>
        <button type="button" data-a="close-options" title="關閉設定" class="w-9 h-9 rounded-full bg-slate-200/60 dark:bg-slate-800 hover:bg-rose-100 hover:text-rose-600 text-slate-600 dark:text-slate-300 flex items-center justify-center transition-all active:scale-90">
          <i class="fa-solid fa-xmark text-lg"></i>
        </button>
      </div>
    </div>
    <div class="flex-1 overflow-y-auto px-4 py-4 space-y-4 no-scrollbar pb-12">
      <div class="setting-card bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 soft-shadow-sm overflow-hidden transition-all">
        <button type="button" id="bmTrigger" aria-expanded="false" aria-controls="contentBMembers" class="w-full p-4 flex items-center justify-between text-left hover:bg-slate-50/50 dark:hover:bg-slate-700/30 transition-colors">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl theme-bg-light theme-text-primary flex items-center justify-center text-base font-bold shrink-0"><i class="fa-solid fa-user-gear"></i></div>
            <div>
              <h3 class="text-xs font-bold text-slate-800 dark:text-slate-100">成員權限</h3>
              <p class="text-[10px] text-slate-400 dark:text-slate-400 mt-0.5">可進入的家庭成員（僅供查看）</p>
            </div>
          </div>
          <i class="fa-solid fa-chevron-down text-xs text-slate-400 acc-arrow"></i>
        </button>
        <div id="contentBMembers" class="acc-body">
          <div class="acc-inner">
            <div id="bowlMembersBody" class="px-4 pb-4 pt-3 border-t border-slate-100 dark:border-slate-700/60 space-y-3">
              <p class="text-[10px] text-slate-400 leading-relaxed text-center py-4">讀取中…</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`;

let famMembers = null, famMembersBusy = false;
function renderFamMembers() {
  const box = $("bowlMembersBody");
  if (!box) return;
  const intro = `<p class="text-[10px] text-slate-400 leading-relaxed">只有綁定這個家庭 ID 的帳號才能進入「換誰洗碗」。這裡只能查看，家人請到「家庭設定」加入或退出。</p>`;
  const note = (t) => `<p class="text-xs font-bold text-slate-500 text-center py-3 leading-relaxed">${t}</p>`;
  if (!famMembers) { box.innerHTML = intro + note(famMembersBusy ? "讀取中…" : "讀取失敗，請稍後再開啟。"); return; }
  if (!famMembers.length) { box.innerHTML = intro + note("找不到家庭成員。"); return; }
  box.innerHTML = intro + `<p class="text-[10px] font-bold text-slate-400">可進入的成員（${famMembers.length}）</p><div class="space-y-1.5">` + famMembers.map((m) => `
    <div class="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-700/40 px-2.5 py-2">
      <span class="w-8 h-8 rounded-lg theme-bg-light flex items-center justify-center shrink-0"><i class="fa-solid fa-user text-sm theme-text-primary"></i></span>
      <span class="flex-1 min-w-0 text-xs font-bold text-slate-700 dark:text-slate-200 truncate">${esc(m.name)}${m.me ? ' <span class="text-[10px] font-bold text-slate-400">（你）</span>' : ""}</span>
      ${m.owner ? '<span class="text-[10px] font-bold text-slate-400">建立者</span>' : ""}
    </div>`).join("") + "</div>";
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
  page.classList.toggle("translate-x-0", open);
  page.classList.toggle("translate-x-full", !open);
  page.setAttribute("aria-hidden", String(!open));
  bd.classList.toggle("pointer-events-none", !open);
  bd.classList.toggle("opacity-0", !open);
  bd.classList.toggle("opacity-100", open);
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
