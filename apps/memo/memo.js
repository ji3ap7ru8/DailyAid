// 我的筆記：獨立應用程式頁。不需要綁定家庭 ID，也不一定要登入（登入後自動同步到自己的帳號）。
// iOS Safari 相容：不使用 ?. ?? .at() replaceAll 邏輯指派運算子；輸入框字級 16px 以上避免自動放大。
import { $, esc, ic, toast } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import { createStore } from "../../assets/store.js";

const MAX_MEMOS = 100;
const ALL = "全部";
const store = createStore({ name: "memos", prefix: "m" });
let memos = [], filter = ALL, query = "", dismissed = "", closeForm = null;

setupNav();

const pad = (n) => String(n).padStart(2, "0");
const fmt = (t) => { const d = new Date(t); return (d.getMonth() + 1) + "/" + d.getDate() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const usedCats = () => {
  const out = [];
  memos.forEach((m) => { if (m.category && m.category !== ALL && out.indexOf(m.category) < 0) out.push(m.category); });
  return out;
};
const visible = () => {
  const q = query.trim().toLowerCase();
  return memos
    .filter((m) => (filter === ALL || m.category === filter) && (!q || ((m.title || "") + (m.content || "")).toLowerCase().indexOf(q) >= 0))
    .sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || (b.updatedAt || 0) - (a.updatedAt || 0));
};

/* ---------------- 儲存狀態提示（只在需要注意時出現，按「了解」後同一則不再顯示） ---------------- */
const NOTES = {
  nologin: "尚未登入，筆記只存在這台裝置；回首頁登入後會自動同步到你的帳號。",
  denied: "雲端沒有寫入權限（Firestore 規則需允許 user_data），目前筆記只存在這台裝置。",
  error: "雲端連線失敗，目前筆記只存在這台裝置，連線恢復後會自動同步。",
};
function setNote() {
  const el = $("note"), text = NOTES[store.status()] || "";
  if (!text || dismissed === text) { el.hidden = true; return; }
  el.innerHTML = "<span>" + esc(text) + "</span><button type=\"button\" id=\"noteOk\">了解</button>";
  el.hidden = false;
  $("noteOk").onclick = () => { dismissed = text; el.hidden = true; };
}

/* ---------------- 主畫面 ---------------- */
function render() {
  if (filter !== ALL && usedCats().indexOf(filter) < 0) filter = ALL;
  const list = visible();
  $("tabs").innerHTML = [ALL].concat(usedCats()).map((c) =>
    "<button type=\"button\" class=\"tab" + (c === filter ? " on" : "") + "\" data-cat=\"" + esc(c) + "\">" + esc(c) + "</button>").join("");
  $("count").textContent = "共 " + memos.length + " 則";
  $("list").innerHTML = list.length ? list.map((m) =>
    "<button type=\"button\" class=\"mcard\" data-open=\"" + esc(m.id) + "\">" +
      "<div class=\"mhead\"><span class=\"badge\">" + ic("tag") + esc(m.category || ALL) + "</span>" +
      "<span class=\"mtime\">" + (m.pinned ? ic("pin", "fill") : "") + fmt(m.updatedAt || m.createdAt || Date.now()) + "</span></div>" +
      "<h3>" + esc(m.title) + "</h3>" +
      (m.content ? "<p>" + esc(m.content) + "</p>" : "") +
    "</button>").join("")
    : "<div class=\"empty\">" + (memos.length ? "找不到符合的記事" : "還沒有記事<br>按右上角「新增」寫下第一則") + "</div>";
}
function reload() { memos = store.list(); render(); }

