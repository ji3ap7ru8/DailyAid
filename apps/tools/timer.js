// 倒數計時器 — 運算邏輯在 timer-engine.js。不需要登入，也不需要綁定家庭。
// 計時狀態放在模組層級：切換到「碼表」「計算機」分頁時仍會繼續倒數，時間到會全螢幕提醒。
// 另外把狀態存在這支手機的 localStorage，離開頁面再回來（或 iOS 把網頁收掉再重開）也能接續。
import { createTimer, fmtClock, fmtSpoken, fromHMS, splitHMS, PRESETS } from "./timer-engine.js";
import { unlockAudio, startAlarm, stopAlarm } from "./alarm.js";
import { holdAwake, releaseAwake, wakeLockSupported } from "./wakelock.js";
import { esc, ic, changed, load, save } from "./util.js";

const ID = "timer";
const KEY = "dailyaid.tools.timer";
const RING_R = 110;
const RING_C = 2 * Math.PI * RING_R;
const LABEL_IDEAS = ["煮飯", "燉湯", "泡茶", "吃藥", "洗衣"];
const FIELD_MAX = { h: 99, m: 59, s: 59 };
const FIELD_STEP = { h: 1, m: 1, s: 5 };

const timer = createTimer();
let soundOn = true;
let awakeOn = true;
let cancelArmed = false;

let root = null;
let renderedStatus = null;
let tickId = null;
let endId = null;
let cancelId = null;
let holdTimer = null;
let holdRepeat = null;
let alarmEl = null;

function persist() {
  save(KEY, {
    status: timer.status, setMs: timer.setMs, totalMs: timer.totalMs, remainMs: timer.remainMs,
    endAt: timer.endAt, label: timer.label, soundOn: soundOn, awakeOn: awakeOn,
  });
}

function restore() {
  const d = load(KEY);
  if (!d) return;
  soundOn = d.soundOn !== false;
  awakeOn = d.awakeOn !== false;
  if (["idle", "running", "paused"].indexOf(d.status) < 0) return; // done 不還原
  timer.status = d.status;
  timer.setMs = Number(d.setMs) || 0;
  timer.totalMs = Number(d.totalMs) || 0;
  timer.remainMs = Number(d.remainMs) || 0;
  timer.endAt = Number(d.endAt) || 0;
  timer.label = typeof d.label === "string" ? d.label : "";
}

/* ---------- 背景執行：計時 / 時間到 ---------- */

function schedule() {
  clearInterval(tickId);
  clearTimeout(endId);
  tickId = endId = null;
  if (timer.status !== "running") return;
  tickId = setInterval(tick, 250);
  endId = setTimeout(tick, timer.remaining() + 30);
}

function tick() {
  if (timer.check()) {
    schedule();
    onFinish();
  }
  refreshLive();
}

function syncSideEffects() {
  schedule();
  if (timer.status === "running" && awakeOn) holdAwake(ID);
  else releaseAwake(ID);
  persist();
  changed();
}

function onFinish() {
  releaseAwake(ID);
  persist();
  startAlarm({ sound: soundOn, seconds: 60 });
  showAlarm();
  if (root) render();
  changed();
}

/* ---------- 全螢幕「時間到」提醒 ---------- */

function showAlarm() {
  hideAlarm(false);
  alarmEl = document.createElement("div");
  alarmEl.className = "alarm";
  alarmEl.setAttribute("role", "alertdialog");
  alarmEl.setAttribute("aria-label", "計時時間到");
  alarmEl.innerHTML = `
    ${ic("bell", "bell")}
    <h2>時間到了！</h2>
    ${timer.label ? `<p class="al-label">${esc(timer.label)}</p>` : ""}
    <p class="al-sub">已倒數 ${fmtSpoken(timer.totalMs)}</p>
    <button type="button" data-alarm="stop" class="al-btn al-stop">關閉</button>
    <button type="button" data-alarm="more" class="al-btn al-more">再 1 分鐘</button>`;
  alarmEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-alarm]");
    if (!b) return;
    if (b.dataset.alarm === "more") {
      unlockAudio();
      timer.add(60000);
      syncSideEffects();
    } else {
      timer.reset();
      syncSideEffects();
    }
    hideAlarm(true);
  });
  document.body.appendChild(alarmEl);
  const stop = alarmEl.querySelector("[data-alarm=stop]");
  if (stop) stop.focus();
}

function hideAlarm(stopSound) {
  if (stopSound) stopAlarm();
  if (alarmEl) alarmEl.remove();
  alarmEl = null;
  if (root) render();
  changed();
}

