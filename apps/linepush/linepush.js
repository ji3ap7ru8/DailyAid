import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand } from "../../assets/apps.js";
import { categories, templates, DEFAULT_IMG } from "./templates.js";
import { renderTemplateHTML } from "./render.js";
import { generateFlexPayload } from "./flex.js";
import { openSendDialog, closeSendDialog, sendLineMessages } from "./send.js";

// LINE 推送（由 OurHome 搬來）— 挑一款圖卡模版、改文字與顏色、預覽，再用 LINE Bot 發給「家庭設定 > LINE Notify」裡的接收對象。
// 圖卡資料／預覽／Flex 格式（templates.js 26 款模版、render.js 預覽、flex.js 實際送出的訊息）與 OurHome 相同，內容不變。
// 流程：選模版 → ① 填內容 → ② 主題色 → ③ 背景色 → 發送（每一步都有即時預覽；純文字／純照片／貼圖只有一步）。
// 設定（中繼站 URL、Bot Token、接收對象）存在 families/{家庭ID}/settings/lineNotify；只有已綁定家庭 ID 的帳號能使用。
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let AU = null, F = null, db = null, auth = null, unsub = null;
let famId = "", nick = "";
let cfg = { relayUrl: "", botToken: "", targets: [] };
let view = "lobby";   // lobby（模版清單）｜editor（編輯）
let category = "all";
let activeTpl = null;
let step = 1;         // 編輯頁目前在第幾步（1 內容、2 主題色、3 背景色與發送）
let pvOpen = true;    // 即時預覽是否展開
let ready = false;

const NO_PLAIN = ["textOnly", "purePhoto", "sticker"]; // 這三款沒有「製作：某某」署名
const PALETTES = [["#06C755", "LINE 綠"], ["#0867D7", "科技藍"], ["#996047", "大地棕"], ["#FF7D00", "暖橘色"], ["#E11D48", "玫瑰紅"], ["#9333EA", "高雅紫"]];
const CARD_BGS = [["#ffffff", "珍珠白"], ["#f0f9ff", "粉藍色"], ["#f0fdf4", "淺青綠"], ["#fffbeb", "暖奶油"], ["#fdf2f8", "柔粉色"], ["#1e293b", "深石墨"]];
const STEP_NAMES = { 1: "填內容", 2: "主題色", 3: "背景色" };

function toast(msg, ms = 2500, isErr = false) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle("err", !!isErr); t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms);
}
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已開放 families/{家庭ID}/settings。" : (e && e.message) || "操作失敗，請稍後再試");

/* ---------- 畫面 ---------- */
function render() {
  const box = $("board");
  box.innerHTML = `<div class="lp-wrap">${view === "lobby" ? lobbyHTML() : editorHTML()}</div>`;
  syncHeader();
  if (view === "editor") { fillEditor(); showStep(); refreshPreview(); }
}

function lobbyHTML() {
  const list = category === "all" ? templates : templates.filter((t) => t.cat === category);
  const chips = categories.map((c) => {
    const n = c.id === "all" ? templates.length : templates.filter((t) => t.cat === c.id).length;
    return `<button type="button" data-lp="cat" data-id="${c.id}" class="lp-cat${c.id === category ? " on" : ""}">${esc(c.name)} (${n})</button>`;
  }).join("");
  const cards = list.map((t) => `
    <article class="lp-tpl">
      <b>${esc(t.name)}</b>
      <span class="lp-tag">${esc(t.tag)}</span>
      <div class="lp-mini"><div class="line-tpl-root">${renderTemplateHTML(t, "#0867d7", "#ffffff", t.cardBg || "#ffffff", t.textColor || "#111111")}</div></div>
      <button type="button" class="lp-use" data-lp="use" data-id="${t.id}">選擇此模版</button>
    </article>`).join("");
  return `${setupHint()}<div class="lp-cats">${chips}</div><div class="lp-tpls">${cards}</div>`;
}