/* ---------------- 新增／編輯 ---------------- */
function openForm(m) {
  if (closeForm) return;
  const d = m || { title: "", content: "", category: ALL, pinned: false };
  const cur = d.category || ALL;
  const cats = [ALL].concat(usedCats());
  if (cats.indexOf(cur) < 0) cats.push(cur);
  const chip = (c) => "<label class=\"pickwrap\"><input type=\"radio\" name=\"category\" value=\"" + esc(c) + "\" class=\"sr\"" + (c === cur ? " checked" : "") + "><span class=\"pick\">" + esc(c) + "</span></label>";
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.innerHTML =
    "<form class=\"paper\" novalidate>" +
      "<span class=\"tape\"></span>" +
      "<div class=\"prow\"><h2>" + (m ? "編輯記事" : "新增記事") + "</h2><button type=\"button\" class=\"xbtn\" data-close aria-label=\"關閉\">" + ic("x") + "</button></div>" +
      "<input class=\"lin ttl\" name=\"ttl\" maxlength=\"40\" value=\"" + esc(d.title) + "\" placeholder=\"標題（必填）\" aria-label=\"標題\" autocomplete=\"off\" enterkeyhint=\"next\">" +
      "<div class=\"plabel\">分類</div>" +
      "<div class=\"chips\" data-catpick>" + cats.map(chip).join("") + "</div>" +
      "<div class=\"newcat\"><input class=\"lin\" data-newcat maxlength=\"10\" placeholder=\"＋ 新增分類\" aria-label=\"新增分類\" autocomplete=\"off\" enterkeyhint=\"done\"><button type=\"button\" class=\"addcat\" data-addcat>加入</button></div>" +
      "<div class=\"plabel\">內容 <span style=\"font-weight:500;opacity:.7\">（選填）</span></div>" +
      "<textarea class=\"lin\" name=\"body\" rows=\"6\" maxlength=\"2000\" placeholder=\"想記些什麼…\" aria-label=\"內容\">" + esc(d.content) + "</textarea>" +
      "<label class=\"pinrow\"><input type=\"checkbox\" name=\"pinned\"" + (d.pinned ? " checked" : "") + ">" + ic("pin", "fill") + "置頂</label>" +
      "<p class=\"perr\" data-err hidden></p>" +
      "<div class=\"pact\">" + (m ? "<button type=\"button\" class=\"pdel\" data-del>" + ic("trash") + "<span>刪除</span></button>" : "") + "<button type=\"submit\" class=\"psave\">儲存</button></div>" +
    "</form>";
  $("layer").appendChild(ov);
  const f = ov.querySelector("form");
  const q = (s) => f.querySelector(s);
  const newcat = q("[data-newcat]");
  const picked = () => { const r = f.querySelector("input[name=\"category\"]:checked"); return r ? r.value : ALL; };
  const state = () => JSON.stringify([q("[name=\"ttl\"]").value, q("[name=\"body\"]").value, picked(), q("[name=\"pinned\"]").checked, newcat.value]);
  const initial = state();
  const teardown = () => { ov.remove(); closeForm = null; };
  closeForm = (force) => {
    if (!force && state() !== initial && !confirm("內容尚未儲存，確定要放棄嗎？")) return;
    teardown();
  };
  let downOnBack = false; // 在輸入框內拖曳選字、放開在遮罩上，不算點遮罩
  ov.addEventListener("pointerdown", (e) => { downOnBack = e.target === ov; });
  ov.addEventListener("click", (e) => { if (e.target === ov && downOnBack) closeForm(false); });
  q("[data-close]").onclick = () => closeForm(false);

  const addCat = () => {
    const name = newcat.value.trim().slice(0, 10);
    if (!name) return;
    let r = null;
    f.querySelectorAll("input[name=\"category\"]").forEach((x) => { if (x.value === name) r = x; });
    if (!r) {
      q("[data-catpick]").insertAdjacentHTML("beforeend", chip(name));
      f.querySelectorAll("input[name=\"category\"]").forEach((x) => { if (x.value === name) r = x; });
    }
    r.checked = true;
    newcat.value = "";
  };
  q("[data-addcat]").onclick = addCat;
  newcat.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addCat(); } };

  const del = q("[data-del]");
  if (del) del.onclick = () => {
    if (!del.classList.contains("sure")) {
      del.classList.add("sure");
      del.querySelector("span").textContent = "再按一次刪除";
      setTimeout(() => { if (document.body.contains(del)) { del.classList.remove("sure"); del.querySelector("span").textContent = "刪除"; } }, 3000);
      return;
    }
    store.remove(m.id);
    teardown();
    toast("已刪除");
  };

  f.onsubmit = (e) => {
    e.preventDefault();
    const err = q("[data-err]");
    const showErr = (t) => { err.textContent = t; err.hidden = false; };
    const title = q("[name=\"ttl\"]").value.trim();
    if (!title) return showErr("請輸入標題");
    if (!m && memos.length >= MAX_MEMOS) return showErr("最多 " + MAX_MEMOS + " 則，請先刪除舊的");
    if (newcat.value.trim()) addCat();
    const rec = { title: title, content: q("[name=\"body\"]").value.trim(), category: picked() || ALL, pinned: q("[name=\"pinned\"]").checked };
    if (m) { rec.id = m.id; rec.createdAt = m.createdAt; }
    store.save(rec);
    teardown();
  };
  q("[name=\"ttl\"]").focus();
}

/* ---------------- 事件 ---------------- */
store.onChange(reload);
store.onStatus(setNote);
$("addBtn").addEventListener("click", () => openForm(null));
$("search").addEventListener("input", (e) => { query = e.target.value; render(); });
$("main").addEventListener("click", (e) => {
  const c = e.target.closest("[data-cat]");
  if (c) { filter = c.dataset.cat; render(); return; }
  const o = e.target.closest("[data-open]");
  if (o) { const id = o.dataset.open; openForm(memos.filter((x) => x.id === id)[0] || null); }
});
reload();
setNote();
