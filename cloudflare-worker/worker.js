// DailyAid 推播中繼 Worker（Cloudflare Workers，Module 格式）
// 角色：唯一持有 Firebase 服務帳戶私鑰的中繼站。驗證 Firebase ID Token → 以 Firestore 查出發送者真正的 familyId → 轉發 FCM 推播。
//
// 環境設定（Workers → Settings → Variables and Secrets）：
//   SERVICE_ACCOUNT_JSON  (Secret)  Firebase 服務帳戶金鑰 JSON 的完整內容（也可沿用名稱以 FIREBASE_SERVICE_ACCO 開頭的既有 Secret，不必重設）
//   FIREBASE_PROJECT_ID   (Text)    例如 ourhome-app-d472e
//   ALLOWED_ORIGIN        (Text，選填) 網頁版網域，例如 https://ccplus2561.github.io；可用逗號分隔多個，沒設定時為 *（僅建議開發測試）
//   ALLOWED_FAMILY_IDS    (Text，選填) 只開放特定家庭，逗號分隔；沒設定 = 不限制
//   （網頁／iOS 裝置的推播憑證存在 Firestore users/{uid}.webPushTokens，Worker 以 token 逐一發送）
//   TOPIC_PREFIX          (Text，選填) FCM 家庭 Topic 前綴，預設 family_（Topic = 前綴 + familyId，需與 Android 端訂閱的名稱一致）
//
// 網頁版送來的 JSON：{ action, targetUid, title, content }
//   action = DIRECT_NOTIFY：一對一／全體提醒（targetUid 為 "ALL" 代表全體家庭成員）
//   action = UPSERT / DELETE：公告欄更新（其餘欄位原樣轉成字串放進 data）
// familyId、senderUid 一律由 Worker 填入，不信任前端傳來的值。

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const ACTIONS = ["UPSERT", "DELETE", "DIRECT_NOTIFY"];
const ALL = "ALL";
const RESERVED = ["action", "familyId", "senderUid", "senderName", "targetUid", "title", "content"];
const MAX_TITLE = 40, MAX_CONTENT = 200, MAX_BODY = 16384;

let jwksCache = { keys: null, exp: 0 };
let gTokenCache = { token: "", exp: 0 };
let saKeyCache = null;

/* ---------- 小工具 ---------- */
const b64uToBytes = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
};
const bytesToB64u = (buf) => {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const textToB64u = (t) => bytesToB64u(new TextEncoder().encode(t));
const b64uToText = (s) => new TextDecoder().decode(b64uToBytes(s));
const list = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);

function corsHeaders(req, env) {
  const allow = list(env.ALLOWED_ORIGIN), origin = req.headers.get("Origin") || "";
  let o = "*";
  if (allow.length && allow.indexOf("*") < 0) o = allow.indexOf(origin) >= 0 ? origin : allow[0];
  return {
    "Access-Control-Allow-Origin": o,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
const reply = (req, env, status, obj) => new Response(obj === null ? null : JSON.stringify(obj), {
  status, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, corsHeaders(req, env)),
});
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/* ---------- 驗證 Firebase ID Token（RS256，金鑰來自 Google 公開 JWKS） ---------- */
async function getJwks() {
  const now = Date.now();
  if (jwksCache.keys && jwksCache.exp > now) return jwksCache.keys;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error("JWKS fetch failed");
  const m = /max-age=(\d+)/.exec(res.headers.get("Cache-Control") || "");
  jwksCache = { keys: (await res.json()).keys || [], exp: now + (m ? Number(m[1]) : 3600) * 1000 };
  return jwksCache.keys;
}

async function verifyIdToken(token, env) {
  const bad = () => new HttpError(401, "登入驗證失敗，請重新登入");
  const parts = token.split(".");
  if (parts.length !== 3) throw bad();
  let header, payload;
  try { header = JSON.parse(b64uToText(parts[0])); payload = JSON.parse(b64uToText(parts[1])); } catch (e) { throw bad(); }
  if (header.alg !== "RS256" || !header.kid) throw bad();
  const jwk = (await getJwks()).find((k) => k.kid === header.kid);
  if (!jwk) throw bad();
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uToBytes(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) throw bad();
  const now = Math.floor(Date.now() / 1000), pid = env.FIREBASE_PROJECT_ID;
  if (!(payload.exp > now) || !(payload.iat <= now + 300) || !(payload.auth_time <= now + 300)) throw bad();
  if (payload.aud !== pid || payload.iss !== "https://securetoken.google.com/" + pid) throw bad();
  if (typeof payload.sub !== "string" || !payload.sub) throw bad();
  return payload.sub; // senderUid
}

/* ---------- 服務帳戶 → Google OAuth 存取權杖（讀 Firestore、送 FCM 用） ---------- */
async function getGoogleToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (gTokenCache.token && gTokenCache.exp - 60 > now) return gTokenCache.token;
  // 服務帳戶金鑰：優先用 SERVICE_ACCOUNT_JSON，沒有就用名稱以 FIREBASE_SERVICE_ACCO 開頭的 Secret（目前線上已有）
  const saName = env.SERVICE_ACCOUNT_JSON ? "SERVICE_ACCOUNT_JSON" : Object.keys(env).find((k) => k.indexOf("FIREBASE_SERVICE_ACCO") === 0);
  if (!saName) throw new Error("missing service account secret");
  const sa = JSON.parse(env[saName]);
  if (!saKeyCache) {
    const der = b64uToBytes(sa.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
    saKeyCache = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  }
  const head = textToB64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = textToB64u(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", saKeyCache, new TextEncoder().encode(head + "." + claim));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + head + "." + claim + "." + bytesToB64u(sig),
  });
  const j = await res.json();
  if (!res.ok || !j.access_token) throw new Error("Google token failed: " + JSON.stringify(j));
  gTokenCache = { token: j.access_token, exp: now + Number(j.expires_in || 3600) };
  return gTokenCache.token;
}