// 還沒設好中繼站 / Token / 接收對象時，在模版清單上方提醒
function setupHint() {
  const miss = [];
  if (!cfg.relayUrl) miss.push("Apps Script 中繼站 URL");
  if (!cfg.botToken) miss.push("Bot Token");
  if (!cfg.targets.length) miss.push("接收對象");
  if (!miss.length) return "";
  return `<div class="lp-hint">要發送訊息，請先到「家庭設定 → LINE Notify」填入：${miss.join("、")}。（現在仍可先製作與預覽圖卡）<br><a href="../../#family">開啟家庭設定</a></div>`;
}

const isSimple = () => !!activeTpl && NO_PLAIN.includes(activeTpl.id); // 純文字 / 純照片 / 貼圖：沒有顏色可改，只有一步

function editorHTML() {
  const pal = PALETTES.map(([c, n]) => `<button type="button" data-lp="palette" data-color="${c}" class="lp-chip"><i style="background:${c}"></i>${n}</button>`).join("");
  const bgs = CARD_BGS.map(([c, n]) => `<button type="button" data-lp="cardbg" data-color="${c}" class="lp-chip"><i style="background:${c}"></i>${n}</button>`).join("");
  const colorBox = (id, label, val) => `<label for="${id}" class="lp-color"><span>${label}</span><input type="color" id="${id}" value="${val}"></label>`;
  const grp = (id, label, field) => `<div id="${id}" class="lp-grp">${label}${field}</div>`;
  const lbl = (f, t) => `<label for="${f}" class="lp-lbl">${t}</label>`;
  const ta = (id) => `<textarea id="${id}" rows="1" class="lp-in"></textarea>`;
  const num = (id, label, v, max) => `<label class="lp-num"><span>${label}</span><input type="number" id="${id}" value="${v}" min="0" ${max ? `max="${max}"` : ""} inputmode="numeric"></label>`;
  const names = cfg.targets.filter((x) => x.name).map((x) => x.name);
  const def = names.includes(nick) ? nick : (names[0] || "");
  const authors = [...names.map((n) => `<option value="${esc(n)}" ${n === def ? "selected" : ""}>${esc(n)}</option>`), `<option value="" ${def ? "" : "selected"}>不使用</option>`].join("");
  return `
    <div class="lp-pv">
      <div class="lp-pvbox">
        <div class="lp-pvtop"><span>即時預覽</span><button type="button" data-lp="pv-toggle" id="lpPvBtn">${pvOpen ? "收合" : "展開"}</button></div>
        <div id="lpPvBody" ${pvOpen ? "" : 'style="display:none"'}><div class="line-tpl-root" id="modalPreviewRender"></div></div>
      </div>
    </div>

    <div id="lpSteps" class="lp-steps"></div>

    <div data-step="1" class="lp-card">
      <p class="lp-h">填寫發送內容</p>
      ${grp("grpTagText", lbl("fieldTagText", "版本標籤 (Tag 文字)"), `<input type="text" id="fieldTagText" placeholder="例如：NEW RELEASE" class="lp-in">`)}
      ${grp("grpStars", lbl("fieldStars", "評分星星數量"), `<select id="fieldStars" class="lp-in">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${"★".repeat(n)}${"☆".repeat(5 - n)} (${n} 星)</option>`).join("")}</select>`)}
      <div id="grpCountdown" class="lp-grp"><p class="lp-lbl">⏳ 倒數時間設定</p>
        <div class="lp-g3">${num("fieldCountHours", "時", 12)}${num("fieldCountMins", "分", 45, 59)}${num("fieldCountSecs", "秒", 30, 59)}</div></div>
      ${grp("grpWeatherIcon", lbl("fieldWeatherIcon", "天氣預報主要圖示"), `<select id="fieldWeatherIcon" class="lp-in">${[["☀️", "晴天"], ["⛅", "多雲"], ["🌧️", "雨天"], ["🌩️", "雷雨"], ["❄️", "下雪"], ["🌫️", "濃霧"], ["🌂", "雨傘"], ["🏖️", "陽光沙灘"]].map(([v, n]) => `<option value="${v}">${v} ${n}</option>`).join("")}</select>`)}
      ${grp("grpProgress", lbl("fieldProgressPct", "物流進度百分比 (%)"), `<div class="lp-range"><input type="range" id="fieldProgressRange" min="0" max="100" value="65"><input type="number" id="fieldProgressPct" min="0" max="100" value="65" inputmode="numeric" class="lp-in"> %</div>`)}
      ${grp("grpTitle", lbl("fieldTitle", "主要標題"), ta("fieldTitle"))}
      ${grp("grpSubtitle", lbl("fieldSubtitle", "副標題 / 備註資訊"), ta("fieldSubtitle"))}
      ${grp("grpContent", `<label id="lblContent" for="fieldContent" class="lp-lbl">主要內容 (支援換行，可用 | 分隔)</label>`, ta("fieldContent"))}
      ${grp("grpButton", lbl("fieldButton", "行動按鈕文字 (多顆按鈕可用 | 分隔)"), ta("fieldButton"))}
      ${grp("grpButtonUrl", lbl("fieldButtonUrl", "按鈕連結網址 (多顆按鈕可用 | 分隔)"), `<input type="text" id="fieldButtonUrl" placeholder="https://… 或自訂網址" autocapitalize="off" autocorrect="off" spellcheck="false" class="lp-in">`)}
      ${grp("grpImage", lbl("fieldImage", "圖片網址"), ta("fieldImage"))}
      <div id="grpSticker" class="lp-g2">
        <div class="lp-grp">${lbl("fieldPkgId", "Package ID (貼圖包)")}${ta("fieldPkgId")}</div>
        <div class="lp-grp">${lbl("fieldStickerId", "Sticker ID (貼圖)")}${ta("fieldStickerId")}</div>
      </div>
      <a id="btnStickerLink" class="lp-sticker" href="https://developers.line.biz/en/docs/messaging-api/sticker-list/" target="_blank" rel="noopener noreferrer">查看 LINE 貼圖列表</a>
    </div>

    <div data-step="2" class="lp-card" hidden>
      <p class="lp-h">主題與按鈕色彩建議</p>
      <div class="lp-chips">${pal}</div>
      <div class="lp-g2">${colorBox("primaryColor", "主題色彩", "#0867d7")}${colorBox("btnTextColor", "按鈕文字", "#ffffff")}</div>
    </div>

    <div data-step="3" class="lp-card" hidden>
      <p class="lp-h">卡片背景顏色建議</p>
      <div class="lp-chips">${bgs}</div>
      <div class="lp-g2">${colorBox("textColor", "文字顏色", "#111111")}${colorBox("cardBgColor", "圖卡背景", "#ffffff")}</div>
      <label class="lp-auth">🏷️ 署名稱呼（卡片底部「製作：某某」）
        <select id="authorSelect">${authors}</select></label>
    </div>

    <p class="lp-warn">⚠️ 請勿大量重複發送，LINE API 用量有限，請適量使用</p>
    <div id="lpNav" class="lp-nav"></div>`;
}

// 依目前步驟顯示對應區塊、步驟標籤與底下的「上一步 / 下一步 / 發送」
function showStep() {
  const last = isSimple() ? 1 : 3;
  if (step > last) step = last;
  $("board").querySelectorAll("[data-step]").forEach((el) => { el.hidden = Number(el.dataset.step) !== step || Number(el.dataset.step) > last; });
  const pills = [];
  for (let i = 1; i <= last; i++) pills.push(`<button type="button" data-lp="goto" data-step-to="${i}" class="lp-step${i === step ? " on" : ""}">${i} ${STEP_NAMES[i]}</button>`);
  $("lpSteps").innerHTML = pills.join("");
  const send = `<button type="button" class="go" data-lp="send">發送</button>`;
  const prev = step > 1 ? `<button type="button" class="prev" data-lp="prev">上一步</button>` : "";
  const next = step < last ? `<button type="button" class="go" data-lp="next">下一步 →</button>` : send;
  $("lpNav").innerHTML = prev + next;
}

/* ---------- 編輯頁：填值 / 顯示欄位 ---------- */
function fillEditor() {
  const t = activeTpl;
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set("fieldTitle", t.title || "");
  set("fieldSubtitle", t.subtitle || "");
  set("fieldContent", t.content || "");
  set("fieldButton", t.button || "");
  set("fieldButtonUrl", t.buttonUrl || "");
  set("fieldImage", t.image || "");
  set("cardBgColor", t.cardBg || "#ffffff");
  set("textColor", t.textColor || (t.cardBg === "#1e293b" ? "#ffffff" : "#111111"));
  set("fieldTagText", t.tagText || "NEW RELEASE");
  set("fieldStars", t.stars || "5");
  set("fieldCountHours", t.hours || "12");
  set("fieldCountMins", t.mins || "45");
  set("fieldCountSecs", t.secs || "30");
  if (t.weatherIcon) set("fieldWeatherIcon", t.weatherIcon);
  if (t.progressPct !== undefined) { set("fieldProgressPct", t.progressPct); set("fieldProgressRange", t.progressPct); }
  if (t.packageId) set("fieldPkgId", t.packageId);
  if (t.stickerId) set("fieldStickerId", t.stickerId);
  configureForm(t.id);
  $("board").querySelectorAll("textarea").forEach(autoResize);
}

function configureForm(id) {
  const show = (gid, d) => { const el = $(gid); if (el) el.style.display = d; };
  const hide = (...g) => g.forEach((x) => show(x, "none"));
  ["grpTitle", "grpSubtitle", "grpContent", "grpButton", "grpButtonUrl", "grpImage"].forEach((g) => show(g, "flex"));
  hide("grpSticker", "btnStickerLink", "grpWeatherIcon", "grpProgress", "grpTagText", "grpStars", "grpCountdown");
  const lc = $("lblContent");
  lc.textContent = "主要內容 (支援換行，可用 | 分隔)";
  if (id === "changelog") show("grpTagText", "flex");
  else if (id === "rating") { show("grpStars", "flex"); hide("grpImage"); }
  else if (id === "countdown") { show("grpCountdown", "flex"); hide("grpImage"); }
  else if (id === "textOnly") { hide("grpTitle", "grpSubtitle", "grpButton", "grpButtonUrl", "grpImage"); lc.textContent = "純文字對話內容"; }
  else if (id === "purePhoto") hide("grpTitle", "grpSubtitle", "grpContent", "grpButton", "grpButtonUrl");
  else if (id === "sticker") { hide("grpTitle", "grpSubtitle", "grpContent", "grpButton", "grpButtonUrl", "grpImage"); show("grpSticker", "grid"); show("btnStickerLink", "flex"); }
  else if (id === "weather") { hide("grpImage"); show("grpWeatherIcon", "flex"); lc.textContent = "天氣項目 (支援換行)"; }
  else if (id === "progressTracker") { hide("grpImage"); show("grpProgress", "flex"); lc.textContent = "狀態文字描述 (例如: 已抵達區域轉運中心)"; }
  else if (id === "birthday" || id === "mapLocation") hide("grpImage");
  else if (id === "videoCard") hide("grpContent");
  else if (id === "stats") { hide("grpImage"); lc.textContent = "數據指標 (每行一項，例: 總學習時長: 18.5 小時)"; }
  else if (id === "poll") { hide("grpImage"); lc.textContent = "選項名稱 | 百分比 (支援多行，例如: 選項A|58)"; }
  else if (["itinerary", "receipt", "notice", "booking", "coupon", "memberCard", "multiBtn", "compare", "barcode", "faq"].includes(id)) hide("grpImage");
}

function autoResize(el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; }

function backToLobby() { if (view !== "editor") return; view = "lobby"; activeTpl = null; render(); }

// 恢復預設：內容與顏色都回到這款模版的範例
function resetDefaults() {
  if (view !== "editor" || !activeTpl) return;
  activeTpl = JSON.parse(JSON.stringify(templates.find((t) => t.id === activeTpl.id)));
  fillEditor();
  $("primaryColor").value = "#0867d7";
  $("btnTextColor").value = "#ffffff";
  refreshPreview();
  toast("已恢復成範例內容");
}

// 頂部列：編輯頁時，標題換成模版名稱、左邊換成「返回模版」、右邊多一顆「恢復預設」；回到清單就換回原樣
function syncHeader() {
  const edit = view === "editor" && !!activeTpl;
  $("hdrName").textContent = edit ? activeTpl.name : "LINE 推送";
  $("hdrIcon").style.display = edit ? "none" : "";
  $("backLink").hidden = edit;
  $("backBtn").hidden = !edit;
  $("resetBtn").hidden = !edit;
}

/* ---------- 讀表單 → 訊息 ---------- */
function readFields() {
  const v = (id) => ($(id) ? $(id).value : "").trim();
  return {
    id: activeTpl.id, title: v("fieldTitle"), subtitle: v("fieldSubtitle"), content: v("fieldContent"),
    button: v("fieldButton"), buttonUrl: v("fieldButtonUrl"), image: v("fieldImage"), tagText: v("fieldTagText"),
    stars: ($("fieldStars") && $("fieldStars").value) || "5", weatherIcon: ($("fieldWeatherIcon") && $("fieldWeatherIcon").value) || "", progressPct: ($("fieldProgressPct") && $("fieldProgressPct").value) || "",
    packageId: v("fieldPkgId"), stickerId: v("fieldStickerId"),
    hours: ($("fieldCountHours") && $("fieldCountHours").value) || "12", mins: ($("fieldCountMins") && $("fieldCountMins").value) || "45", secs: ($("fieldCountSecs") && $("fieldCountSecs").value) || "30",
  };
}
const colors = () => ({ primary: $("primaryColor").value, btnText: $("btnTextColor").value, cardBg: $("cardBgColor").value, text: $("textColor").value });

function buildMessage() {
  if (!activeTpl) return null;
  const c = readFields();
  if (c.id === "textOnly") return { type: "text", text: c.content || "無內容" };
  if (c.id === "purePhoto") { const u = c.image || DEFAULT_IMG; return { type: "image", originalContentUrl: u, previewImageUrl: u }; }
  if (c.id === "sticker") return { type: "sticker", packageId: c.packageId || "11537", stickerId: c.stickerId || "52002734" };
  const k = colors();
  return generateFlexPayload(c, k.primary, k.btnText, k.cardBg, k.text, ($("authorSelect") && $("authorSelect").value) || "");
}

/* ---------- 預覽 / 發送 ---------- */
function refreshPreview() {
  const box = $("modalPreviewRender");
  if (!box || !activeTpl) return;
  const k = colors();
  box.innerHTML = renderTemplateHTML(readFields(), k.primary, k.btnText, k.cardBg, k.text);
}

// 最後一步：用「發送到 LINE」對話框選發送對象、再確認後送出
function openSend() {
  if (!cfg.relayUrl || !cfg.botToken) return toast("還沒設定中繼站 URL 或 Bot Token（家庭設定 > LINE Notify）", 3600, true);
  openSendDialog({
    title: readFields().title || activeTpl.name.replace(/^\d+\.\s*/, ""),
    subtitle: "把這張圖卡發送到 LINE",
    targets: cfg.targets,
    buildMessages: () => [buildMessage()], // 按下「確定發送」當下才組訊息，內容一定是最新的
    send: (ids, messages) => sendLineMessages(cfg, ids, messages),
    onDone: (n) => toast(`已發送給 ${n} 位`),
  });
}

/* ---------- 事件 ---------- */
const toTop = () => { const m = $("main"); if (m && m.scrollTo) m.scrollTo({ top: 0, behavior: "smooth" }); };

function onClick(e) {
  const el = e.target.closest("[data-lp]");
  if (!el) return;
  const a = el.dataset.lp;
  if (a === "cat") { category = el.dataset.id; render(); }
  else if (a === "use") { activeTpl = JSON.parse(JSON.stringify(templates.find((t) => t.id === el.dataset.id))); view = "editor"; step = 1; render(); const m = $("main"); if (m && m.scrollTo) m.scrollTo({ top: 0 }); }
  else if (a === "palette") { $("primaryColor").value = el.dataset.color; $("btnTextColor").value = "#ffffff"; refreshPreview(); }
  else if (a === "cardbg") { const c = el.dataset.color; $("cardBgColor").value = c; $("textColor").value = c === "#1e293b" ? "#ffffff" : "#111111"; refreshPreview(); }
  else if (a === "next") { step++; showStep(); toTop(); }
  else if (a === "prev") { step--; showStep(); toTop(); }
  else if (a === "goto") { step = Number(el.dataset.stepTo); showStep(); toTop(); }
  else if (a === "pv-toggle") { pvOpen = !pvOpen; $("lpPvBody").style.display = pvOpen ? "" : "none"; $("lpPvBtn").textContent = pvOpen ? "收合" : "展開"; }
  else if (a === "send") openSend();
}

function onInput(e) {
  const t = e.target;
  if (view !== "editor") return;
  if (t.tagName === "TEXTAREA") autoResize(t);
  if (t.id === "fieldProgressRange") $("fieldProgressPct").value = t.value;
  if (t.id === "fieldProgressPct") $("fieldProgressRange").value = t.value;
  refreshPreview();
}

$("board").addEventListener("click", onClick);
$("board").addEventListener("input", onInput);
$("board").addEventListener("change", onInput);
$("resetBtn").addEventListener("click", resetDefaults);
$("backBtn").addEventListener("click", backToLobby);
// 輸入時鍵盤會蓋住下半部：聚焦後把欄位捲到可見範圍
document.addEventListener("focusin", (e) => {
  const t = e.target;
  if (t && t.matches && t.matches(".lp-in")) setTimeout(() => { if (t.isConnected) t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 320);
});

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
  setSection(isOpen ? SECS[1 - i][0] : btn);
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err)); }
});

/* ---------------- 啟動 ---------------- */
function showState(msg, action = "") {
  $("board").hidden = true;
  $("resetBtn").hidden = true;
  $("state").hidden = false;
  $("state").innerHTML = `${esc(msg)}${action}`;
}

// 讀到家庭設定裡的 LINE Notify 資料後套用（壞掉或重複的接收對象直接略過）
function applyCfg(d) {
  const url = typeof d.relayUrl === "string" ? d.relayUrl.trim() : "", tok = typeof d.botToken === "string" ? d.botToken.trim() : "", seen = new Set(), targets = [];
  (Array.isArray(d.targets) ? d.targets : []).forEach((x) => {
    const userId = String((x && (x.userId || x.botId)) || "").trim();
    if (!userId || /\s/.test(userId) || seen.has(userId.toLowerCase())) return;
    seen.add(userId.toLowerCase());
    targets.push({ name: String((x && x.name) || "").trim().slice(0, 20), userId });
  });
  cfg = { relayUrl: /^https:\/\/\S+$/.test(url) ? url : "", botToken: /\s/.test(tok) ? "" : tok, targets };
}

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
  nick = user.displayName || prof.displayName || (user.email || "").split("@")[0] || "家人";
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  const fid = famId = prof.familyId || "";
  if (!fid) { // 只有綁定家庭 ID 才能使用
    showState("LINE 推送只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }

  // 家庭設定 > LINE Notify 的資料：即時同步（在別的裝置改了設定，這裡馬上更新）
  const ref = F.doc(db, "families", fid, "settings", "lineNotify");
  await new Promise((resolve) => {
    let first = true;
    unsub = F.onSnapshot(ref, (s) => {
      applyCfg(s.data() || {});
      if (first) { first = false; resolve(); } else if (view === "lobby") render(); // 設定改了，更新模版清單上方的提醒
    }, (err) => { toast(errText(err), 4500, true); if (first) { first = false; resolve(); } });
  });
  $("state").hidden = true; $("board").hidden = false;
  ready = true;
  render();
}

window.addEventListener("pagehide", () => { if (unsub) unsub(); closeSendDialog(); });
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache），即時監聽已在 pagehide 中斷：還原時重新載入才會繼續同步
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

Promise.race([boot(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10000))])
  .catch((err) => {
    console.error(err);
    if (!ready) showState("無法連線，請檢查網路後重新整理。", '<br><a href="../../">回到首頁</a>');
  });
