// 記帳本：獨立應用程式頁。不需要綁定家庭 ID，也不一定要登入（登入後自動同步到自己的帳號）。
// 金額一律以「分」整數運算避免浮點誤差。
// iOS Safari 相容：不使用 ?. ?? .at() replaceAll 邏輯指派運算子；輸入框字級 16px 以上避免自動放大。
import { $, esc, ic, toast } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import { createStore } from "../../assets/store.js";

const EXPENSE_CATS = [
  { name: "餐飲", icon: "utensils", color: "#f97316" },
  { name: "交通", icon: "bus", color: "#0ea5e9" },
  { name: "購物", icon: "bag", color: "#ec4899" },
  { name: "居家", icon: "house", color: "#84cc16" },
  { name: "醫療", icon: "medical", color: "#ef4444" },
  { name: "娛樂", icon: "game", color: "#8b5cf6" },
  { name: "教育", icon: "book", color: "#14b8a6" },
  { name: "其他", icon: "more", color: "#64748b" },
];
const INCOME_CATS = [
  { name: "薪資", icon: "briefcase", color: "#16a34a" },
  { name: "獎金", icon: "gift", color: "#eab308" },
  { name: "紅包", icon: "envelope", color: "#dc2626" },
  { name: "其他", icon: "more", color: "#64748b" },
];
const catsOf = (type) => (type === "income" ? INCOME_CATS : EXPENSE_CATS);
const catInfo = (type, name) => { const l = catsOf(type); return l.filter((c) => c.name === name)[0] || l[l.length - 1]; };

const p2 = (n) => String(n).padStart(2, "0");
const ymd = (d) => { d = d || new Date(); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); };
const monthKey = (d) => { d = d || new Date(); return d.getFullYear() + "-" + p2(d.getMonth() + 1); };
const shiftMonth = (key, delta) => { const a = key.split("-").map(Number); return monthKey(new Date(a[0], a[1] - 1 + delta, 1)); }; // 以每月 1 號為基準，31 號不會跳月

/** 解析金額字串 → 正數（最多兩位小數、上限 9,999,999.99）；不合法回傳 null */
function parseAmount(str) {
  const s = String(str == null ? "" : str).replace(/[,，\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 && cents <= 999999999 ? cents / 100 : null;
}
const toCents = (n) => Math.round(n * 100);
function summarize(list, key) {
  let inc = 0, exp = 0;
  list.forEach((r) => {
    if (r.date.indexOf(key) !== 0) return;
    if (r.type === "income") inc += toCents(r.amount); else exp += toCents(r.amount);
  });
  return { income: inc / 100, expense: exp / 100, balance: (inc - exp) / 100 };
}
function byCategory(list, key, type) {
  const map = {}, names = [];
  list.forEach((r) => {
    if (r.type !== type || r.date.indexOf(key) !== 0) return;
    if (map[r.category] == null) { map[r.category] = 0; names.push(r.category); }
    map[r.category] += toCents(r.amount);
  });
  const total = names.reduce((s, n) => s + map[n], 0);
  return names.map((n) => ({ name: n, total: map[n] / 100, pct: total ? (map[n] / total) * 100 : 0 })).sort((a, b) => b.total - a.total);
}
function groupByDay(list, key) {
  const days = [], idx = {};
  list.filter((x) => x.date.indexOf(key) === 0)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0))
    .forEach((r) => {
      if (idx[r.date] == null) { idx[r.date] = days.length; days.push({ date: r.date, items: [], cents: 0 }); }
      const d = days[idx[r.date]];
      d.items.push(r);
      d.cents += (r.type === "income" ? 1 : -1) * toCents(r.amount);
    });
  return days.map((d) => ({ date: d.date, items: d.items, net: d.cents / 100 }));
}