/* ---------- 畫面 ---------- */

function ringSvg() {
  const off = RING_C * (1 - timer.progress());
  const paused = timer.status === "paused";
  return `
    <div class="ring" role="timer" aria-label="剩餘 ${fmtSpoken(timer.remaining())}">
      <svg viewBox="0 0 260 260">
        <circle class="ring-bg" cx="130" cy="130" r="${RING_R}" fill="none" stroke-width="16"/>
        <circle class="ring-fg" data-ring cx="130" cy="130" r="${RING_R}" fill="none" stroke-width="16" stroke-linecap="round"
          stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"
          transform="rotate(-90 130 130)" opacity="${paused ? 0.45 : 1}"/>
        <text class="ring-clock" data-clock x="130" y="132" text-anchor="middle" font-size="40" font-weight="900">${fmtClock(timer.remaining())}</text>
        <text class="ring-sub" x="130" y="168" text-anchor="middle" font-size="17" font-weight="700">${paused ? "已暫停" : esc(timer.label || "倒數中")}</text>
      </svg>
    </div>`;
}

function stepperPanel() {
  const t = splitHMS(timer.setMs);
  const col = (f, val, name) => `
    <div class="st-col">
      <button type="button" class="st-btn" data-step="${f}" data-dir="1" aria-label="${name}加">${ic("chev-u")}</button>
      <div class="st-num">${String(val).padStart(2, "0")}</div>
      <button type="button" class="st-btn" data-step="${f}" data-dir="-1" aria-label="${name}減">${ic("chev-d")}</button>
      <span class="st-name">${name}</span>
    </div>`;
  return `
    <div class="card steppers">
      <div class="st-row">
        ${col("h", t.h, "時")}<span class="st-colon">:</span>${col("m", t.m, "分")}<span class="st-colon">:</span>${col("s", t.s, "秒")}
      </div>
    </div>
    <div class="presets">
      ${PRESETS.map((p) => `<button type="button" class="chip-amber" data-preset="${p.ms}" aria-label="加 ${p.label}">${p.label}</button>`).join("")}
    </div>
    <div class="labelbox">
      <input data-label type="text" maxlength="20" value="${esc(timer.label)}" placeholder="要提醒什麼？（可不填）" enterkeyhint="done" autocomplete="off" autocorrect="off">
      <div class="ideas">
        ${LABEL_IDEAS.map((l) => `<button type="button" class="idea" data-idea="${l}">${l}</button>`).join("")}
      </div>
    </div>`;
}

function controls() {
  const st = timer.status;
  if (st === "idle") {
    const off = timer.setMs <= 0;
    return `<div class="ctl-row three">
      <button type="button" class="big gray" data-act="clear">清除</button>
      <button type="button" class="big primary span2" data-act="start" ${off ? "disabled" : ""}>${ic("play", "fill")}開始</button>
    </div>`;
  }
  return `
    <div class="ctl-row">
      <button type="button" class="big primary" data-act="${st === "running" ? "pause" : "start"}">${ic(st === "running" ? "pause" : "play", "fill")}${st === "running" ? "暫停" : "繼續"}</button>
      <button type="button" class="big amber" data-act="plus">＋1 分鐘</button>
    </div>
    <button type="button" class="cancel ${cancelArmed ? "armed" : ""}" data-act="cancel">${cancelArmed ? "再按一次確定取消" : "取消計時"}</button>`;
}

function options() {
  const sw = (key, on, icon, text) => `
    <button type="button" class="switch" data-toggle="${key}" role="switch" aria-checked="${on}">
      <span>${ic(icon)}${text}</span>
      <span class="knob ${on ? "on" : ""}"><span></span></span>
    </button>`;
  return `<div class="opts">
    ${sw("sound", soundOn, "vol", "響鈴聲音")}
    ${wakeLockSupported() ? sw("awake", awakeOn, "sun", "計時中螢幕保持亮著") : ""}
  </div>
  <p class="hint">切換到「碼表」「計算機」分頁，計時仍會繼續；時間到會全螢幕提醒。請勿關閉網頁，也建議不要讓手機鎖屏太久（iPhone 靜音開關開啟時不會有鈴聲）。</p>`;
}

function render() {
  if (!root) return;
  renderedStatus = timer.status;
  const st = timer.status;
  root.innerHTML = `
    <div class="pane">
      ${st === "idle" ? stepperPanel() : `<div class="ringwrap">${ringSvg()}</div>`}
      ${controls()}
      ${options()}
    </div>`;
}

