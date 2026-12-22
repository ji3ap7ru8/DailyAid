// 值班表：個人資料 user_data/{uid}/duty/main；綁定家庭 ID 時存 families/{家庭ID}/duty/{uid}（家人可查看、編輯）。
// 文件格式 { days: { "YYYY-MM-DD": { t: 類別, h: 時數, n: 備註 } } }。iOS Safari 相容：不使用 ?. ??
import { $, esc, ic, toast, load, save } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import { firebaseConfig } from "../../assets/firebase-config.js";

const TYPES = { "班": "#2F62B8", "例": "#DC2626", "休": "#15803D", "國": "#BE185D", "特": "#7C3AED", "補": "#0891B2", "病": "#B45309", "事": "#64748B" };
const NAMES = { "班": "上班", "例": "例假", "休": "休息", "國": "國定", "特": "特休", "補": "補休", "病": "病假", "事": "事假" };
const COMMON = ["班", "休", "例", "特"], MORE = ["國", "補", "病", "事"];
const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => y + "-" + pad(m + 1) + "-" + pad(d);
const keyOf = (u) => "dailyaid.duty." + (u || "local");
const blank = () => ({ d: {}, p: {} }); // d：雲端資料、p：尚未上傳的修改
let F = null, db = null, me = "", fid = "", cur = "", cache = load(keyOf("")) || blank(), ref = null, unsub = null;
let month = new Date();
let hidden = false, locked = false; // hidden：自己設為不公開；locked：對方未公開

const persist = (u, c) => save(keyOf(u), u && u !== me ? { d: {}, p: c.p } : c);
const days = () => Object.assign({}, cache.d, cache.p);
const note = (t) => { $("note").textContent = t; $("note").hidden = !t; };
const failed = (e) => note(e && e.code === "permission-denied" ? "雲端沒有權限（請檢查 Firestore 規則），修改暫存在本機。" : "雲端連線失敗，修改暫存在本機。");

function render() {
  const y = month.getFullYear(), m = month.getMonth(), all = days(), now = new Date();
  const today = ymd(now.getFullYear(), now.getMonth(), now.getDate());
  let html = "<span></span>".repeat(new Date(y, m, 1).getDay());
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
    const k = ymd(y, m, d), r = all[k] || {};
    const dow = new Date(y, m, d).getDay();
    html += `<button type="button" class="day${k === today ? " now" : ""}${dow % 6 ? "" : " we"}${r.t ? " has" : ""}" style="--c:${TYPES[r.t] || "#64748B"}" data-day="${k}"><span>${d}</span>` +
      (r.t ? `<em>${esc(r.t)}</em>` : "") + (r.h ? `<small>${esc(r.h)}h</small>` : "") + (r.n ? "<i></i>" : "") + "</button>";
  }
  $("title").textContent = y + " 年 " + (m + 1) + " 月";
  $("cal").innerHTML = html;
  $("privBox").hidden = !(fid && cur === me && ref);
  $("priv").checked = hidden;
  $("daysBtn").disabled = $("calc").disabled = locked;
}

function flush() {
  if (!ref) return;
  const c = cache, uid = cur;
  Object.keys(c.p).forEach((k) => {
    const rec = c.p[k];
    F.setDoc(ref, { days: { [k]: rec || F.deleteField() } }, { merge: true })
      .then(() => { if (c.p[k] === rec) delete c.p[k]; persist(uid, c); }).catch(failed);
  });
}
function put(k, rec) {
  cache.p[k] = rec;
  persist(cur, cache);
  render();
  flush();
}

function openDays() { // 本月各類別次數
  const pre = ymd(month.getFullYear(), month.getMonth(), 1).slice(0, 8), all = days(), count = {};
  Object.keys(all).forEach((k) => { if (k.indexOf(pre) === 0 && all[k] && all[k].t) count[all[k].t] = (count[all[k].t] || 0) + 1; });
  const sum = (a) => a.reduce((n, t) => n + (count[t] || 0), 0);
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.innerHTML = `<div class="paper sheet"><div class="prow"><h2>${month.getMonth() + 1} 月天數</h2><button type="button" class="xbtn" data-close aria-label="關閉">${ic("x")}</button></div>
    <div class="stats">${[["上班", ["班"]], ["休假", ["例", "休", "國", "特", "補"]], ["請假", ["病", "事"]]].map((g) => `<div class="stat"><b>${sum(g[1])}</b><span>${g[0]}</span></div>`).join("")}</div>
    <div class="tags">${Object.keys(TYPES).filter((t) => count[t]).map((t) => `<span style="--c:${TYPES[t]}">${NAMES[t]} ${count[t]}</span>`).join("")}</div></div>`;
  ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest("[data-close]")) ov.remove(); });
  $("layer").appendChild(ov);
}

