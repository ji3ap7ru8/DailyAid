import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand } from "../../assets/apps.js";
import { sendLineMessages, openSendDialog, closeSendDialog, parseLineCfg } from "../linepush/send.js";
const LOADING = '<div class="hud-load in"><span class="ios-spin" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span class="hud-txt">載入中…</span></div>'; // 載入中：iOS 風格轉圈圈＋文字

// 公告欄：資料存在 families/{家庭ID}/notices/{公告ID}，只有已加入該家庭的成員能讀寫；筆數沒有上限。
const $ = (id) => document.getElementById(id);
const esc = (s = "") => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (n, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
const stamp = (d, t, fb) => new Date(`${d}T${t || fb}`);
const ymd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hm = (d = new Date()) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const expired = (n) => n.expireDate && new Date() > stamp(n.expireDate, n.expireTime, "23:59");

const TAGS = ["緊急", "重要", "一般", "其他"];
const TAG_COLOR = { 一般: "green", 重要: "yellow", 緊急: "red", 其他: "blue" };
const PALETTE = {
  red: { bg: "#fee2e2", text: "#7f1d1d", border: "#fca5a5" },
  yellow: { bg: "#fef9c3", text: "#713f12", border: "#fde047" },
  green: { bg: "#dcfce7", text: "#14532d", border: "#86efac" },
  blue: { bg: "#dbeafe", text: "#1e3a8a", border: "#93c5fd" },
  gray: { bg: "#f3f4f6", text: "#111827", border: "#d1d5db" },
  expired: { bg: "#e5e7eb", text: "#4b5563", border: "#9ca3af" },
};
const SORTS = [["pinned", "置頂優先"], ["date", "最新發布"], ["expire", "即將截止"]];
const style = (n) => { const c = expired(n) ? PALETTE.expired : PALETTE[n.color] || PALETTE.gray; return `background:${c.bg};color:${c.text};border-color:${c.border}`; };

let famId = "", AU = null, F = null, db = null, auth = null, col = null, unsub = null;
let notes = [], loaded = false, sortBy = "pinned", nick = "", uid = "", formClose = null;
let cfg = { relayUrl: "", botToken: "", targets: [] }, cfgErr = "", unsubCfg = null; // 家庭設定 > LINE Notify（發送便利貼用）

function toast(msg, ms = 2500) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms);
}
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已更新（公告欄）。" : (e && e.message) || "儲存失敗，請稍後再試");

function sorted() {
  const pub = (n) => stamp(n.publishDate, n.publishTime, "00:00");
  const exp = (n) => (!n.expireDate ? 4102444800000 : stamp(n.expireDate, n.expireTime, "23:59").getTime());
  return [...notes].sort((a, b) => {
    const ea = expired(a), eb = expired(b);
    if (ea !== eb) return ea ? 1 : -1; // 過期一律沉底
    const byDate = pub(b) - pub(a);
    if (ea) return byDate;
    if (sortBy === "pinned") return (!!b.isPinned - !!a.isPinned) || byDate;
    if (sortBy === "expire") return exp(a) - exp(b);
    return byDate;
  });
}