// 只更新會變動的數字與進度環，不重畫整頁（避免打斷按鈕點擊與輸入框）
function refreshLive() {
  if (!root) return;
  if (renderedStatus !== timer.status) { render(); return; }
  const clock = root.querySelector("[data-clock]");
  if (clock && timer.status !== "idle") {
    const t = fmtClock(timer.remaining());
    if (clock.textContent !== t) clock.textContent = t;
    const ring = root.querySelector("[data-ring]");
    if (ring) ring.setAttribute("stroke-dashoffset", (RING_C * (1 - timer.progress())).toFixed(2));
  }
}

/* ---------- 操作 ---------- */

function stepField(field, dir) {
  const cur = splitHMS(timer.setMs);
  const max = FIELD_MAX[field] + 1;
  cur[field] = (((cur[field] + dir * FIELD_STEP[field]) % max) + max) % max;
  timer.setDuration(fromHMS(cur.h, cur.m, cur.s));
  persist();
  render();
}

function stopHold() {
  clearTimeout(holdTimer);
  clearInterval(holdRepeat);
  holdTimer = holdRepeat = null;
}

function onPointerDown(e) {
  const b = e.target.closest("[data-step]");
  if (!b || timer.status !== "idle") return;
  e.preventDefault();
  const step = b.dataset.step;
  const dir = Number(b.dataset.dir);
  stepField(step, dir);
  stopHold();
  // 長按連續加減
  holdTimer = setTimeout(() => {
    holdRepeat = setInterval(() => {
      if (!root || timer.status !== "idle") { stopHold(); return; }
      stepField(step, dir);
    }, 110);
  }, 400);
}

function disarmCancel() {
  clearTimeout(cancelId);
  cancelId = null;
  cancelArmed = false;
}

function onClick(e) {
  // 鍵盤（Enter/Space）啟動步進按鈕：detail 為 0；滑鼠/觸控已由 pointerdown 處理
  const stepBtn = e.target.closest("[data-step]");
  if (stepBtn) {
    if (e.detail === 0 && timer.status === "idle") stepField(stepBtn.dataset.step, Number(stepBtn.dataset.dir));
    return;
  }
  const preset = e.target.closest("[data-preset]");
  if (preset) {
    timer.setDuration(timer.setMs + Number(preset.dataset.preset)); // 連續點會累加（上限 99:59:59）
    persist();
    render();
    return;
  }
  const idea = e.target.closest("[data-idea]");
  if (idea) {
    timer.label = idea.dataset.idea;
    persist();
    render();
    return;
  }
  const tog = e.target.closest("[data-toggle]");
  if (tog) {
    if (tog.dataset.toggle === "sound") soundOn = !soundOn;
    else awakeOn = !awakeOn;
    syncSideEffects();
    render();
    return;
  }
  const actBtn = e.target.closest("[data-act]");
  const act = actBtn ? actBtn.dataset.act : "";
  if (!act) return;
  if (act !== "cancel") disarmCancel();

  if (act === "start") {
    unlockAudio(); // 必須在使用者點擊當下，鬧鈴才響得出來
    if (!timer.start()) return;
  } else if (act === "pause") timer.pause();
  else if (act === "plus") timer.add(60000);
  else if (act === "clear") {
    timer.setDuration(0);
    timer.label = "";
  } else if (act === "cancel") {
    if (!cancelArmed) {
      cancelArmed = true;
      cancelId = setTimeout(() => {
        cancelArmed = false;
        render();
      }, 3000);
      render();
      return;
    }
    disarmCancel();
    timer.reset();
  }
  syncSideEffects();
  render();
}

function onInput(e) {
  const inp = e.target.closest("[data-label]");
  if (inp) { timer.label = inp.value; persist(); }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) tick(); // 從背景切回來立刻校正並檢查是否已到時間
});

// 分頁列的小標示
export function badge() {
  const st = timer.status;
  if (st === "running") return fmtClock(timer.remaining());
  if (st === "paused") return "暫停";
  if (st === "done") return "時間到";
  return "";
}

export function mount(el) {
  root = el;
  restore();
  render();
  root.addEventListener("click", onClick);
  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("input", onInput);
  window.addEventListener("pointerup", stopHold);
  window.addEventListener("pointercancel", stopHold);
  // 還原後：倒數仍在跑就接續；若離開期間已到時間，立刻提醒
  if (timer.status === "running") {
    if (timer.check()) onFinish();
    else syncSideEffects();
  }
}

export function onShow() { render(); }