// 讀 users/{uid}（用 Worker 權限，不受前端影響）；不存在回傳 null
async function getUser(uid, env) {
  const res = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/databases/(default)/documents/users/" + encodeURIComponent(uid), {
    headers: { Authorization: "Bearer " + await getGoogleToken(env) },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("Firestore read failed: " + res.status);
  const f = (await res.json()).fields || {};
  const s = (k) => (f[k] && f[k].stringValue) || "";
  return { familyId: s("familyId"), displayName: s("displayName"), email: s("email"), tokens: tokensOf(f) };
}

// users 文件中的網頁推播憑證（iOS／網頁版裝置，由前端寫入 webPushTokens 陣列）
const tokensOf = (f) => ((f.webPushTokens && f.webPushTokens.arrayValue && f.webPushTokens.arrayValue.values) || []).map((v) => v.stringValue).filter(Boolean);

// 查同家庭所有成員：回傳 [{ uid, tokens }]
async function getFamilyTokens(familyId, env) {
  const res = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/databases/(default)/documents:runQuery", {
    method: "POST",
    headers: { Authorization: "Bearer " + await getGoogleToken(env), "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "users" }],
      where: { fieldFilter: { field: { fieldPath: "familyId" }, op: "EQUAL", value: { stringValue: familyId } } },
      limit: 50,
    } }),
  });
  if (!res.ok) throw new Error("Firestore query failed: " + res.status);
  return (await res.json()).filter((r) => r.document).map((r) => ({ uid: r.document.name.split("/").pop(), tokens: tokensOf(r.document.fields || {}) }));
}

// 移除失效的憑證（使用者已解除安裝／關閉通知）
async function removeToken(uid, token, env) {
  const doc = "projects/" + env.FIREBASE_PROJECT_ID + "/databases/(default)/documents/users/" + uid;
  await fetch("https://firestore.googleapis.com/v1/" + doc.split("/documents/")[0] + "/documents:commit", {
    method: "POST",
    headers: { Authorization: "Bearer " + await getGoogleToken(env), "Content-Type": "application/json" },
    body: JSON.stringify({ writes: [{ transform: { document: doc, fieldTransforms: [{ fieldPath: "webPushTokens", removeAllFromArray: { values: [{ stringValue: token }] } }] } }] }),
  });
}

// 送給網頁（iOS）裝置：逐一以 token 發送；回傳成功數量
async function sendWeb(targets, data, env) {
  const gt = await getGoogleToken(env);
  let ok = 0;
  await Promise.all(targets.map(async ({ uid, token }) => {
    const res = await fetch("https://fcm.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/messages:send", {
      method: "POST",
      headers: { Authorization: "Bearer " + gt, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { token, data, webpush: { headers: { TTL: "3600", Urgency: "high" } } } }),
    });
    if (res.ok) { ok++; return; }
    const txt = await res.text();
    console.error("FCM web error", res.status, txt);
    if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(txt)) { try { await removeToken(uid, token, env); } catch (e) {} }
  }));
  return ok;
}