/* ---------------- 主畫面 ---------------- */
function render() {
  $("count").textContent = `${notes.length} 張`;
  document.querySelectorAll("[data-sort]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.sort === sortBy));
  const list = sorted();
  $("grid").innerHTML = list.length
    ? list.map((n, i) => `
      <button type="button" data-open="${esc(n.id)}" class="note" style="${style(n)};transform:rotate(${[-1, 1, -2, 2][i % 4]}deg)">
        <div>
          <div class="hd"><span class="tag">${esc(n.tag)}</span>${expired(n) ? '<span class="flag">已過期</span>' : n.isPinned ? ic("pin", "fill red") : ""}</div>
          <h3>${esc(n.title)}</h3>
          <p>${esc(n.content)}</p>
        </div>
        <div class="ft"><span>${ic("user")} ${esc(n.author)}</span><span>${esc((n.publishDate || "").slice(5))}</span></div>
      </button>`).join("")
    : `<div class="empty">${loaded ? "目前沒有公告，按右上角「管理」新增" : LOADING}</div>`;
}
function refreshViews() {
  render();
  if ($("layer").querySelector("[data-manage]")) openManage();
}

const modal = (inner, cls = "") => {
  const m = document.createElement("div");
  m.className = "modal";
  m.innerHTML = `<div class="wrap">${inner}</div>`;
  m.addEventListener("click", (e) => e.target === m && m.remove());
  $("layer").appendChild(m);
  return m;
};

function openDetail(id) {
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  const link = safeUrl(n.link);
  const m = modal(`
    <div class="sheet" style="${style(n)};transform:rotate(-1deg)">
      <button type="button" data-send class="x snd" aria-label="發送到 LINE">${ic("send")}</button>
      <button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button>
      <div class="tags"><span class="tag">${esc(n.tag)}</span>${expired(n) ? '<span class="flag">已過期</span>' : n.isPinned ? `<span class="red" style="font-weight:900;font-size:14px">${ic("pin", "fill")} 已置頂</span>` : ""}</div>
      <h2>${esc(n.title)}</h2>
      ${n.content ? `<div class="ruled">${esc(n.content)}</div>` : ""}
      ${link ? `<a class="linkbtn" href="${esc(link)}" target="_blank" rel="noopener">${ic("link")} 開啟附加連結</a>` : ""}
      <div class="meta">
        <div class="l"><div>${ic("cal")} ${esc(n.publishDate)} ${esc(n.publishTime)}</div>${n.expireDate ? `<div>${ic("clock")} 截止 ${esc(n.expireDate)} ${esc(n.expireTime)}</div>` : ""}</div>
        <span class="au">${ic("user")} ${esc(n.author)}</span>
      </div>
    </div>`);
  m.querySelector("[data-close]").onclick = () => m.remove();
  m.querySelector("[data-send]").onclick = () => {
    if (cfgErr) return toast(cfgErr, 4500);
    openSendDialog({
      title: "發送便利貼",
      subtitle: n.title || "家庭公告",
      confirmText: `確定要發送「${n.title || "這張便利貼"}」嗎？`,
      targets: cfg.targets,
      buildMessages: () => [buildNoteFlex(notes.find((x) => x.id === id) || n)], // 按下「確定發送」當下才組訊息，內容一定是最新的
      send: (ids, messages) => sendLineMessages(cfg, ids, messages),
      onDone: (c) => toast(`已發送給 ${c} 位`),
    });
  };
}

// ---------- 發送便利貼到 LINE（與畫面上的便利貼相同，不含發送／關閉按鈕）----------
const cut = (v, max) => { const t = String(v == null ? "" : v); return t.length > max ? t.slice(0, max - 1) + "…" : t; };
function buildNoteFlex(n) {
  const c = expired(n) ? PALETTE.expired : PALETTE[n.color] || PALETTE.gray;
  const link = safeUrl(n.link);
  const lines = String(n.content || "").split("\n").slice(0, 40);

  const tagBox = { type: "box", layout: "vertical", flex: 0, borderWidth: "2px", borderColor: c.text, cornerRadius: "4px", paddingStart: "8px", paddingEnd: "8px", paddingTop: "1px", paddingBottom: "1px",
    contents: [{ type: "text", text: cut(n.tag, 8), size: "sm", weight: "bold", color: c.text }] };
  const flag = expired(n)
    ? { type: "text", text: "已過期", size: "xs", weight: "bold", color: "#6b7280", flex: 0, gravity: "center" }
    : n.isPinned ? { type: "text", text: "📌 已置頂", size: "sm", weight: "bold", color: "#dc2626", flex: 0, gravity: "center" } : null;

  const body = [
    { type: "box", layout: "horizontal", spacing: "md", alignItems: "center", contents: flag ? [tagBox, flag] : [tagBox] },
    { type: "text", text: cut(n.title || "（無標題）", 100), size: "xl", weight: "bold", color: c.text, wrap: true, margin: "md" },
  ];
  if (n.content) {
    body.push({ type: "box", layout: "vertical", margin: "md",
      contents: lines.flatMap((ln, i) => [
        { type: "text", text: ln.trim() ? ln : " ", size: "md", weight: "bold", color: c.text, wrap: true, margin: i ? "sm" : "none" },
        { type: "separator", margin: "sm", color: "#00000024" },
      ]) });
  }
  if (link) body.push({ type: "text", text: "🔗 開啟附加連結", size: "sm", weight: "bold", color: "#1d4ed8", margin: "lg", action: { type: "uri", label: "開啟連結", uri: cut(link, 1000) } });

  body.push({ type: "separator", margin: "lg", color: "#00000033" });
  body.push({ type: "box", layout: "horizontal", margin: "md", alignItems: "flex-end",
    contents: [
      { type: "box", layout: "vertical", flex: 1, spacing: "xs", contents: [
        { type: "text", text: `📅 ${n.publishDate || ""} ${n.publishTime || ""}`.trim(), size: "xs", weight: "bold", color: c.text, wrap: true },
        { type: "text", text: `🕒 ${!n.expireDate ? "永久顯示" : `截止 ${n.expireDate || ""} ${n.expireTime || ""}`.trim()}`, size: "xs", weight: "bold", color: c.text, wrap: true },
      ] },
      { type: "text", text: `👤 ${n.author || ""}`, size: "lg", weight: "bold", color: c.text, align: "end", flex: 0, gravity: "bottom" },
    ] });

  return {
    type: "flex",
    altText: cut(`家庭公告：${n.title || n.content || "便利貼"}（${n.author || ""}）`, 380),
    contents: {
      type: "bubble", size: "mega",
      body: { type: "box", layout: "vertical", paddingAll: "0px", backgroundColor: c.bg,
        contents: [
          { type: "box", layout: "vertical", height: "10px", backgroundColor: c.border, contents: [] },
          { type: "box", layout: "vertical", paddingAll: "18px", contents: body },
        ] },
    },
  };
}

/* ---------------- 管理：新增 / 編輯 / 刪除 ---------------- */
function openManage() {
  $("layer").querySelectorAll("[data-manage]").forEach((x) => x.remove());
  const list = sorted().filter((n) => n.authorUid === uid); // 只看得到、改得了自己發布的
  const m = modal(`
    <div class="sheet mg" style="border-color:#f59e0b">
      <div class="head">
        <h3>${ic("pin", "fill")} 管理公告 <b>${list.length} 張</b></h3>
        <button type="button" data-close class="x" aria-label="關閉">${ic("x")}</button>
      </div>
      <button type="button" data-new class="newbtn">${ic("plus")} 新增便利貼</button>
      ${list.length ? list.map((n, i) => `
        <div class="mrow" style="${style(n)};transform:rotate(${[-0.8, 0.8, -0.4, 0.5][i % 4]}deg)">
          <div class="tx">
            <div><span class="tag">${esc(n.tag)}</span>${expired(n) ? '<span class="flag">已過期</span>' : n.isPinned ? ic("pin", "fill red") : ""}</div>
            <div class="tt">${esc(n.title || n.content || "（無標題）")}</div>
            <div class="by">${ic("user")} ${esc(n.author)}・${esc((n.publishDate || "").slice(5))}</div>
          </div>
          <button type="button" class="ib ed" data-edit="${esc(n.id)}" aria-label="編輯">${ic("pen")}</button>
          <button type="button" class="ib del" data-del="${esc(n.id)}" aria-label="刪除">${ic("trash")}</button>
        </div>`).join("") : '<p class="none">你還沒有發布任何便利貼</p>'}
    </div>`);
  m.dataset.manage = "";
  m.querySelector("[data-close]").onclick = () => m.remove();
  m.querySelector("[data-new]").onclick = () => { m.remove(); openForm(); };
  m.addEventListener("click", async (e) => {
    const ed = e.target.closest("[data-edit]");
    if (ed) { const n = notes.find((x) => x.id === ed.dataset.edit); if (n && n.authorUid === uid) { m.remove(); openForm(n); } return; }
    const del = e.target.closest("[data-del]");
    if (!del) return;
    if (!del.dataset.sure) { // 3 秒內再按一次才刪除
      del.dataset.sure = "1"; del.classList.add("sure");
      setTimeout(() => { delete del.dataset.sure; del.classList.remove("sure"); }, 3000);
      return;
    }
    del.disabled = true;
    try { await F.deleteDoc(F.doc(col, del.dataset.del)); } catch (err) { del.disabled = false; toast(errText(err)); }
  });
}

/* ---------------- 新增 / 編輯表單（三頁） ---------------- */
function openForm(n = null) {
  if (formClose) formClose(true);
  const d = n || { tag: "一般", isPinned: false, title: "", content: "", link: "", status: "綁定期限",
    publishDate: ymd(), publishTime: hm(), expireDate: ymd(new Date(Date.now() + 864e5)), expireTime: hm() };
  const author = (n && n.author) || nick;
  const st = { tag: d.tag, isPinned: !!d.isPinned };

  const opt = (kind, v) => `<button type="button" role="radio" class="opt" data-opt="${kind}" data-v="${esc(v)}">${ic("check")}<span>${esc(v)}</span></button>`;
  const ov = document.createElement("div");
  ov.className = "ov hide";
  ov.innerHTML = `
    <div class="dlg" role="dialog" aria-modal="true" aria-label="${n ? "編輯" : "新增"}便利貼" tabindex="-1">
      <div class="band" data-band>
        <h2>${ic(n ? "edit" : "note")} ${n ? "編輯" : "新增"}便利貼</h2>
        <button type="button" data-x class="x" aria-label="關閉">${ic("x")}</button>
      </div>
      <form novalidate>
        <div class="steps">${["標籤與發布人", "標題與內容", "顯示時間"].map((t, i) => `<div data-step="${i}"><i></i>${i + 1}. ${t}</div>`).join("")}</div>
        <div class="pages">
          <div class="pg on" data-page="0">
            <section class="sec"><h4>${ic("note")} 標籤</h4><div role="radiogroup" aria-label="標籤" class="tagpick">${TAGS.map((t) => opt("tag", t)).join("")}</div></section>
            <section class="sec"><div class="pinrow"><div><b>置頂</b><small>僅「重要／緊急」可使用</small></div>
              <button type="button" role="switch" class="sw" data-pin aria-label="置頂"><i></i></button></div></section>
            <section class="sec"><h4>${ic("user")} 發布人</h4><div class="who">${esc(author)}</div></section>
          </div>
          <div class="pg fill" data-page="1">
            <label><span class="sub"><span>標題</span><span data-cnt="title"></span></span><input class="fld" name="title" value="${esc(d.title)}" maxlength="30" placeholder="例如：週六回阿嬤家"></label>
            <label class="grow"><span class="sub"><span>內容</span><span data-cnt="content"></span></span><textarea class="fld" name="content" maxlength="300" placeholder="想跟家人說的話…">${esc(d.content)}</textarea></label>
            <label><span class="sub"><span>附加連結（選填）</span></span><span class="lnk">${ic("link")}<input class="fld" name="link" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(d.link)}" placeholder="https://..."></span></label>
          </div>
          <div class="pg" data-page="2">
            <section class="sec"><h4>${ic("clock")} 顯示時間</h4>
              <div class="g2">
                <label><span>發布日期</span><input class="fld" type="date" name="publishDate" value="${esc(d.publishDate)}"></label>
                <label><span>發布時間</span><input class="fld" type="time" name="publishTime" value="${esc(d.publishTime)}"></label>
              </div>
              <div class="exp">
                <div class="g2">
                  <label><span>截止日期</span><input class="fld" type="date" name="expireDate" value="${esc(d.expireDate)}"></label>
                  <label><span>截止時間</span><input class="fld" type="time" name="expireTime" value="${esc(d.expireTime)}"></label>
                </div>
                <div class="quick" role="group" aria-label="快速設定截止時間"><span>快速設定</span>
                  ${[["d1", "隔天"], ["d3", "3 天後"], ["d7", "1 週後"], ["m1", "1 個月後"]].map(([k, t]) => `<button type="button" data-quick="${k}">${t}</button>`).join("")}
                </div>
              </div>
            </section>
          </div>
        </div>
        <div class="foot">
          <p class="err" data-err role="alert" hidden></p>
          <div class="acts">
            <button type="button" class="bk" data-back>${ic("chev-l")}<span data-back-t>取消</span></button>
            <button type="submit" class="go"><span data-next-t>下一頁</span><svg class="ic" data-next-ic><use href="#i-chev-r"/></svg></button>
          </div>
        </div>
      </form>
    </div>`;
  $("layer").appendChild(ov);

  const dlg = ov.querySelector(".dlg"), band = ov.querySelector("[data-band]"), f = ov.querySelector("form");
  const el = (k) => f.elements[k];
  const errBox = f.querySelector("[data-err]"), pinBtn = f.querySelector("[data-pin]");
  const showErr = (t) => { errBox.textContent = t; errBox.hidden = false; };
  const hideErr = () => { errBox.hidden = true; };
  let page = 0;
  const LAST = 2;

  const paint = () => {
    const pinOk = ["重要", "緊急"].includes(st.tag);
    if (!pinOk) st.isPinned = false;
    const c = PALETTE[TAG_COLOR[st.tag]] || PALETTE.gray;
    band.style.cssText = `background:${c.bg};color:${c.text};border-color:${c.border}`;
    f.querySelectorAll("[data-opt]").forEach((b) => {
      const kind = b.dataset.opt, on = st[kind] === b.dataset.v;
      b.setAttribute("aria-checked", on);
      if (kind === "tag") {
        const t = PALETTE[TAG_COLOR[b.dataset.v]];
        b.style.cssText = on ? `background:${t.bg};color:${t.text};border-color:${t.text}` : "";
        b.querySelector(".ic").style.display = on ? "" : "none";
      }
    });
    pinBtn.disabled = !pinOk;
    pinBtn.setAttribute("aria-checked", st.isPinned);
    ["title", "content"].forEach((k) => { f.querySelector(`[data-cnt=${k}]`).textContent = `${el(k).value.length} / ${el(k).maxLength}`; });
    f.querySelectorAll("[data-page]").forEach((p) => p.classList.toggle("on", +p.dataset.page === page));
    f.querySelectorAll("[data-step]").forEach((x) => { const i = +x.dataset.step; x.classList.toggle("on", i === page); x.classList.toggle("done", i < page); });
    f.querySelector("[data-back-t]").textContent = page === 0 ? "取消" : "上一頁";
    f.querySelector("[data-back] .ic").style.display = page === 0 ? "none" : "";
    f.querySelector("[data-next-t]").textContent = page === LAST ? (n ? "儲存變更" : "發布便利貼") : "下一頁";
    f.querySelector("[data-next-ic] use").setAttribute("href", page === LAST ? "#i-check" : "#i-chev-r");
  };
  const goPage = (i) => {
    page = i; hideErr(); paint();
    if (i === 1) setTimeout(() => el("title").focus({ preventScroll: true }), 50);
  };
  const checkPage = (i) => {
    if (i === 1) {
      if (!el("title").value.trim() && !el("content").value.trim()) return "標題或內容至少填一項";
      if (el("link").value && !safeUrl(el("link").value.trim())) return "連結需以 http:// 或 https:// 開頭";
    }
    if (i === 2) {
      if (!el("publishDate").value) return "請選擇發布日期";
      if (!el("expireDate").value) return "請選擇截止日期";
      if (stamp(el("expireDate").value, el("expireTime").value, "23:59") <= stamp(el("publishDate").value, el("publishTime").value, "00:00")) return "截止時間必須晚於發布時間";
    }
    return "";
  };
  const snapshot = () => JSON.stringify([st, ...[...new FormData(f)]]);

  f.addEventListener("click", (e) => {
    const b = e.target.closest("[data-opt]");
    if (b) { st[b.dataset.opt] = b.dataset.v; hideErr(); paint(); return; }
    if (e.target.closest("[data-pin]")) { if (!pinBtn.disabled) { st.isPinned = !st.isPinned; paint(); } return; }
    const q = e.target.closest("[data-quick]");
    if (q) { // 以「發布日期時間」為基準往後推
      const base = stamp(el("publishDate").value || ymd(), el("publishTime").value, "00:00");
      const num = +q.dataset.quick.slice(1);
      if (q.dataset.quick[0] === "d") base.setDate(base.getDate() + num); else base.setMonth(base.getMonth() + num);
      el("expireDate").value = ymd(base); el("expireTime").value = hm(base); hideErr();
    }
  });
  f.addEventListener("input", () => { hideErr(); paint(); });
  paint();
  const initial = snapshot();

  const prevFocus = document.activeElement;
  const teardown = () => { formClose = null; ov.classList.add("hide"); setTimeout(() => ov.remove(), 220); if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); };
  const close = (force = false) => {
    if (!force && snapshot() !== initial && !confirm("內容尚未儲存，確定要放棄嗎？")) return false;
    teardown(); return true;
  };
  formClose = close;
  ov.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  let downOnBack = false; // 在輸入框內拖曳選字、放開在遮罩上，不算點遮罩
  ov.addEventListener("pointerdown", (e) => { downOnBack = e.target === ov; });
  ov.addEventListener("click", (e) => { if (e.target === ov && downOnBack) close(); });
  ov.querySelector("[data-x]").onclick = () => close();
  ov.querySelector("[data-back]").onclick = () => (page === 0 ? close() : goPage(page - 1));
  void ov.offsetHeight;
  ov.classList.remove("hide");
  dlg.focus({ preventScroll: true });

  f.onsubmit = async (e) => {
    e.preventDefault();
    const bad = checkPage(page);
    if (bad) return showErr(bad);
    if (page < LAST) return goPage(page + 1); // Enter 也是下一頁，不會提早送出
    for (let i = 1; i < LAST; i++) { const m = checkPage(i); if (m) { goPage(i); return showErr(m); } }
    const id = (n && n.id) || F.doc(col).id;
    const rec = {
      id, tag: st.tag, color: TAG_COLOR[st.tag], isPinned: st.isPinned,
      author, authorUid: (n && n.authorUid) || uid,
      title: el("title").value.trim(), content: el("content").value.trim(), link: el("link").value.trim(),
      status: "綁定期限", publishDate: el("publishDate").value, publishTime: el("publishTime").value,
      expireDate: el("expireDate").value, expireTime: el("expireTime").value,
      createdAt: (n && n.createdAt) || Date.now(),
    };
    const btn = f.querySelector("[type=submit]");
    btn.disabled = true;
    try { await F.setDoc(F.doc(col, id), rec); close(true); }
    catch (err) { btn.disabled = false; showErr(errText(err)); }
  };
}


