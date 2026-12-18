// 圖卡（條碼包）：一張卡可有多筆內容 codes:[{label,value}]；舊資料只有 code 字串也相容
import { code39Svg, isCode39 } from "./code39.js";
import { esc, ic, safeImg, fixImgs, modal } from "./util.js";
import { openViewer } from "./viewer.js";

export const KINDS = {
  會員條碼: { icon: "id", hint: "會員／集點條碼（輸入條碼數字；英數字會畫成條碼，其他以文字顯示）", label: "會員條碼／號碼", ph: "" },
  電子發票載具: { icon: "mobile", hint: "手機載具條碼（Code 39，例如 /ABC1234）", label: "載具條碼", ph: "/ABC1234" },
  電子條碼: { icon: "barcode", hint: "一般條碼（英數字會畫成條碼，其他以文字顯示）", label: "條碼內容", ph: "" },
  電話號碼: { icon: "phone", hint: "電話號碼（以大字顯示）", label: "電話號碼", ph: "02-12345678" },
  電子郵件: { icon: "mail", hint: "電子郵件地址（以大字顯示）", label: "電子郵件", ph: "name@example.com" },
  車牌號碼: { icon: "car", hint: "車牌號碼（以大字顯示）", label: "車牌號碼", ph: "ABC-1234" },
  其他: { icon: "tag", hint: "其他內容（以文字顯示）", label: "內容", ph: "" },
};
const LEGACY_KIND = { 會員: "會員條碼", 載具: "電子發票載具", 條碼: "電子條碼", 車牌: "車牌號碼" };
const normKind = (k) => LEGACY_KIND[k] || (KINDS[k] ? k : "其他");
const MAX_CODES = 10;

const getCodes = (c) => (Array.isArray(c.codes) && c.codes.length ? c.codes : c.code ? [{ label: "", value: c.code }] : []);
const kindIcon = (k) => (KINDS[k.kind] ? KINDS[k.kind].icon : "image");
const iconHtml = (k) => {
  const u = safeImg(k.iconUrl);
  return u ? `<img data-icon data-fb="${kindIcon(k)}" src="${esc(u)}" alt="" referrerpolicy="no-referrer">` : ic(kindIcon(k));
};

// 依類型產生「可放大」的主視覺：車牌／電話／信箱＝大字；條碼＝Code 39（不能轉就顯示文字）；https 連結＝圖片
function codeBlock(c, item, big, multi, hasImg) {
  const label = item.label, value = item.value;
  const lbl = label ? `<div class="cb-label">${esc(label)}</div>` : "";
  const pick = (a, b, c2, d) => (big ? (multi ? a : b) : (multi ? c2 : d));
  let body;
  const u = safeImg(value);
  if (u) {
    body = `<img data-pic data-v="${esc(value)}" src="${esc(u)}" alt="${esc(c.name)}" referrerpolicy="no-referrer" class="cb-img" style="max-height:${pick("35vh", "50vh", "10rem", "14rem")}">`;
  } else if (c.kind === "車牌號碼") {
    body = `<div class="cb-plate" style="font-size:${pick("2.4rem", "3rem", "1.8rem", "2.25rem")}">${esc(value)}</div>`;
  } else if (c.kind === "電話號碼") {
    body = `<div class="cb-big" style="font-size:${pick("2.2rem", "2.8rem", "1.6rem", "2rem")}">${esc(value)}</div>`;
  } else if (c.kind === "電子郵件") {
    body = `<div class="cb-big cb-mail" style="font-size:${pick("1.6rem", "2rem", "1.2rem", "1.4rem")}">${esc(value)}</div>`;
  } else if (c.kind === "其他" || hasImg || !isCode39(value)) {
    body = `<div class="cb-text" style="font-size:${big ? "1.4rem" : "1.2rem"}">${esc(value)}</div>`;
  } else {
    body = code39Svg(value, pick(110, 160, 80, 110)) + `<div class="cb-text cb-under" style="font-size:${big ? "1.4rem" : "1.2rem"}">${esc(value)}</div>`;
  }
  return `<div class="cb">${lbl}${body}</div>`;
}