/* ---------- 主流程 ---------- */
async function handle(req, env) {
  if (req.method !== "POST") throw new HttpError(405, "只接受 POST");
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("Authorization") || "");
  if (!m) throw new HttpError(401, "缺少登入憑證");
  const senderUid = await verifyIdToken(m[1].trim(), env);

  const raw = await req.text();
  if (raw.length > MAX_BODY) throw new HttpError(400, "內容過長");
  let body;
  try { body = JSON.parse(raw); } catch (e) { throw new HttpError(400, "內容格式不正確"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "內容格式不正確");
  const action = String(body.action || "");
  if (ACTIONS.indexOf(action) < 0) throw new HttpError(400, "不支援的動作");

  // familyId 一律以 Firestore 查到的為準，不使用前端傳來的值
  const sender = await getUser(senderUid, env);
  const familyId = sender && sender.familyId;
  if (!familyId) throw new HttpError(403, "尚未加入家庭，無法發送通知");
  const allowed = list(env.ALLOWED_FAMILY_IDS);
  if (allowed.length && allowed.indexOf(familyId) < 0) throw new HttpError(403, "此家庭尚未開放App 推送");
  if (!/^[A-Za-z0-9_.~%-]+$/.test(familyId)) throw new HttpError(403, "家庭 ID 格式不支援推播");

  const data = {};
  let ttl = "";
  let webTargets = []; // 要送到網頁（iOS）裝置的對象
  if (action === "DIRECT_NOTIFY") {
    const title = String(body.title || "").trim().slice(0, MAX_TITLE) || "生活小幫手";
    const content = String(body.content || "").trim();
    if (!content) throw new HttpError(400, "請輸入通知內容");
    if (Array.from(content).length > MAX_CONTENT) throw new HttpError(400, "通知內容最多 " + MAX_CONTENT + " 字");
    const targetUid = String(body.targetUid || ALL);
    if (targetUid !== ALL) { // 指定對象：必須也在同一個家庭
      const t = await getUser(targetUid, env);
      if (!t || t.familyId !== familyId) throw new HttpError(403, "對象不在同一個家庭");
      webTargets = t.tokens.map((token) => ({ uid: targetUid, token }));
    } else { // 全體：同家庭成員（不含發送者自己）
      (await getFamilyTokens(familyId, env)).forEach((u) => { if (u.uid !== senderUid) u.tokens.forEach((token) => webTargets.push({ uid: u.uid, token })); });
    }
    data.title = title; data.content = content; data.targetUid = targetUid;
    ttl = "3600s"; // 提醒通知超過 1 小時就不必再補送
  } else {
    // 公告欄更新：其餘欄位原樣放進 data（FCM data 值必須是字串）
    Object.keys(body).slice(0, 30).forEach((k) => {
      if (RESERVED.indexOf(k) >= 0 || !/^[A-Za-z0-9_]{1,40}$/.test(k)) return;
      const v = body[k];
      data[k] = (typeof v === "string" ? v : JSON.stringify(v == null ? "" : v)).slice(0, 3500);
    });
  }
  data.action = action;
  data.familyId = familyId;
  data.senderUid = senderUid;
  data.senderName = sender.displayName || (sender.email || "").split("@")[0] || "家人";

  const android = { priority: "HIGH" }; // 待機中也盡量即時送達
  if (ttl) android.ttl = ttl;
  const res = await fetch("https://fcm.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/messages:send", {
    method: "POST",
    headers: { Authorization: "Bearer " + await getGoogleToken(env), "Content-Type": "application/json" },
    body: JSON.stringify({ message: { topic: (env.TOPIC_PREFIX || "family_") + familyId, data, android } }),
  });
  let webOk = 0;
  if (webTargets.length) { try { webOk = await sendWeb(webTargets, data, env); } catch (e) { console.error("web push failed", e); } }
  console.log("DIRECT/web push", action, "網頁裝置數:", webTargets.length, "送達:", webOk); // 除錯用：到 Cloudflare Logs 可看到有幾個網頁裝置、成功幾個
  if (!res.ok) {
    console.error("FCM error", res.status, await res.text());
    if (!webOk) throw new HttpError(502, "推播服務暫時無法使用，請稍後再試"); // Android 與網頁都沒送成功才算失敗
  }
  return { ok: true, action };
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return reply(req, env, 204, null); // CORS 預檢
    try {
      return reply(req, env, 200, await handle(req, env));
    } catch (e) {
      if (e instanceof HttpError) return reply(req, env, e.status, { ok: false, error: e.message });
      console.error(e);
      return reply(req, env, 500, { ok: false, error: "伺服器發生錯誤，請稍後再試" });
    }
  },
};