function openCalc() { // 試算用，不保存
  const pre = ymd(month.getFullYear(), month.getMonth(), 1).slice(0, 8), all = days();
  const list = Object.keys(all).filter((k) => k.indexOf(pre) === 0 && all[k] && Number(all[k].h) > 0);
  const total = Math.round(list.reduce((n, k) => n + Number(all[k].h), 0) * 100) / 100;
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.innerHTML = `<div class="paper sheet"><div class="prow"><h2>${month.getMonth() + 1} 月時數結算</h2><button type="button" class="xbtn" data-close aria-label="關閉">${ic("x")}</button></div>
    <p class="total"><b>${total}</b> 小時（${list.length} 天）</p>
    <input class="lin" type="number" inputmode="decimal" min="0" placeholder="時薪（元）" aria-label="時薪">
    <p class="total">試算薪資 <b data-pay>0</b> 元</p></div>`;
  ov.querySelector("input").addEventListener("input", (e) => {
    ov.querySelector("[data-pay]").textContent = Math.round(total * (Number(e.target.value) || 0)).toLocaleString("zh-TW");
  });
  ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest("[data-close]")) ov.remove(); });
  $("layer").appendChild(ov);
}

function openForm(k) {
  const r = days()[k] || {};
  const ov = document.createElement("div");
  ov.className = "ov";
  const chip = (t) => `<label><input type="checkbox" name="t" class="sr" value="${t}"${t === r.t ? " checked" : ""}><span style="--c:${TYPES[t]}"><b>${t}</b>${NAMES[t]}</span></label>`;
  const extra = MORE.indexOf(r.t) >= 0;
  const d = new Date(k.replace(/-/g, "/"));
  ov.innerHTML = `<form class="paper sheet" novalidate><div class="prow"><h2>${d.getMonth() + 1}/${d.getDate()}（${"日一二三四五六"[d.getDay()]}）</h2><button type="button" class="xbtn" data-close aria-label="關閉">${ic("x")}</button></div>
    <div class="types">${COMMON.map(chip).join("")}</div>
    <div class="types" data-box="types"${extra ? "" : " hidden"}>${MORE.map(chip).join("")}</div>
    <button type="button" class="link" data-more="types"${extra ? " hidden" : ""}>更多類別 ▾</button>
    <div class="hours" data-box="hours"${r.h ? "" : " hidden"}><span>時數</span><input name="h" type="number" inputmode="decimal" min="0" max="24" step="0.5" value="${esc(r.h || "")}" placeholder="例如 4.5" aria-label="時數"><button type="button" data-clear aria-label="清除時數">✕</button></div>
    <button type="button" class="link" data-more="hours"${r.h ? " hidden" : ""}>＋ 加時數</button>
    <input class="lin" name="n" data-box="note" maxlength="60" value="${esc(r.n || "")}" placeholder="備註，例如 17:00–21:00" aria-label="備註"${r.n ? "" : " hidden"}>
    <button type="button" class="link" data-more="note"${r.n ? " hidden" : ""}>＋ 加備註</button>
    <div class="pact">${days()[k] ? '<button type="button" class="pdel" data-del>清除</button>' : ""}<button type="submit" class="psave">儲存</button></div></form>`;
  ov.addEventListener("change", (e) => { // 類別單選，再點一次可取消
    if (e.target.name === "t" && e.target.checked) ov.querySelectorAll('[name="t"]').forEach((c) => { c.checked = c === e.target; });
  });
  ov.addEventListener("click", (e) => {
    const m = e.target.closest("[data-more]"), x = e.target.closest("[data-clear]");
    if (m) { ov.querySelector(`[data-box="${m.dataset.more}"]`).hidden = false; m.hidden = true; }
    if (x) ov.querySelector('[name="h"]').value = "";
  });
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => {
    if (e.target === ov || e.target.closest("[data-close]")) close();
    else if (e.target.closest("[data-del]")) { put(k, null); close(); }
  });
  ov.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements, sel = ov.querySelector('[name="t"]:checked'), t = sel ? sel.value : "", h = Number(f.namedItem("h").value) || 0, n = f.namedItem("n").value.trim();
    if (h < 0 || h > 24) { toast("時數需介於 0～24"); return; }
    put(k, t || h || n ? { t: t, h: h, n: n } : null);
    close();
  });
  $("layer").appendChild(ov);
}

