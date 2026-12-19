// 工具頁共用小函式（iOS Safari 相容：不使用 replaceAll / at() / ?. / ?? / 邏輯指派運算子）
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const ic = (n, cls) => `<svg class="ic ${cls || ""}" aria-hidden="true"><use href="#i-${n}"/></svg>`;

export function toast(msg, ms) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), ms || 1600);
}

// 通知分頁列更新（計時中的小標示）
export const changed = () => document.dispatchEvent(new CustomEvent("tools:change"));

export function load(key) {
  try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v && typeof v === "object" ? v : null; } catch (e) { return null; }
}
export function save(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 無痕模式存不了就算了 */ }
}
