import { firebaseConfig } from "../../assets/firebase-config.js";
import { visibleApps, setBrand } from "../../assets/apps.js";
import * as WP from "../../assets/webpush.js";

// App 推送（獨立應用程式）— 可「發送」給家人；iOS 網頁版（加入主畫面後）與 Android App 皆可「接收」。
// 流程：登入 Firebase → 取 ID Token → 呼叫 Cloudflare Worker（Authorization: Bearer <ID Token>）→ Worker 驗證身分與家庭權限後轉發 FCM。
// 網頁上不放任何固定密鑰；familyId 一律由 Worker 依 Firestore 的 users/{uid} 判定，這裡不傳。
const WORKER_URL = "https://dailyaid-push.m11411002.workers.dev";
const TIMEOUT_MS = 15000;
const ALL = "ALL"; // 「全體家庭成員」的 targetUid
const MAX_TITLE = 40, MAX_CONTENT = 200;
const QUICK = ["該吃飯囉 🍚", "我快到家了 🏠", "記得帶鑰匙 🔑", "請回個電話 📞"];

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let AU = null, F = null, db = null, auth = null;
let me = "", members = [], target = ALL, sending = false, ready = false;

function toast(msg, ms = 2500, isErr = false) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle("err", !!isErr); t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), ms);
}
const errText = (e) => (e && e.code === "permission-denied" ? "沒有權限讀取家庭成員，請確認 Firestore 規則。" : (e && e.message) || "操作失敗，請稍後再試");

/* ---------- 發送：呼叫 Worker ---------- */
async function callWorker(token, body) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, TIMEOUT_MS);
  try {
    return await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined,
    });
  } catch (e) {
    throw new Error(e && e.name === "AbortError" ? "連線逾時，請稍後再試" : "網路連線失敗，請檢查網路後再試");
  } finally { clearTimeout(timer); }
}

// 成功回傳 Worker 的 JSON；失敗 throw Error（訊息可直接顯示給使用者）
async function sendPush({ targetUid, title, content }) {
  const user = auth.currentUser;
  if (!user) throw new Error("登入已過期，請回到首頁重新登入");
  const body = { action: "DIRECT_NOTIFY", targetUid, title, content };
  let res = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let token;
    try { token = await user.getIdToken(attempt > 0); } // 第二次強制換新 Token（Token 可能剛好過期）
    catch (e) { throw new Error("登入驗證失敗，請回到首頁重新登入"); }
    res = await callWorker(token, body);
    if (res.status !== 401) break;
  }
  let r = {};
  try { r = await res.json(); } catch (e) { r = {}; }
  if (res.ok && r.ok === true) return r;
  const s = res.status;
  if (res.ok) throw new Error("中繼站回應異常，請確認 Cloudflare Worker 已部署為最新版"); // 例如還是預設的 Hello World 範本
  if (s === 401) throw new Error("登入驗證失敗或已過期，請重新登入後再試");
  if (s === 403) throw new Error(r.error || "沒有權限發送（帳號不在此家庭或尚未開放）");
  if (s === 400) throw new Error(r.error || "通知內容格式不正確");
  if (s === 429) throw new Error("發送太頻繁，請稍後再試");
  throw new Error(r.error || "發送失敗（" + s + "），請稍後再試");
}

/* ---------- 畫面 ---------- */
function render() {
  const chips = [`<button type="button" class="pchip${target === ALL ? " on" : ""}" data-to="${ALL}"><span>👨‍👩‍👧 全體家庭成員</span></button>`]
    .concat(members.map((m) => `<button type="button" class="pchip${target === m.uid ? " on" : ""}" data-to="${esc(m.uid)}"><span>${esc(m.name)}</span></button>`)).join("");
  const quick = QUICK.map((q, i) => `<button type="button" class="pchip" data-q="${i}"><span>${esc(q)}</span></button>`).join("");
  $("board").innerHTML = `
  <div class="pw">
    <div class="pc" id="pNotify"></div>
    <div class="pc">
      <p class="ph">發送對象<small>${members.length ? "點選一位或全體" : "目前沒有其他家庭成員"}</small></p>
      <div class="pchips" id="pTargets">${chips}</div>
    </div>
    <div class="pc">
      <p class="ph">通知內容</p>
      <div class="pgrp"><label class="plbl" for="pTitle">標題（可不填）</label>
        <input type="text" id="pTitle" class="pfld" maxlength="${MAX_TITLE}" placeholder="例如：家人提醒" autocomplete="off" autocorrect="off" enterkeyhint="next"></div>
      <div class="pgrp"><label class="plbl" for="pContent">內容</label>
        <textarea id="pContent" class="pfld" maxlength="${MAX_CONTENT}" placeholder="想提醒家人什麼？"></textarea>
        <span class="pcnt" id="pCnt">0 / ${MAX_CONTENT}</span></div>
      <p class="plbl">快速填入</p>
      <div class="pchips" id="pQuick">${quick}</div>
    </div>
    <button type="button" class="psend" id="pSend" disabled><svg class="ic"><use href="#i-send"/></svg><span id="pSendTxt">發送通知</span></button>
    <p class="pwarn">⚠️ 通知會送到家人的手機（Android App、已開啟通知的 iPhone），請適量使用，避免重複發送</p>
  </div>`;
  renderNotify();
}

