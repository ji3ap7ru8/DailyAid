import { firebaseConfig, vapidKey } from "./firebase-config.js";

// 網頁推播（接收端）— 狀態判斷、開啟／關閉、裝置 token 存到 Firestore users/{uid}.webPushTokens。
// iOS 限制：iOS 16.4 以上，且必須「加入主畫面」後從主畫面圖示開啟，才有 PushManager；並且要在使用者點擊按鈕時才能要求權限。
const V = "https://www.gstatic.com/firebasejs/10.12.2";
const KEY = "dailyaid-webpush-token";

export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () => navigator.standalone === true || (window.matchMedia && matchMedia("(display-mode: standalone)").matches);

const store = {
  get() { try { return localStorage.getItem(KEY) || ""; } catch (e) { return ""; } },
  set(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) {} },
};

// 回傳：needA2HS 尚未加入主畫面 / unsupported 系統或瀏覽器不支援 / nokey 尚未設定 VAPID / denied 已拒絕 / default 尚未開啟 / on 已開啟
export function getStatus() {
  const hasApi = "serviceWorker" in navigator && "Notification" in window && "PushManager" in window;
  if (isIOS() && !isStandalone()) return "needA2HS";
  if (!hasApi) return "unsupported";
  if (!vapidKey) return "nokey";
  const p = Notification.permission;
  if (p === "denied") return "denied";
  if (p === "granted" && store.get()) return "on";
  return "default";
}

let _m = null;
async function messaging() {
  if (_m) return _m;
  const [{ initializeApp, getApps, getApp }, M] = await Promise.all([import(`${V}/firebase-app.js`), import(`${V}/firebase-messaging.js`)]);
  if (!(await M.isSupported())) throw new Error("此瀏覽器不支援網頁推播");
  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  _m = { M, m: M.getMessaging(app) };
  return _m;
}

async function swReg() {
  const reg = await navigator.serviceWorker.register(new URL("../sw.js", import.meta.url).href); // 與全站共用同一個 Service Worker（sw.js）
  await navigator.serviceWorker.ready;
  return reg;
}

async function saveToken(F, db, uid, token, add) {
  const ref = F.doc(db, "users", uid);
  await F.updateDoc(ref, { webPushTokens: add ? F.arrayUnion(token) : F.arrayRemove(token) });
}

async function fetchToken() {
  const { M, m } = await messaging();
  const reg = await swReg();
  const token = await M.getToken(m, { vapidKey, serviceWorkerRegistration: reg });
  if (!token) throw new Error("無法取得推播憑證，請稍後再試");
  return token;
}

// 必須在使用者點擊按鈕的事件中呼叫（iOS 規定）
export async function enable(F, db, uid) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm;
  const token = await fetchToken();
  await saveToken(F, db, uid, token, true);
  const old = store.get();
  if (old && old !== token) { try { await saveToken(F, db, uid, old, false); } catch (e) {} }
  store.set(token);
  return "granted";
}

export async function disable(F, db, uid) {
  const old = store.get();
  try { const { M, m } = await messaging(); await M.deleteToken(m); } catch (e) {}
  if (old) { try { await saveToken(F, db, uid, old, false); } catch (e) {} }
  store.set("");
}

// 已允許時，每次開啟頁面靜默同步 token（token 可能被系統更新）
export async function sync(F, db, uid) {
  if (getStatus() === "denied" || Notification.permission !== "granted" || !vapidKey) return;
  try {
    const token = await fetchToken();
    if (token !== store.get()) { await saveToken(F, db, uid, token, true); store.set(token); }
  } catch (e) { console.warn("webpush sync", e); }
}

// 本機測試通知（不經過伺服器，用來確認系統有顯示通知）
export async function localTest() {
  const reg = await swReg();
  await reg.showNotification("生活小幫手", {
    body: "這是一則測試通知，看到代表通知功能正常 ✅",
    icon: new URL("../assets/icon-192.png", import.meta.url).href,
  });
}
