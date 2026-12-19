// 計算機：獨立應用程式頁。不需要登入，也不需要綁定家庭 ID（不連線 Firebase）。
import { $ } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import * as tool from "../../assets/tools/calculator.js";

setupNav();
tool.mount($("pane"), () => true);
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache）：還原時重新校正畫面與計時
window.addEventListener("pageshow", (e) => { if (e.persisted && tool.onShow) tool.onShow(); });
