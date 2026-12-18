// 全螢幕放大：單擊切換橫／直向、雙指縮放、右上角關閉
import { esc, ic, fixImgs } from "./util.js";

export function openViewer({ title = "", body = "", hint = "", extra = "" }) {
  const st = { scale: 1, rotated: false, dist: 0, multi: false };
  const o = document.createElement("div");
  o.className = "fs";
  o.innerHTML = `
    <button type="button" data-x class="fsx" aria-label="關閉">${ic("x")}</button>
    ${title ? `<div class="fst">${esc(title)}</div>` : ""}
    <div class="fscard" data-card>${body}</div>
    ${extra}
    <div class="fshint">${esc(hint)}</div>`;
  const card = o.querySelector("[data-card]");
  fixImgs(card);
  const apply = () => { card.style.webkitTransform = card.style.transform = `rotate(${st.rotated ? 90 : 0}deg) scale(${st.scale})`; };
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  card.addEventListener("touchstart", (e) => { st.multi = e.touches.length === 2; if (st.multi) st.dist = dist(e.touches); }, { passive: true });
  card.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && st.dist) {
      const n = dist(e.touches);
      st.scale = Math.min(Math.max(st.scale * (n / st.dist), 0.8), 3.5);
      st.dist = n; apply();
    }
  }, { passive: true });
  card.addEventListener("touchend", (e) => { if (e.touches.length < 2) st.dist = 0; });
  card.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!st.multi) { st.rotated = !st.rotated; apply(); }
    st.multi = false;
  });
  const close = () => { document.removeEventListener("keydown", onKey); o.remove(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  o.querySelector("[data-x]").addEventListener("click", close);
  o.addEventListener("click", (e) => { if (e.target === o) close(); });
  // 額外按鈕（例如線上點餐）點擊不要關閉
  o.querySelectorAll("[data-keep]").forEach((el) => el.addEventListener("click", (e) => e.stopPropagation()));
  document.body.appendChild(o);
  return o;
}