/* ---------- 接收通知（iOS 網頁推播）：狀態與按鈕 ---------- */
let notifyBusy = false;
function renderNotify() {
  const box = $("pNotify");
  if (!box) return;
  const st = WP.getStatus();
  let head = "", info = "", btn = "";
  if (st === "on") {
    head = "✅ 此裝置已開啟通知"; info = "家人發送的通知會顯示在這支手機上。";
    btn = `<button type="button" class="pbtn" data-n="test">發送測試通知</button><button type="button" class="pbtn ghost" data-n="off">關閉此裝置通知</button>`;
  } else if (st === "default") {
    head = "🔔 接收家人通知"; info = "按下按鈕並選擇「允許」，這支手機就能收到家人發送的通知。";
    btn = `<button type="button" class="pbtn" data-n="on">開啟通知</button>`;
  } else if (st === "denied") {
    head = "🚫 通知已被拒絕"; info = "請到 iPhone「設定」→「通知」→ 找到「生活小幫手」→ 開啟「允許通知」，再回到這裡重新整理。";
  } else if (st === "needA2HS") {
    head = "📲 請先加入主畫面";
    info = "iPhone 要先把網頁加入主畫面（需 iOS 16.4 以上），才能收到通知：\n1. 用 Safari 開啟本網站\n2. 點下方「分享」按鈕（方框加向上箭頭）\n3. 選「加入主畫面」→「加入」\n4. 回到主畫面，點新增的圖示開啟，再進入「App 推送」按「開啟通知」";
  } else if (st === "nokey") {
    head = "⚙️ 尚未完成設定"; info = "管理員需先在 assets/firebase-config.js 填入 VAPID 金鑰，才能開啟網頁通知。";
  } else {
    head = "此裝置不支援網頁通知"; info = "iPhone 需 iOS 16.4 以上並使用 Safari 加入主畫面；請更新系統後再試。仍可正常發送通知給家人。";
  }
  box.innerHTML = `<p class="ph">${head}</p><p class="pinfo">${esc(info)}</p>${btn ? `<div class="pbtns">${btn}</div>` : ""}`;
}

async function onNotify(kind) {
  if (notifyBusy) return;
  notifyBusy = true;
  const bs = $("pNotify").querySelectorAll("button"); bs.forEach((b) => { b.disabled = true; });
  try {
    if (kind === "on") {
      const r = await WP.enable(F, db, me);
      toast(r === "granted" ? "已開啟通知" : "尚未允許通知", 2600, r !== "granted");
    } else if (kind === "off") {
      await WP.disable(F, db, me); toast("已關閉此裝置的通知");
    } else if (kind === "test") {
      await WP.localTest(); toast("已發出測試通知");
    }
  } catch (ex) {
    console.error(ex);
    toast(ex && ex.code === "permission-denied" ? "沒有權限儲存通知設定，請確認 Firestore 規則。" : (ex && ex.message) || "操作失敗，請稍後再試", 4200, true);
  } finally { notifyBusy = false; renderNotify(); }
}

function syncSend() {
  const c = $("pContent"), b = $("pSend");
  if (!c || !b) return;
  $("pCnt").textContent = Array.from(c.value).length + " / " + MAX_CONTENT;
  b.disabled = sending || !c.value.trim();
}

function setSending(on) {
  sending = on;
  $("pSendTxt").textContent = on ? "發送中…" : "發送通知";
  ["pTitle", "pContent"].forEach((id) => { $(id).disabled = on; });
  $("pTargets").querySelectorAll("button").forEach((b) => { b.disabled = on; });
  $("pQuick").querySelectorAll("button").forEach((b) => { b.disabled = on; });
  syncSend();
}

