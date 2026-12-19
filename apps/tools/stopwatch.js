// 碼表 — 運算邏輯在 stopwatch-engine.js。不需要登入，也不需要綁定家庭。
// 計時狀態放在模組層級：切換分頁時碼表仍會繼續跑；狀態也存在這支手機的 localStorage，重新開啟網頁可接續。
import { createStopwatch, fmtStopwatch } from "./stopwatch-engine.js";
import { holdAwake, releaseAwake } from "./wakelock.js";
import { ic, changed, load, save } from "./util.js";

const ID = "stopwatch";
const KEY = "dailyaid.tools.stopwatch";
const sw = createStopwatch();

let root = null;
let raf = null;
let confirmReset = false;
let confirmId = null;
let active = () => true;

function persist() {
  save(KEY, { status: sw.status, accMs: sw.accMs, startAt: sw.startAt, laps: sw.laps });
}

function restore() {
  const d = load(KEY);
  if (!d || ["idle", "running", "paused"].indexOf(d.status) < 0) return;
  sw.status = d.status;
  sw.accMs = Number(d.accMs) || 0;
  sw.startAt = Number(d.startAt) || 0;
  sw.laps = Array.isArray(d.laps) ? d.laps.filter((l) => l && isFinite(l.split) && isFinite(l.total)) : [];
}

/* ---------- 畫面 ---------- */

function lapRows() {
  if (!sw.laps.length) {
    return `<p class="lap-empty">計時中按「分圈」，就會記錄每一圈的時間</p>`;
  }
  const stats = sw.lapStats();
  const rows = sw.laps.slice().reverse().map((l) => {
    const cls = l.n === stats.fastest ? "fast" : l.n === stats.slowest ? "slow" : "";
    const tag = l.n === stats.fastest ? "最快" : l.n === stats.slowest ? "最慢" : "";
    return `<li>
      <span class="ln">第 ${l.n} 圈</span>
      <span class="ls ${cls}">${fmtStopwatch(l.split)}${tag ? `<em>${tag}</em>` : ""}</span>
      <span class="lt">${fmtStopwatch(l.total)}</span>
    </li>`;
  }).join("");
  return `<div class="lap-head"><span class="ln">圈數</span><span class="ls">這一圈</span><span class="lt">累計</span></div><ul class="laps">${rows}</ul>`;
}

function render() {
  if (!root) return;
  const st = sw.status;
  root.innerHTML = `
    <div class="pane">
      <div class="card swface" role="timer" aria-label="碼表">
        <div class="sw-main ${st === "paused" ? "dim" : ""}" data-main>${fmtStopwatch(sw.elapsed())}</div>
        <div class="sw-split ${sw.laps.length ? "" : "invisible"}" data-split>本圈 ${fmtStopwatch(sw.currentSplit())}</div>
      </div>
      <div class="ctl-row">
        ${st === "running"
          ? `<button type="button" class="big amber" data-act="lap">${ic("flag", "fill")}分圈</button>`
          : `<button type="button" class="big gray ${confirmReset ? "armed" : ""}" data-act="reset" ${st === "idle" ? "disabled" : ""}>${confirmReset ? "再按一次歸零" : "歸零"}</button>`}
        <button type="button" class="big primary" data-act="${st === "running" ? "pause" : "start"}">${ic(st === "running" ? "pause" : "play", "fill")}${st === "running" ? "暫停" : st === "paused" ? "繼續" : "開始"}</button>
      </div>
      <div class="card lapbox" data-laps>${lapRows()}</div>
    </div>`;
}

// 逐格更新數字（requestAnimationFrame），不重畫整頁
function loop() {
  raf = null;
  if (!root || !active()) return;
  const main = root.querySelector("[data-main]");
  if (main) main.textContent = fmtStopwatch(sw.elapsed());
  const split = root.querySelector("[data-split]");
  if (split && sw.laps.length) split.textContent = "本圈 " + fmtStopwatch(sw.currentSplit());
  if (sw.status === "running") raf = requestAnimationFrame(loop);
}

function startLoop() {
  if (root && !raf && sw.status === "running" && active()) raf = requestAnimationFrame(loop);
}

function disarmReset() {
  clearTimeout(confirmId);
  confirmId = null;
  confirmReset = false;
}

function sync() {
  if (sw.status === "running") holdAwake(ID);
  else releaseAwake(ID);
  persist();
  changed();
}

function act(a) {
  if (a !== "reset") disarmReset();
  if (a === "start") sw.start();
  else if (a === "pause") sw.pause();
  else if (a === "lap") sw.lap();
  else if (a === "reset") {
    // 有圈數紀錄時，歸零要按兩次，避免誤觸清掉成績
    if (sw.laps.length && !confirmReset) {
      confirmReset = true;
      confirmId = setTimeout(() => {
        confirmReset = false;
        render();
      }, 3000);
      render();
      return;
    }
    disarmReset();
    sw.reset();
  }
  sync();
  render();
  startLoop();
}

function onClick(e) {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) act(b.dataset.act);
}

// 外接鍵盤（電腦預覽用）：空白鍵 開始/暫停、L 分圈、R 歸零
function onKey(e) {
  if (!active()) return;
  if (e.target.closest && e.target.closest("input, textarea, button")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === " ") { e.preventDefault(); act(sw.status === "running" ? "pause" : "start"); }
  else if (e.key === "l" || e.key === "L") act("lap");
  else if ((e.key === "r" || e.key === "R") && sw.status === "paused") act("reset");
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { if (root) render(); startLoop(); }
});

export function badge() {
  if (sw.status === "running") return fmtStopwatch(sw.elapsed()).replace(/\.\d+$/, "");
  if (sw.status === "paused") return "暫停";
  return "";
}

export function mount(el, isActive) {
  root = el;
  active = isActive;
  restore();
  render();
  root.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
  if (sw.status === "running") holdAwake(ID);
}

export function onShow() { render(); startLoop(); }
