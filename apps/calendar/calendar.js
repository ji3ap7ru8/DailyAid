import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand } from "../../assets/apps.js";
import { $, esc, ic, toast, modal } from "../lifecard/util.js";

// 家庭行程：行程存在 Google 日曆，透過 Apps Script 網頁應用程式（apps-script/Calendar.gs）讀寫，使用者不需要登入 Google。
// 中繼站網址與通行碼存在 families/{家庭ID}/settings/calendar，只有家庭成員能讀取。未綁定家庭 ID 不能使用。
// iOS Safari 相容：不使用 ?. ?? .at() replaceAll 邏輯指派運算子 structuredClone 選擇性 catch 綁定。
let F = null, AU = null, db = null, auth = null, ref = null, unsub = null;
let cfg = { url: "", key: "" };
let events = [], seq = 0, dayBox = null; // dayBox：目前開啟的單日詳細視窗

const pad = (n) => (n < 10 ? "0" : "") + n;
// 日期一律用 "YYYY-MM-DD" 字串，以 UTC 計算，避免時區與日光節約造成差一天
const iso = (y, m, d) => { const t = new Date(Date.UTC(y, m, d)); return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate()); };
const now = new Date();
const today = iso(now.getFullYear(), now.getMonth(), now.getDate());
let year = now.getFullYear(), month = now.getMonth(), sel = today;

const gridDays = () => {
  const start = 1 - new Date(Date.UTC(year, month, 1)).getUTCDay();
  const out = [];
  for (let i = 0; i < 42; i++) out.push(iso(year, month, start + i));
  return out;
};
const onDay = (d) => events.filter((e) => e.startDate <= d && e.endDate >= d);
const note = (t) => { $("note").textContent = t; $("note").hidden = !t; };

/* ---------------- 中繼站 ---------------- */
// 用 text/plain 送出，避免 CORS 預檢（Apps Script 不支援 OPTIONS）
async function call(body, conf) {
  const c = conf || cfg;
  let json;
  try {
    const res = await fetch(c.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ key: c.key }, body)) });
    json = await res.json();
  } catch (err) {
    throw new Error("連不到中繼站，請檢查網路、網址，以及部署的存取權是否為「任何人」。");
  }
  if (!json.success) throw new Error(json.message || "操作失敗");
  return json;
}

async function load() {
  const my = ++seq;
  if (!cfg.url) { events = []; note("尚未連接 Google 日曆，請點右上角「設定」。"); render(); return; }
  const days = gridDays();
  note("讀取中…");
  try {
    const r = await call({ action: "list", from: days[0], to: days[41] });
    if (my !== seq) return; // 已切換月份，丟掉舊結果
    events = r.events || [];
    note("");
  } catch (err) {
    if (my !== seq) return;
    events = [];
    note(err.message);
  }
  render();
}

/* ---------------- 畫面 ---------------- */
function render() {
  $("month").textContent = year + " 年 " + (month + 1) + " 月";
  const mm = iso(year, month, 1).slice(0, 7);
  $("grid").innerHTML = gridDays().map((d) => {
    const n = onDay(d).length;
    const cls = "d" + (d.slice(0, 7) === mm ? "" : " out") + (d === today ? " now" : "") + (d === sel ? " sel" : "");
    return `<button type="button" class="${cls}" data-day="${d}" aria-label="${d}，${n} 筆行程"><span>${Number(d.slice(8))}</span>${n ? `<em><b>${n}</b>筆</em>` : ""}</button>`;
  }).join("");
  fillDay();
}

/* ---------------- 單日詳細（彈出視窗） ---------------- */
function fillDay() {
  if (!dayBox || !dayBox.isConnected) return;
  const list = onDay(sel);
  const q = (s) => dayBox.querySelector(s);
  q(".num").textContent = Number(sel.slice(8));
  q("h3").textContent = "星期" + "日一二三四五六".charAt(new Date(sel + "T00:00:00Z").getUTCDay());
  q(".sub").textContent = `${sel.slice(0, 4)} 年 ${Number(sel.slice(5, 7))} 月・${list.length} 筆行程`;
  const md = (d) => Number(d.slice(5, 7)) + "/" + Number(d.slice(8));
  const when = (e) => {
    const many = e.startDate !== e.endDate;
    if (e.allDay) return many ? `整天・${md(e.startDate)} 到 ${md(e.endDate)}` : "整天";
    return many ? `${md(e.startDate)} ${e.startTime} 到 ${md(e.endDate)} ${e.endTime}` : `${e.startTime} 到 ${e.endTime}`;
  };
  q("ul").innerHTML = list.length
    ? list.map((e) => `<li><button type="button" data-id="${esc(e.id)}">
        <span class="when">${esc(when(e))}</span>
        <b>${esc(e.title || "（無標題）")}</b>
        ${e.location ? `<span class="meta"><strong>地點</strong>${esc(e.location)}</span>` : ""}
        ${e.note ? `<span class="meta"><strong>備註</strong>${esc(e.note)}</span>` : ""}
        <span class="hint">${e.recurring ? "重複行程" : "點一下編輯"}</span>
      </button></li>`).join("")
    : `<li class="blank">${$("note").textContent === "讀取中…" ? "讀取中…" : "這天還沒有行程"}</li>`;
}