async function onSend() {
  if (sending) return;
  const title = $("pTitle").value.trim(), content = $("pContent").value.trim();
  if (!content) { toast("請輸入通知內容", 2200, true); return; }
  setSending(true);
  try {
    await sendPush({ targetUid: target, title, content });
    $("pContent").value = "";
    toast("已發送通知");
  } catch (ex) {
    toast(ex.message || "發送失敗，請稍後再試", 4200, true);
  } finally { setSending(false); }
}

$("board").addEventListener("click", (e) => {
  const to = e.target.closest("[data-to]");
  if (to && !sending) {
    target = to.dataset.to;
    $("pTargets").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.to === target));
    return;
  }
  const q = e.target.closest("[data-q]");
  if (q && !sending) {
    const c = $("pContent"); c.value = QUICK[Number(q.dataset.q)] || ""; syncSend();
    return;
  }
  const n = e.target.closest("[data-n]");
  if (n) { onNotify(n.dataset.n); return; }
  if (e.target.closest("#pSend")) onSend();
});
$("board").addEventListener("input", (e) => { if (e.target.id === "pContent") syncSend(); });
// 輸入時鍵盤會蓋住下半部：聚焦後把欄位捲到可見範圍
document.addEventListener("focusin", (e) => {
  const t = e.target;
  if (t && t.matches && t.matches(".pfld")) setTimeout(() => { if (t.isConnected) t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 320);
});

/* ---------------- 左側欄（電腦版顯示） ---------------- */
const root = new URL("../../", location.href);
$("sideList").innerHTML = visibleApps((a) => new URL(a.url, root).pathname === location.pathname).map(({ name, icon, url }) => {
  const href = new URL(url, root), here = href.pathname === location.pathname;
  return `<li><a href="${esc(href.href)}"${here ? ' aria-current="page" class="on"' : ""}><img src="${esc(new URL(icon, root).href)}" alt="" width="28" height="28">${esc(name)}</a></li>`;
}).join("");
const SECS = [["secApps", "sideList"], ["secAcct", "sideAcct"]];
const setSection = (openId) => SECS.forEach(([btn, box]) => {
  const on = btn === openId;
  $(btn).setAttribute("aria-expanded", on);
  $(btn).classList.toggle("on", on);
  $(box).hidden = !on;
});
SECS.forEach(([btn], i) => $(btn).addEventListener("click", () => {
  const isOpen = $(btn).getAttribute("aria-expanded") === "true";
  setSection(isOpen ? SECS[1 - i][0] : btn);
}));
setSection("secApps");
$("logoutBtn").addEventListener("click", async () => {
  if (!AU || !confirm("確定要登出嗎？")) return;
  try { await AU.signOut(auth); location.replace("../../"); } catch (err) { toast(errText(err)); }
});

/* ---------------- 啟動 ---------------- */
function showState(msg, action = "") {
  $("board").hidden = true;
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
  me = user.uid;

  const snap = await F.getDoc(F.doc(db, "users", me));
  const prof = snap.data() || {};
  setBrand(user.displayName || prof.displayName || "", prof.photoURL || "");
  $("logoutBtn").disabled = false;
  const fid = prof.familyId || "";
  if (!fid) { // 只有綁定家庭 ID 才能使用
    showState("App 推送只能在家庭中使用\n請先回到首頁，點右上角帳號加入或建立家庭。", '<br><a href="../../">回到首頁</a>');
    return;
  }

  // 家庭成員清單（作為發送對象）；自己不列入
  const ms = await F.getDocs(F.query(F.collection(db, "users"), F.where("familyId", "==", fid)));
  members = ms.docs.filter((d) => d.id !== me)
    .map((d) => ({ uid: d.id, name: d.data().displayName || (d.data().email || "").split("@")[0] || "家人" }))
    .sort((x, y) => x.name.localeCompare(y.name, "zh-Hant"));

  $("state").hidden = true; $("board").hidden = false;
  ready = true;
  render();
  WP.sync(F, db, me).then(renderNotify); // 已允許通知時，靜默更新此裝置的推播憑證
}

window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); }); // iOS Safari 的「上一頁」會還原整個頁面：重新載入以取得最新成員與登入狀態

Promise.race([boot(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10000))])
  .catch((err) => {
    console.error(err);
    if (!ready) showState("無法連線，請檢查網路後重新整理。", '<br><a href="../../">回到首頁</a>');
  });
