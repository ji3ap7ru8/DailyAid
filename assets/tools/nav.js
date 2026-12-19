// 三個工具頁（計時器／碼表／計算機）共用的左側欄（電腦版顯示）。不需要登入，也不連線 Firebase。
import { visibleApps } from "../apps.js";
import { $, esc } from "./util.js";

export function setupNav() {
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
}