const money = (n) => "$" + Number(n).toLocaleString("zh-TW", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const monthLabel = (k) => k.slice(0, 4) + " 年 " + Number(k.slice(5)) + " 月";
const dayLabel = (d) => { const a = d.split("-").map(Number), x = new Date(a[0], a[1] - 1, a[2]); return (x.getMonth() + 1) + "/" + x.getDate() + "（" + "日一二三四五六".charAt(x.getDay()) + "）"; };
const chipHtml = (type, name) => { const i = catInfo(type, name); return "<span class=\"chip\" style=\"background:" + i.color + "\"><svg class=\"ic\" aria-hidden=\"true\"><use href=\"#c-" + i.icon + "\"/></svg></span>"; };

const store = createStore({ name: "ledger", prefix: "l" });
let rows = [], month = monthKey(), chartType = "expense", dismissed = "", closeForm = null;

setupNav();

/* ---------------- 儲存狀態提示 ---------------- */
const NOTES = {
  nologin: "尚未登入，帳目只存在這台裝置；回首頁登入後會自動同步到你的帳號。",
  denied: "雲端沒有寫入權限（Firestore 規則需允許 user_data），目前帳目只存在這台裝置。",
  error: "雲端連線失敗，目前帳目只存在這台裝置，連線恢復後會自動同步。",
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
  const sum = summarize(rows, month);
  const cnt = rows.filter((r) => r.date.indexOf(month) === 0).length;
  const flow = sum.income + sum.expense;
  const inPct = flow ? Math.round((sum.income / flow) * 100) : 50;
  $("month").textContent = monthLabel(month);
  $("next").disabled = month >= monthKey();
  $("sum").innerHTML =
    "<div class=\"slabel\">本月結餘 <span class=\"stamp\">" + month.slice(5) + "月</span></div>" +
    "<div class=\"bal" + (sum.balance < 0 ? " neg" : "") + "\">" + (sum.balance < 0 ? "-" : "") + money(Math.abs(sum.balance)) + "</div>" +
    "<div class=\"ratio\" title=\"收入與支出比例\"><i style=\"width:" + inPct + "%\"></i></div>" +
    "<div class=\"cols\"><div><span class=\"slabel\">收入</span><b>" + money(sum.income) + "</b></div>" +
    "<div><span class=\"slabel\">支出</span><b>" + money(sum.expense) + "</b></div>" +
    "<div><span class=\"slabel\">筆數</span><b>" + cnt + "</b></div></div>";

  document.querySelectorAll("[data-ct]").forEach((b) => b.classList.toggle("on", b.dataset.ct === chartType));
  const cats = byCategory(rows, month, chartType);
  $("chart").innerHTML = cats.length ? cats.map((c) => {
    const i = catInfo(chartType, c.name);
    return "<div class=\"cat\">" + chipHtml(chartType, c.name) +
      "<div class=\"mid\"><div class=\"top\"><span class=\"nm\">" + esc(c.name) + "</span><span class=\"pct\">" + c.pct.toFixed(0) + "%</span><span class=\"gap\"></span><span class=\"val\">" + money(c.total) + "</span></div>" +
      "<div class=\"bar\"><div style=\"width:" + Math.max(c.pct, 2) + "%;background:" + i.color + "\"></div></div></div></div>";
  }).join("") : "<p class=\"none\">這個月還沒有" + (chartType === "income" ? "收入" : "支出") + "紀錄</p>";

  const days = groupByDay(rows, month);
  $("list").innerHTML = days.length ? days.map((d) =>
    "<section class=\"day\"><header><span>" + dayLabel(d.date) + "</span><span>" + (d.net < 0 ? "-" : "+") + money(Math.abs(d.net)) + "</span></header>" +
    d.items.map((r) =>
      "<button type=\"button\" class=\"row\" data-open=\"" + esc(r.id) + "\">" + chipHtml(r.type, r.category) +
      "<span class=\"mid\"><span class=\"c1\">" + esc(r.category) + "</span>" + (r.note ? "<span class=\"c2\">" + esc(r.note) + "</span>" : "") + "</span>" +
      "<span class=\"amt " + (r.type === "income" ? "in" : "out") + "\">" + (r.type === "income" ? "+" : "-") + money(r.amount) + "</span></button>").join("") +
    "</section>").join("")
    : "<div class=\"lempty\">" + ic("wallet") + "<br>這個月還沒有帳目<br>按右上角「記一筆」開始記帳</div>";
}
function reload() { rows = store.list(); render(); }

/* ---------------- 記一筆／編輯 ---------------- */
function openForm(r) {
  if (closeForm) return;
  const d = r || { type: "expense", amount: "", category: "", date: ymd(), note: "" };
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.innerHTML =
    "<form class=\"sheet\" novalidate>" +
      "<div class=\"wallet\">" +
        "<div class=\"wtop\"><h2>" + ic(r ? "pen" : "wallet") + (r ? "編輯帳目" : "記一筆") + "</h2><button type=\"button\" class=\"xbtn\" data-close aria-label=\"關閉\">" + ic("x") + "</button></div>" +
        "<div class=\"seg\">" +
          "<label class=\"segwrap\"><input type=\"radio\" name=\"type\" value=\"expense\" class=\"sr\"" + (d.type === "expense" ? " checked" : "") + "><span>" + ic("down") + "支出</span></label>" +
          "<label class=\"segwrap\"><input type=\"radio\" name=\"type\" value=\"income\" class=\"sr\"" + (d.type === "income" ? " checked" : "") + "><span>" + ic("up") + "收入</span></label>" +
        "</div>" +
        "<label class=\"amount\"><span>金額 *</span><div><em>$</em><input name=\"amount\" inputmode=\"decimal\" autocomplete=\"off\" value=\"" + esc(d.amount) + "\" placeholder=\"0\" enterkeyhint=\"done\"></div></label>" +
      "</div>" +
      "<div class=\"lbody\">" +
        "<div><span class=\"llabel\">分類 <b style=\"color:var(--danger)\">*</b></span><div class=\"cgrid\" data-cats></div></div>" +
        "<div class=\"slots\">" +
          "<label class=\"slot\">" + ic("cal") + "<span>日期</span><input type=\"date\" name=\"date\" value=\"" + esc(d.date) + "\" max=\"" + ymd() + "\"></label>" +
          "<label class=\"slot\">" + ic("pen") + "<span>備註</span><input name=\"note\" maxlength=\"40\" value=\"" + esc(d.note) + "\" placeholder=\"選填，例如：全聯買菜\" autocomplete=\"off\" enterkeyhint=\"done\"></label>" +
        "</div>" +
        "<p class=\"lerr\" data-err hidden></p>" +
        "<div class=\"lact\">" + (r ? "<button type=\"button\" class=\"ldel\" data-del>" + ic("trash") + "<span>刪除</span></button>" : "") + "<button type=\"submit\" class=\"lsave\">" + ic("check") + "儲存</button></div>" +
      "</div>" +
    "</form>";
  $("layer").appendChild(ov);
  const f = ov.querySelector("form");
  const q = (s) => f.querySelector(s);
  const curType = () => f.querySelector("input[name=\"type\"]:checked").value;
  let cat = d.category;
  const drawCats = () => {
    const type = curType();
    if (!catsOf(type).some((c) => c.name === cat)) cat = "";
    q("[data-cats]").innerHTML = catsOf(type).map((c) =>
      "<button type=\"button\" data-c=\"" + c.name + "\" class=\"pickcat" + (c.name === cat ? " on" : "") + "\" style=\"--cc:" + c.color + "\">" +
      chipHtml(type, c.name) + "<span>" + c.name + "</span></button>").join("");
  };
  f.addEventListener("change", (e) => { if (e.target.name === "type") drawCats(); });
  q("[data-cats]").addEventListener("click", (e) => { const b = e.target.closest("[data-c]"); if (b) { cat = b.dataset.c; drawCats(); } });
  drawCats();

  const state = () => JSON.stringify([curType(), q("[name=\"amount\"]").value, cat, q("[name=\"date\"]").value, q("[name=\"note\"]").value]);
  const initial = state();
  const teardown = () => { ov.remove(); closeForm = null; };
  closeForm = (force) => {
    if (!force && state() !== initial && !confirm("內容尚未儲存，確定要放棄嗎？")) return;
    teardown();
  };
  let downOnBack = false;
  ov.addEventListener("pointerdown", (e) => { downOnBack = e.target === ov; });
  ov.addEventListener("click", (e) => { if (e.target === ov && downOnBack) closeForm(false); });
  q("[data-close]").onclick = () => closeForm(false);

  const del = q("[data-del]");
  if (del) del.onclick = () => {
    if (!del.classList.contains("sure")) {
      del.classList.add("sure");
      del.querySelector("span").textContent = "再按一次刪除";
      setTimeout(() => { if (document.body.contains(del)) { del.classList.remove("sure"); del.querySelector("span").textContent = "刪除"; } }, 3000);
      return;
    }
    store.remove(r.id);
    teardown();
    toast("已刪除");
  };

  f.onsubmit = (e) => {
    e.preventDefault();
    const err = (t) => { const p = q("[data-err]"); p.textContent = t; p.hidden = false; };
    const amount = parseAmount(q("[name=\"amount\"]").value);
    const date = q("[name=\"date\"]").value;
    if (amount === null) return err("請輸入正確金額（大於 0、最多兩位小數）");
    if (!cat) return err("請選擇分類");
    if (!date || date > ymd()) return err("請選擇今天或更早的日期");
    const rec = { type: curType(), amount: amount, category: cat, date: date, note: q("[name=\"note\"]").value.trim() };
    if (r) { rec.id = r.id; rec.createdAt = r.createdAt; }
    store.save(rec);
    month = date.slice(0, 7); // 新增後自動跳到該筆所在月份
    teardown();
    render();
  };
  q("[name=\"amount\"]").focus();
}

/* ---------------- 事件 ---------------- */
store.onChange(reload);
store.onStatus(setNote);
$("addBtn").addEventListener("click", () => openForm(null));
$("prev").addEventListener("click", () => { month = shiftMonth(month, -1); render(); });
$("next").addEventListener("click", () => { if (month < monthKey()) { month = shiftMonth(month, 1); render(); } });
$("main").addEventListener("click", (e) => {
  const c = e.target.closest("[data-ct]");
  if (c) { chartType = c.dataset.ct; render(); return; }
  const o = e.target.closest("[data-open]");
  if (o) { const id = o.dataset.open; openForm(rows.filter((x) => x.id === id)[0] || null); }
});
reload();
setNote();