// only：null＝全部；"pic"＝只有舊資料圖片；數字＝只有第 n 筆。detail＝詳細頁（每筆各自是一顆可放大的按鈕）
function face(c, big, only, detail) {
  const codes = getCodes(c);
  const img = c.kind === "車牌號碼" ? "" : safeImg(c.imageUrl);
  const pic = img ? `<img src="${esc(img)}" alt="${esc(c.name)}" referrerpolicy="no-referrer" class="cb-img" style="max-height:${big ? "50vh" : "14rem"}">` : "";
  const multi = codes.length + (img ? 1 : 0) > 1;
  const wrap = (key, html) => (detail ? `<button type="button" data-full="${key}" class="cb-btn">${html}</button>` : html);
  const parts = [];
  if (pic && (only === null || only === "pic")) parts.push(wrap("pic", pic));
  codes.forEach((x, i) => {
    if (only === null || only === i) parts.push(wrap(i, codeBlock(c, x, big, codes.length > 1 && only === null, !!img)));
  });
  return `<div class="face-in ${multi && only === null ? "multi" : ""}">${parts.join("")}</div>`;
}

function openFull(c, only) {
  openViewer({ body: face(c, true, only, false), hint: "單擊切換橫／直向 ｜ 雙指可縮放" });
}

function openDetail(c) {
  const m = modal(`
    <div class="dsheet">
      <div class="dhead"><h2>${esc(c.name)}</h2><button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button></div>
      <div class="flat-face">${face(c, false, null, true)}</div>
      <p class="dhint">${ic("zoom")} 點擊任一內容可單獨放大</p>
    </div>`);
  fixImgs(m);
  m.addEventListener("click", (e) => {
    const f = e.target.closest("[data-full]");
    if (!f) return;
    const k = f.getAttribute("data-full");
    openFull(c, k === "pic" ? "pic" : Number(k));
  });
}

