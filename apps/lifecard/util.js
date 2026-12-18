// 生活卡共用小工具（iOS Safari 相容：不使用 replaceAll / at() / 邏輯指派運算子）
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const ic = (n, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
export const safeImg = (u) => (/^https:\/\//i.test(u || "") ? u : "");

export function toast(msg, ms = 2500) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms);
}

// 背景鎖定：彈出視窗開啟時，底下的清單不會跟著捲動（iOS 橡皮筋效果會穿透）
let locks = 0;
export function lockScroll(on) {
  locks = Math.max(0, locks + (on ? 1 : -1));
  document.body.classList.toggle("locked", locks > 0);
}

// 彈出視窗：點遮罩、[data-close] 或按 Esc 關閉；回傳的元素有 .close()；不論從哪裡移除都會解除背景鎖定
export function modal(inner, cls = "") {
  const m = document.createElement("div");
  m.className = "modal";
  m.setAttribute("role", "dialog");
  m.setAttribute("aria-modal", "true");
  m.innerHTML = `<div class="wrap ${cls}">${inner}</div>`;
  const onKey = (e) => { if (e.key === "Escape") m.remove(); };
  const rm = m.remove.bind(m);
  let gone = false;
  m.remove = () => {
    if (!gone) { gone = true; lockScroll(false); document.removeEventListener("keydown", onKey); }
    rm();
  };
  m.close = () => m.remove();
  m.addEventListener("click", (e) => {
    if (e.target === m || e.target.closest("[data-close]")) m.remove();
  });
  // 輸入時鍵盤會蓋住下半部：聚焦後把欄位捲到可見範圍
  m.addEventListener("focusin", (e) => {
    const t = e.target;
    if (t && t.matches && t.matches("input,textarea,select")) {
      setTimeout(() => { if (t.isConnected) t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 320);
    }
  });
  document.addEventListener("keydown", onKey);
  lockScroll(true);
  $("layer").appendChild(m);
  return m;
}

// 圖片載入失敗的處理：圖示 → 換回預設小圖示；內容圖片 → 顯示提示文字
export function fixImgs(scope) {
  scope.querySelectorAll("img[data-icon]").forEach((im) => {
    const bad = () => {
      const w = document.createElement("span");
      w.innerHTML = ic(im.getAttribute("data-fb") || "tag");
      if (im.parentNode && w.firstChild) im.parentNode.replaceChild(w.firstChild, im);
    };
    if (im.complete && !im.naturalWidth && im.getAttribute("src")) bad(); else im.addEventListener("error", bad, { once: true });
  });
  scope.querySelectorAll("img[data-pic]").forEach((im) => {
    const bad = () => {
      const d = document.createElement("div");
      d.className = "picfail";
      d.textContent = im.getAttribute("data-msg") || im.getAttribute("data-v") || "圖片載入失敗";
      if (im.parentNode) im.parentNode.replaceChild(d, im);
    };
    if (im.complete && !im.naturalWidth && im.getAttribute("src")) bad(); else im.addEventListener("error", bad, { once: true });
  });
}
