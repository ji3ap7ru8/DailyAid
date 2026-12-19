// 實用工具：計時器、碼表、計算機 三合一頁面。
// 不需要登入，也不需要綁定家庭 ID（不連線 Firebase），開啟就能用。
// 三個分頁同時存在於同一頁，所以切換分頁時，計時器與碼表都會繼續跑。
import { visibleApps } from "../../assets/apps.js";
import { $, esc } from "./util.js";
import * as timer from "./timer.js";
import * as stopwatch from "./stopwatch.js";
import * as calculator from "./calculator.js";

const TABS = [
  { id: "timer", hash: "timer", mod: timer },
  { id: "stopwatch", hash: "stopwatch", mod: stopwatch },
  { id: "calc", hash: "calc", mod: calculator },
];
let current = "timer";
const isActive = (id) => () => current === id;

/* ---------------- 分頁 ---------------- */
function badges() {
  const set = (id, text) => {
    const b = $("badge-" + id);
    if (!b) return;
    b.textContent = text;
    b.hidden = !text;
  };
  set("timer", timer.badge());
  set("stopwatch", stopwatch.badge());
}

function show(id, updateHash) {
  const tab = TABS.filter((t) => t.id === id)[0] || TABS[0];
  current = tab.id;
  TABS.forEach((t) => {
    const on = t.id === current;
    $("tab-" + t.id).setAttribute("aria-selected", String(on));
    $("tab-" + t.id).classList.toggle("on", on);
    $("pane-" + t.id).hidden = !on;
  });
  if (updateHash) {
    try { history.replaceState(null, "", "#" + tab.hash); } catch (e) { /* ignore */ }
  }
  if (tab.mod.onShow) tab.mod.onShow();
  $("main").scrollTop = 0;
}

TABS.forEach((t) => {
  t.mod.mount($("pane-" + t.id), isActive(t.id));
  $("tab-" + t.id).addEventListener("click", () => show(t.id, true));
});
const fromHash = () => {
  const h = location.hash.replace("#", "");
  return TABS.some((t) => t.hash === h) ? h : "timer";
};
window.addEventListener("hashchange", () => show(fromHash(), false));
show(fromHash(), false);

document.addEventListener("tools:change", badges);
setInterval(badges, 500);
badges();

/* ---------------- 左側欄（電腦版顯示） ---------------- */
const base = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps().map((a) => {
  const href = new URL(a.url, base);
  const here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(a.icon, base).href)}" alt="" width="28" height="28">${esc(a.name)}</a></li>`;
}).join("");
const SECS = [["secApps", "sideList"], ["secAcct", "sideAcct"]];
const setSection = (openId) => SECS.forEach((sec) => {
  const on = sec[0] === openId;
  $(sec[0]).setAttribute("aria-expanded", String(on));
  $(sec[0]).classList.toggle("on", on);
  $(sec[1]).hidden = !on;
});
SECS.forEach((sec, i) => $(sec[0]).addEventListener("click", () => {
  const isOpen = $(sec[0]).getAttribute("aria-expanded") === "true";
  setSection(isOpen ? SECS[1 - i][0] : sec[0]);
}));
setSection("secApps");

// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache）：還原時重新校正計時
window.addEventListener("pageshow", (e) => { if (e.persisted) { show(current, false); badges(); } });
