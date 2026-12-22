// 值班表：個人資料 user_data/{uid}/duty/main；綁定家庭 ID 時存 families/{家庭ID}/duty/{uid}（家人可查看、編輯）。
// 文件格式 { days: { "YYYY-MM-DD": { t: 類別, h: 時數, n: 備註 } } }。iOS Safari 相容：不使用 ?. ??
import { $, esc, ic, toast, load, save } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import { firebaseConfig } from "../../assets/firebase-config.js";

const TYPES = { "班": "#2F62B8", "例": "#DC2626", "休": "#15803D", "國": "#BE185D", "特": "#7C3AED", "補": "#0891B2", "病": "#B45309", "事": "#64748B" };
const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => y + "-" + pad(m + 1) + "-" + pad(d);
const keyOf = (u) => "dailyaid.duty." + (u || "local");
const blank = () => ({ d: {}, p: {} }); // d：雲端資料、p：尚未上傳的修改
let F = null, db = null, me = "", fid = "", cur = "", cache = load(keyOf("")) || blank(), ref = null, unsub = null;
let month = new Date();

const days = () => Object.assign({}, cache.d, cache.p);
const note = (t) => { $("note").textContent = t; $("note").hidden = !t; };
const failed = (e) => note(e && e.code === "permission-denied" ? "雲端沒有權限（請檢查 Firestore 規則），修改暫存在本機。" : "雲端連線失敗，修改暫存在本機。");

function render() {
  const y = month.getFullYear(), m = month.getMonth(), all = days(), now = new Date();
  const today = ymd(now.getFullYear(), now.getMonth(), now.getDate()), count = {};
  let hours = 0, html = "<span></span>".repeat(new Date(y, m, 1).getDay());
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
    const k = ymd(y, m, d), r = all[k] || {};
    if (r.t) count[r.t] = (count[r.t] || 0) + 1;
    hours += Number(r.h) || 0;
    html += `<button type="button" class="day${k === today ? " now" : ""}" data-day="${k}"><span>${d}</span>` +
      (r.t ? `<em style="background:${TYPES[r.t] || "#64748B"}">${esc(r.t)}</em>` : "") +
      (r.h ? `<small>${esc(r.h)}時</small>` : "") + (r.n ? `<small>${esc(r.n)}</small>` : "") + "</button>";
  }
  $("title").textContent = y + " 年 " + (m + 1) + " 月";
  $("cal").innerHTML = html;
  $("sum").textContent = "本月時數 " + Math.round(hours * 100) / 100 + " 小時" + Object.keys(count).map((t) => "｜" + t + " " + count[t]).join("");
}

function flush() {
  if (!ref) return;
  const c = cache, key = keyOf(cur);
  Object.keys(c.p).forEach((k) => {
    const rec = c.p[k];
    F.setDoc(ref, { days: { [k]: rec || F.deleteField() } }, { merge: true })
      .then(() => { if (c.p[k] === rec) delete c.p[k]; save(key, c); }).catch(failed);
  });
}
function put(k, rec) {
  cache.p[k] = rec;
  save(keyOf(cur), cache);
  render();
  flush();
}

function openForm(k) {
  const r = days()[k] || {};
  const ov = document.createElement("div");
  ov.className = "ov";
  const chip = (t) => `<label class="pickwrap"><input type="radio" name="t" class="sr" value="${t}"${t === (r.t || "") ? " checked" : ""}><span class="pick">${t || "無"}</span></label>`;
  ov.innerHTML = `<form class="paper" novalidate><div class="prow"><h2>${k}（${"日一二三四五六"[new Date(k.replace(/-/g, "/")).getDay()]}）</h2><button type="button" class="xbtn" data-close aria-label="關閉">${ic("x")}</button></div>
    <div class="plabel">類別（班＝上班、例＝例假、休＝休息日、國＝國定假日、特＝特休、補＝補休）</div>
    <div class="chips">${[""].concat(Object.keys(TYPES)).map(chip).join("")}</div>
    <div class="plabel">時數</div><input class="lin" name="h" type="number" inputmode="decimal" min="0" max="24" step="0.5" value="${esc(r.h || "")}" placeholder="例如 4.5">
    <div class="plabel">備註</div><input class="lin" name="n" maxlength="60" value="${esc(r.n || "")}" placeholder="例如 17:00–21:00、代班">
    <div class="pact"><button type="button" class="pdel" data-del>清除</button><button type="submit" class="psave">儲存</button></div></form>`;
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => {
    if (e.target === ov || e.target.closest("[data-close]")) close();
    else if (e.target.closest("[data-del]")) { put(k, null); close(); }
  });
  ov.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements, t = f.namedItem("t").value, h = Number(f.namedItem("h").value) || 0, n = f.namedItem("n").value.trim();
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
        if (p.exists()) return F.setDoc(target, p.data(), { merge: true });
        ref = target; flush();
      }).catch(failed);
      return;
    }
    cache.d = (snap.exists() && snap.data().days) || {};
    // 自己的資料同步留一份在個人帳號，退出家庭後仍在
    if (own && fid && snap.exists() && !snap.metadata.hasPendingWrites) F.setDoc(personal(me), { days: cache.d }).catch(() => {});
    save(keyOf(uid), cache);
    const first = !ref;
    ref = target;
    if (first) flush();
    note("");
    render();
  }, failed);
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
$("cal").onclick = (e) => { const b = e.target.closest("[data-day]"); if (b) openForm(b.dataset.day); };
$("who").onchange = (e) => show(e.target.value);
render();
start().catch(failed);
