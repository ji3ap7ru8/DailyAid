// 菜單：一張卡 = 名稱 + 圖示（選填）+ 菜單圖片（選填）+ 線上點餐連結（選填）；圖片與點餐連結至少一個
import { esc, ic, safeImg, fixImgs, modal } from "./util.js";
import { openViewer } from "./viewer.js";

const iconHtml = (m) => {
  const u = safeImg(m.iconUrl);
  return u ? `<img data-icon data-fb="utensils" src="${esc(u)}" alt="" referrerpolicy="no-referrer">` : ic("utensils");
};
const tags = (m) => (safeImg(m.imageUrl) ? ic("img") : "") + (safeImg(m.orderUrl) ? ic("bag") : "");
const kindOf = (m) => [safeImg(m.imageUrl) ? "菜單圖片" : "", safeImg(m.orderUrl) ? "線上點餐" : ""].filter(Boolean).join("・") || "僅名稱";

function open(m) {
  const img = safeImg(m.imageUrl), ord = safeImg(m.orderUrl);
  if (!img && ord) { window.open(ord, "_blank", "noopener,noreferrer"); return; } // 只有點餐連結：直接開啟（需在點擊當下呼叫，iOS 才不會被擋）
  const body = img
    ? `<img data-pic data-msg="圖片載入失敗，請確認連結是圖片的直接連結" src="${esc(img)}" alt="${esc(m.name)}" referrerpolicy="no-referrer" class="cb-img" style="max-height:75vh">`
    : '<div class="picfail">這份菜單沒有圖片，請用下方按鈕線上點餐</div>';
  const extra = ord ? `<a data-keep class="order" href="${esc(ord)}" target="_blank" rel="noopener noreferrer">${ic("bag")} 線上點餐</a>` : "";
  openViewer({ title: m.name, body, extra, hint: img ? "單擊切換橫／直向 ｜ 雙指可縮放" : "點空白處關閉" });
}

function openForm(m, api) {
  const d = m || { name: "", iconUrl: "", imageUrl: "", orderUrl: "" };
  const url = (name, label, ph, v) => `<label class="fl">${label}<input class="fld" name="${name}" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(v || "")}" placeholder="${ph}"></label>`;
  const w = modal(`
    <form class="fm" novalidate>
      <h3>${m ? "編輯" : "新增"}菜單</h3>
      <label class="fl">名稱 *<input class="fld" name="name" value="${esc(d.name)}" maxlength="20"></label>
      ${url("iconUrl", "圖示連結（選填，https 圖片直接連結）", "https://.../icon.png", d.iconUrl)}
      ${url("imageUrl", "菜單圖片連結（選填，https 圖片直接連結）", "https://.../menu.jpg", d.imageUrl)}
      ${url("orderUrl", "線上點餐連結（選填，https 網址）", "https://.../order", d.orderUrl)}
      <p class="fh">菜單圖片與線上點餐連結至少填一個。</p>
      <p data-err class="err" role="alert" hidden></p>
      <div class="facts">
        <button type="submit" class="go">儲存</button>
        <button type="button" data-close class="bk">取消</button>
      </div>
    </form>`, "fmwrap");
  const f = w.querySelector("form");
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = f.querySelector("[data-err]");
    const err = (t) => { errBox.textContent = t; errBox.hidden = false; };
    const el = f.elements;
    const rec = { id: m ? m.id : "", name: el.name.value.trim(), iconUrl: el.iconUrl.value.trim(), imageUrl: el.imageUrl.value.trim(), orderUrl: el.orderUrl.value.trim() };
    if (!rec.name) return err("請輸入名稱");
    if (!rec.imageUrl && !rec.orderUrl) return err("菜單圖片連結與線上點餐連結至少填一個");
    if (rec.imageUrl && !safeImg(rec.imageUrl)) return err("菜單圖片連結需以 https:// 開頭");
    if (rec.orderUrl && !safeImg(rec.orderUrl)) return err("線上點餐連結需以 https:// 開頭");
    if (rec.iconUrl && !safeImg(rec.iconUrl)) return err("圖示連結需以 https:// 開頭");
    if (m && m.createdAt) rec.createdAt = m.createdAt;
    const btn = f.querySelector("[type=submit]");
    btn.disabled = true;
    try { await api.save(rec); w.close(); }
    catch (x) { btn.disabled = false; err(api.errText(x)); }
  });
  setTimeout(() => { if (!m) f.elements.name.focus(); }, 60);
}

export default {
  name: "menus",
  label: "菜單",
  unit: "份",
  norm: (m) => m,
  sub: kindOf,
  empty: "還沒有菜單\n點右上角「管理」→「新增菜單」",
  tile(m, p) {
    const plate = `<span class="plate">${iconHtml(m)}</span>`;
    if (p.mode === "list") {
      return `<button type="button" data-open="${esc(m.id)}" class="tile menu row">
        ${plate}
        <span class="tx"><span class="nm">${esc(m.name)}</span><span class="tags">${tags(m)}</span></span>
        ${ic("chev-r", "chev")}
      </button>`;
    }
    return `<button type="button" data-open="${esc(m.id)}" class="tile menu">
      ${plate}
      <span class="nm">${esc(m.name)}</span>
      <span class="rule"></span>
      <span class="tags">${tags(m)}</span>
    </button>`;
  },
  open,
  form: openForm,
};