function openDay() {
  const m = modal(`
    <div class="dayc">
      <header>
        <span class="num"></span>
        <div><h3></h3><p class="sub"></p></div>
        <button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button>
      </header>
      <ul class="events"></ul>
      <footer><button type="button" class="add"${cfg.url ? "" : " disabled"}>${ic("plus")} 新增行程</button></footer>
    </div>`);
  dayBox = m;
  m.querySelector(".add").addEventListener("click", () => { m.close(); openForm(null); });
  m.querySelector("ul").addEventListener("click", (e) => {
    const b = e.target.closest("[data-id]");
    if (!b) return;
    const ev = onDay(sel).filter((x) => x.id === b.getAttribute("data-id"))[0];
    if (!ev) return;
    if (!ev.recurring) m.close();
    openForm(ev);
  });
  fillDay();
}

function goMonth(y, m, day) {
  const t = new Date(Date.UTC(y, m, 1));
  year = t.getUTCFullYear(); month = t.getUTCMonth();
  sel = day || iso(year, month, 1);
  events = [];
  render();
  load();
}

/* ---------------- 新增 / 編輯 / 刪除 ---------------- */
function openForm(ev) {
  if (ev && ev.recurring) { toast("重複行程請到 Google 日曆修改", 3500); return; }
  const v = ev || { title: "", allDay: false, startDate: sel, endDate: sel, startTime: "09:00", endTime: "10:00", location: "", note: "" };
  const m = modal(`
    <form class="fm" novalidate>
      <div class="dhead"><h3>${ev ? "編輯行程" : "新增行程"}</h3><button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button></div>
      <label class="fl">名稱<input class="fld" name="title" maxlength="100" value="${esc(v.title)}"></label>
      <label class="check"><input type="checkbox" name="allDay"${v.allDay ? " checked" : ""}>整天</label>
      <div class="fl">開始<div class="pair"><input class="fld" type="date" name="startDate" value="${esc(v.startDate)}" aria-label="開始日期"><input class="fld" type="time" name="startTime" value="${esc(v.startTime || "09:00")}" aria-label="開始時間"></div></div>
      <div class="fl">結束<div class="pair"><input class="fld" type="date" name="endDate" value="${esc(v.endDate)}" aria-label="結束日期"><input class="fld" type="time" name="endTime" value="${esc(v.endTime || "10:00")}" aria-label="結束時間"></div></div>
      <label class="fl">地點<input class="fld" name="location" maxlength="200" value="${esc(v.location)}"></label>
      <label class="fl">備註<textarea class="fld" name="note" rows="3" maxlength="1000">${esc(v.note)}</textarea></label>
      <p class="err" hidden></p>
      <div class="facts"><button type="button" data-close class="bk">取消</button><button type="submit" class="go">儲存</button></div>
      ${ev ? '<button type="button" class="del">刪除行程</button>' : ""}
    </form>`);
  const form = m.querySelector("form"), el = form.elements, err = m.querySelector(".err");
  const fail = (t) => { err.textContent = t; err.hidden = false; };
  const toggle = () => { el.startTime.hidden = el.endTime.hidden = el.allDay.checked; };
  el.allDay.addEventListener("change", toggle);
  toggle();
  el.startDate.addEventListener("change", () => { if (el.endDate.value < el.startDate.value) el.endDate.value = el.startDate.value; });

  const send = async (btn, body, done) => {
    const buttons = form.querySelectorAll("button");
    buttons.forEach((b) => { b.disabled = true; });
    const label = btn.textContent;
    btn.textContent = "處理中…";
    try {
      await call(body);
      m.close();
      toast(done);
      if (body.event) goMonth(Number(body.event.startDate.slice(0, 4)), Number(body.event.startDate.slice(5, 7)) - 1, body.event.startDate);
      else load();
    } catch (e) {
      buttons.forEach((b) => { b.disabled = false; });
      btn.textContent = label;
      fail(e.message);
    }
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const d = {
      title: el.title.value.trim(), allDay: el.allDay.checked,
      startDate: el.startDate.value, endDate: el.endDate.value,
      startTime: el.startTime.value, endTime: el.endTime.value,
      location: el.location.value.trim(), note: el.note.value.trim(),
    };
    if (!d.title) return fail("請輸入名稱");
    if (!d.startDate || !d.endDate || (!d.allDay && (!d.startTime || !d.endTime))) return fail("請填寫開始與結束時間");
    if (d.endDate < d.startDate || (!d.allDay && d.endDate + d.endTime <= d.startDate + d.startTime)) return fail("結束時間必須晚於開始時間");
    send(form.querySelector(".go"), ev ? { action: "update", id: ev.id, event: d } : { action: "create", event: d }, "已儲存");
  });

  const del = m.querySelector(".del");
  if (del) del.addEventListener("click", () => {
    if (!del.classList.contains("sure")) { // 再按一次才刪除
      del.classList.add("sure"); del.textContent = "再按一次確認刪除";
      setTimeout(() => { if (!del.disabled) { del.classList.remove("sure"); del.textContent = "刪除行程"; } }, 3000);
      return;
    }
    send(del, { action: "delete", id: ev.id }, "已刪除");
  });
}