const personal = (u) => F.doc(db, "user_data", u, "duty", "main");
function show(uid) {
  if (unsub) unsub();
  cur = uid;
  cache = load(keyOf(uid)) || blank();
  ref = null;
  hidden = false;
  locked = false;
  if (uid !== me) cache.d = {};
  note("");
  render();
  const target = fid ? F.doc(db, "families", fid, "duty", uid) : personal(uid);
  const own = uid === me;
  let copied = false;
  unsub = F.onSnapshot(target, { includeMetadataChanges: true }, (snap) => {
    if (cur !== uid || snap.metadata.fromCache) return;
    // 剛綁定家庭：把原本的個人值班表帶過去
    if (!snap.exists() && own && fid && !copied) {
      copied = true;
      F.getDoc(personal(me)).then((p) => {
        if (cur !== uid) return;
        if (p.exists()) return F.setDoc(target, p.data(), { merge: true });
        ref = target; flush(); render();
      }).catch(failed);
      return;
    }
    hidden = !!(snap.exists() && snap.data().private);
    cache.d = (snap.exists() && snap.data().days) || {};
    // 自己的資料同步留一份在個人帳號，退出家庭後仍在
    if (own && fid && snap.exists() && !snap.metadata.hasPendingWrites) {
      const text = JSON.stringify(cache.d), mk = "dailyaid.duty.mirror." + me;
      if (load(mk) !== null && load(mk).text === text) { /* 沒變動 */ }
      else F.setDoc(personal(me), { days: cache.d }).then(() => save(mk, { text: text })).catch(() => {});
    }
    persist(uid, cache);
    const first = !ref;
    ref = target;
    if (first) flush();
    note("");
    render();
  }, (e) => {
    if (own || e.code !== "permission-denied") return failed(e);
    localStorage.removeItem(keyOf(uid));
    cache = blank(); ref = null; locked = true;
    render();
    note("這位成員的值班表未公開。");
  });
}

async function start() {
  const V = "https://www.gstatic.com/firebasejs/10.12.2";
  const [A, U, S] = await Promise.all(["app", "auth", "firestore"].map((n) => import(V + "/firebase-" + n + ".js")));
  const app = A.initializeApp(firebaseConfig), auth = U.getAuth(app);
  F = S; db = F.getFirestore(app);
  const user = await new Promise((res) => { const off = U.onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  if (!user) { note("尚未登入，值班表只存在這台裝置；登入後會同步到帳號。"); return; }
  me = user.uid;
  // 未登入時記的資料併入自己的帳號
  const local = load(keyOf("")), mine = load(keyOf(me)) || blank();
  if (local) { mine.p = Object.assign({}, local.p, mine.p); save(keyOf(me), mine); localStorage.removeItem(keyOf("")); }
  cur = me; cache = mine; render();
  const prof = (await F.getDoc(F.doc(db, "users", me))).data() || {};
  fid = prof.familyId || "";
  show(me);
  if (!fid) return;
  const snap = await F.getDocs(F.query(F.collection(db, "users"), F.where("familyId", "==", fid)));
  const rows = snap.docs.map((d) => ({ uid: d.id, name: d.data().displayName || (d.data().email || "").split("@")[0] || "家人" }))
    .sort((x, y) => (y.uid === me) - (x.uid === me) || x.name.localeCompare(y.name, "zh-Hant"));
  $("who").innerHTML = rows.map((u) => `<option value="${esc(u.uid)}">${esc(u.name)}${u.uid === me ? "（我）" : ""}</option>`).join("");
  $("who").hidden = false;
}

setupNav();
const move = (n) => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); render(); };
$("prev").onclick = () => move(-1);
$("next").onclick = () => move(1);
$("today").onclick = () => { month = new Date(); render(); };
$("cal").onclick = (e) => { const b = e.target.closest("[data-day]"); if (b && !locked) openForm(b.dataset.day); };
$("calc").onclick = openCalc;
$("daysBtn").onclick = openDays;
$("priv").onchange = (e) => {
  if (!ref) return;
  hidden = e.target.checked;
  F.setDoc(ref, { private: hidden }, { merge: true }).catch(failed);
};
let sx = 0, sy = 0;
$("cal").addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
$("cal").addEventListener("touchend", (e) => {
  const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
}, { passive: true });
window.addEventListener("pagehide", () => { if (unsub) { unsub(); unsub = null; } });
window.addEventListener("pageshow", (e) => { if (e.persisted && cur && F) show(cur); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
window.addEventListener("online", () => { if (!ref && !locked) location.reload(); });
$("who").onchange = (e) => show(e.target.value);
render();
start().catch(failed);