/* ---------------- 左側欄（電腦版顯示）：展開所有應用程式，點擊即切換 ---------------- */
const root = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root).pathname === location.pathname).map(({ name, icon, url }) => {
  const href = new URL(url, root), here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(icon, root).href)}" alt="" width="28" height="28">${esc(name)}</a></li>`;
}).join("");
// 左側欄「應用程式」與「帳號」：點哪個就展開哪個；把展開中的收合時，另一個自動展開
const SECS = [["secApps", "sideList"], ["secAcct", "sideAcct"]];
const setSection = (openId) => SECS.forEach(([btn, box]) => {
  const on = btn === openId;
  $(btn).setAttribute("aria-expanded", on);
  $(btn).classList.toggle("on", on);
  $(box).hidden = !on;
});
SECS.forEach(([btn], i) => $(btn).addEventListener("click", () => {
  const isOpen = $(btn).getAttribute("aria-expanded") === "true";
  const next = isOpen ? SECS[1 - i][0] : btn;
  setSection(next);
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err)); }
});

/* ---------------- 啟動 ---------------- */
function showState(msg, action = "") {
  $("board").hidden = true; $("manageBtn").hidden = true;
  $("state").hidden = false;
  $("state").innerHTML = `${esc(msg)}${action}`;
}

async function boot() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const [{ initializeApp }, A, Fs] = await Promise.all(["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
  F = Fs; AU = A;
  const app = initializeApp(firebaseConfig);
  auth = A.getAuth(app); db = F.getFirestore(app);

  const user = await new Promise((res) => { const off = A.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { location.replace("../../"); return; } // 回主頁登入
  uid = user.uid;

  const snap = await F.getDoc(F.doc(db, "users", uid));
  const prof = snap.data() || {};
  const mail = user.email || "";
  nick = user.displayName || prof.displayName || (user.email || "").split("@")[0] || "家人";
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  const fid = famId = prof.familyId || "";
  if (!fid) {
    showState("公告欄只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }

  col = F.collection(db, "families", fid, "notices");
  // 家庭設定 > LINE Notify（中繼站 URL、Bot Token、接收對象）：即時同步，發送便利貼時使用
  unsubCfg = F.onSnapshot(F.doc(db, "families", fid, "settings", "lineNotify"), (s2) => { cfg = parseLineCfg(s2.data()); cfgErr = ""; },
    (err) => { cfgErr = err && err.code === "permission-denied" ? "沒有權限，請確認 Firestore 規則已開放 families/{家庭ID}/settings。" : "LINE Notify 設定讀取失敗，請稍後再試。"; });
  $("state").hidden = true; $("board").hidden = false; $("manageBtn").hidden = false;
  document.querySelector(".sorts").innerHTML = SORTS.map(([v, t]) => `<button type="button" data-sort="${v}" aria-pressed="false">${t}</button>`).join("");
  render();
  unsub = F.onSnapshot(col, (s) => {
    notes = s.docs.map((x) => ({ ...x.data(), id: x.id }));
    loaded = true; refreshViews();
  }, (err) => { loaded = true; render(); toast(errText(err), 4000); });
}

$("manageBtn").addEventListener("click", () => openManage());
$("main").addEventListener("click", (e) => {
  const sb = e.target.closest("[data-sort]");
  if (sb) { sortBy = sb.dataset.sort; render(); return; }
  const b = e.target.closest("[data-open]");
  if (b) openDetail(b.dataset.open);
});
window.addEventListener("pagehide", () => { if (unsub) unsub(); if (unsubCfg) unsubCfg(); closeSendDialog(); });
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache），即時監聽已在 pagehide 中斷：還原時重新載入才會繼續同步
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
// 輸入時鍵盤會蓋住下半部：聚焦後把欄位捲到可見範圍
document.addEventListener("focusin", (e) => {
  const t = e.target;
  if (t && t.matches && t.matches(".fld")) setTimeout(() => { if (t.isConnected) t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 320);
});

Promise.race([boot(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10000))])
  .catch((err) => {
    console.error(err);
    if (!col) showState("無法連線，請檢查網路後重新整理。", '<br><a href="../../">回到首頁</a>');
  });