/* ---------------- 設定（全家共用） ---------------- */
function openSettings() {
  const m = modal(`
    <form class="fm" novalidate>
      <div class="dhead"><h3>連接 Google 日曆</h3><button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button></div>
      <ol class="steps"><li>到 script.google.com 建立新專案，貼上 apps-script/Calendar.gs</li><li>把程式最上方的 KEY 改成自己的通行碼</li><li>部署為網頁應用程式：執行身分「我」、存取權「任何人」</li><li>把 /exec 網址與通行碼填在下面</li></ol>
      <label class="fl">中繼站網址<input class="fld" name="url" type="url" autocapitalize="off" autocorrect="off" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(cfg.url)}"></label>
      <label class="fl">通行碼<input class="fld" name="key" type="password" autocomplete="off" value="${esc(cfg.key)}"></label>
      <p class="err" hidden></p>
      <div class="facts"><button type="button" data-close class="bk">取消</button><button type="submit" class="go">測試並儲存</button></div>
    </form>`);
  const form = m.querySelector("form"), go = m.querySelector(".go"), err = m.querySelector(".err");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const next = { url: form.elements.url.value.trim(), key: form.elements.key.value.trim() };
    const fail = (t) => { err.textContent = t; err.hidden = false; go.disabled = false; go.textContent = "測試並儲存"; };
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(next.url)) return fail("網址需為 script.google.com 開頭、/exec 結尾");
    if (!next.key) return fail("請輸入通行碼");
    go.disabled = true; go.textContent = "測試中…"; err.hidden = true;
    try {
      await call({ action: "ping" }, next);
      await F.setDoc(ref, next);
      m.close();
      toast("已連接 Google 日曆");
    } catch (x) {
      fail(x.code === "permission-denied" ? "沒有權限寫入家庭設定，請檢查 Firestore 規則。" : x.message);
    }
  });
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
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err)); }
});

/* ---------------- 事件 ---------------- */
$("manageBtn").addEventListener("click", openSettings);
$("prevBtn").addEventListener("click", () => goMonth(year, month - 1));
$("nextBtn").addEventListener("click", () => goMonth(year, month + 1));
$("todayBtn").addEventListener("click", () => goMonth(now.getFullYear(), now.getMonth(), today));
$("grid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-day]");
  if (!b) return;
  const d = b.getAttribute("data-day");
  if (d.slice(0, 7) !== iso(year, month, 1).slice(0, 7)) goMonth(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, d);
  else { sel = d; render(); }
  openDay();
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
  AU = mods[1]; F = mods[2];
  const app = mods[0].initializeApp(firebaseConfig);
  auth = AU.getAuth(app); db = F.getFirestore(app);

  const user = await new Promise((res) => { const off = AU.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { location.replace("../../"); return; } // 回主頁登入
  const snap = await F.getDoc(F.doc(db, "users", user.uid));
  const prof = snap.data() || {};
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  if (!prof.familyId) { // 必須綁定家庭 ID 才能使用
    showState("家庭行程只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../#account">前往綁定家庭 ID</a>');
    return;
  }

  $("state").hidden = true; $("board").hidden = false; $("manageBtn").hidden = false;
  render();
  ref = F.doc(db, "families", prof.familyId, "settings", "calendar");
  unsub = F.onSnapshot(ref, (s) => {
    const v = s.data() || {};
    cfg = { url: v.url || "", key: v.key || "" };
    load();
  }, () => note("讀不到家庭設定，請檢查 Firestore 規則。"));
}

// 從背景切回來時重新讀取（家人可能新增了行程）
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && cfg.url) load(); });
window.addEventListener("pagehide", () => { if (unsub) unsub(); });
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
boot().catch((err) => { console.error(err); showState("無法連線，請檢查網路後重新整理。"); });