function openForm(c, api) {
  const d = c || { name: "", kind: "會員條碼", iconUrl: "", imageUrl: "" };
  const start = getCodes(d);
  const row = (x) => {
    const v = x || {};
    return `<div data-row class="crow">
      <input data-label class="fld lbl" value="${esc(v.label || "")}" maxlength="10" placeholder="備註" aria-label="備註（選填）">
      <input data-value class="fld" value="${esc(v.value || "")}" maxlength="500" aria-label="內容" autocapitalize="none" autocorrect="off" spellcheck="false">
      <button type="button" data-delrow class="ib" aria-label="刪除這筆">${ic("x")}</button>
    </div>`;
  };
  const m = modal(`
    <form class="fm" novalidate>
      <h3>${c ? "編輯" : "新增"}圖卡</h3>
      <label class="fl">名稱 *<input class="fld" name="name" value="${esc(d.name)}" maxlength="20"></label>
      <label class="fl">類型<select class="fld" name="kind">${Object.keys(KINDS).map((k) => `<option${k === d.kind ? " selected" : ""}>${k}</option>`).join("")}</select></label>
      <div class="fl">
        <div><span data-codelabel>內容</span>（可新增多個）</div>
        <p data-hint class="fh"></p>
        <div data-rows class="rows">${(start.length ? start : [{}]).map(row).join("")}</div>
        <button type="button" data-addrow class="addrow">${ic("plus")} 新增一筆內容</button>
      </div>
      <label class="fl">圖卡圖示連結（選填，https 圖片直接連結）<input class="fld" name="iconUrl" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(d.iconUrl)}" placeholder="https://.../icon.png"></label>
      ${d.imageUrl ? `<label class="fl">內容圖片連結（舊資料，可清空）<input class="fld" name="imageUrl" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(d.imageUrl)}"></label>` : ""}
      <p data-err class="err" role="alert" hidden></p>
      <div class="facts">
        <button type="submit" class="go">儲存</button>
        <button type="button" data-close class="bk">取消</button>
      </div>
    </form>`, "fmwrap");
  const f = m.querySelector("form");
  const rows = m.querySelector("[data-rows]");
  const sync = () => {
    const k = KINDS[f.elements.kind.value];
    m.querySelector("[data-hint]").textContent = k.hint + "；也可直接貼上 https 圖片連結，會顯示成圖片。";
    m.querySelector("[data-codelabel]").textContent = k.label;
    rows.querySelectorAll("[data-value]").forEach((i) => { i.placeholder = k.ph; });
    m.querySelector("[data-addrow]").hidden = rows.children.length >= MAX_CODES;
  };
  f.addEventListener("change", sync);
  sync();
  f.addEventListener("click", (e) => {
    if (e.target.closest("[data-addrow]") && rows.children.length < MAX_CODES) {
      rows.insertAdjacentHTML("beforeend", row());
      sync();
      rows.lastElementChild.querySelector("[data-value]").focus();
    }
    const del = e.target.closest("[data-delrow]");
    if (del) {
      const r = del.closest("[data-row]");
      if (rows.children.length > 1) r.remove();
      else r.querySelectorAll("input").forEach((i) => { i.value = ""; });
      sync();
    }
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = f.querySelector("[data-err]");
    const err = (t) => { errBox.textContent = t; errBox.hidden = false; };
    const codes = Array.prototype.slice.call(rows.querySelectorAll("[data-row]"))
      .map((r) => ({ label: r.querySelector("[data-label]").value.trim(), value: r.querySelector("[data-value]").value.trim() }))
      .filter((x) => x.value);
    const rec = {
      id: c ? c.id : "", name: f.elements.name.value.trim(), kind: f.elements.kind.value,
      code: codes.length ? codes[0].value : "", codes, iconUrl: f.elements.iconUrl.value.trim(),
      imageUrl: f.elements.imageUrl ? f.elements.imageUrl.value.trim() : (d.imageUrl || ""),
    };
    if (!rec.name) return err("請輸入名稱");
    if (!codes.length && !rec.imageUrl) return err("請至少輸入一筆內容");
    if (rec.iconUrl && !safeImg(rec.iconUrl)) return err("圖示連結需以 https:// 開頭");
    if (rec.imageUrl && !safeImg(rec.imageUrl)) return err("內容圖片連結需以 https:// 開頭");
    if (rec.kind === "電子發票載具" && codes.some((x) => !safeImg(x.value) && !isCode39(x.value))) return err("載具條碼只能包含英數字與 - . 空白 $ / + %，例如 /ABC1234");
    if (c && c.createdAt) rec.createdAt = c.createdAt;
    const btn = f.querySelector("[type=submit]");
    btn.disabled = true;
    try { await api.save(rec); m.close(); }
    catch (x) { btn.disabled = false; err(api.errText(x)); }
  });
  setTimeout(() => { if (!c) f.elements.name.focus(); }, 60);
}

export default {
  name: "cards",
  label: "圖卡",
  unit: "張",
  norm: (c) => Object.assign({}, c, { kind: normKind(c.kind) }),
  sub: (c) => c.kind,
  empty: "還沒有圖卡\n點右上角「管理」→「新增圖卡」",
  tile(k, p) {
    if (p.mode === "list") {
      return `<button type="button" data-open="${esc(k.id)}" class="tile row">
        <span class="ibox">${iconHtml(k)}</span>
        <span class="tx"><span class="nm">${esc(k.name)}</span><span class="kd">${esc(k.kind)}</span></span>
        ${ic("chev-r", "chev")}
      </button>`;
    }
    return `<button type="button" data-open="${esc(k.id)}" class="tile">
      <span class="ibox">${iconHtml(k)}</span>
      <span class="nm">${esc(k.name)}</span>
      <span class="kd">${esc(k.kind)}</span>
    </button>`;
  },
  open: (c) => openDetail(c),
  form: openForm,
};
