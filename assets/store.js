// 我的筆記／記帳本共用的資料倉庫：不需要綁定家庭 ID，登入與否都能用。
//   1. 資料先存在這台裝置（localStorage），開啟立刻可用、離線也能用。
//   2. 已登入時，同步到 Firestore：user_data/{uid}/{name}/{id}（只有本人讀寫，家人看不到）。
// iOS Safari 相容：不使用 ?. ?? .at() replaceAll 邏輯指派運算子 structuredClone 選擇性 catch 綁定。
import { firebaseConfig } from "./firebase-config.js";

const V = "https://www.gstatic.com/firebasejs/10.12.2";
let conn = null;

function connect() {
  if (conn) return conn;
  conn = Promise.all(["app", "auth", "firestore"].map((n) => import(V + "/firebase-" + n + ".js"))).then((m) => {
    const app = m[0].initializeApp(firebaseConfig);
    const auth = m[1].getAuth(app);
    return new Promise((res) => {
      const off = m[1].onAuthStateChanged(auth, (u) => { off(); res({ F: m[2], db: m[2].getFirestore(app), user: u }); });
    });
  });
  return conn;
}

const readJson = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key) || "null"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
};
const writeJson = (key, val) => {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 無痕模式或容量滿了：只剩雲端同步 */ }
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const noop = () => {};

/** status：local 只存本機 / syncing 連線中 / cloud 已同步 / nologin 尚未登入 / denied 雲端沒有權限 / error 連線失敗 */
export function createStore(opt) {
  const name = opt.name, prefix = opt.prefix || name.charAt(0);
  const LK = "dailyaid." + name, DK = LK + ".del";
  let rows = readJson(LK), dels = readJson(DK);
  let col = null, F = null, unsub = null, first = true, status = "local";
  const cbs = [], scbs = [];

  const persist = () => { writeJson(LK, rows); writeJson(DK, dels); };
  const notify = () => cbs.forEach((fn) => fn());
  const setStatus = (s) => { status = s; scbs.forEach((fn) => fn(s)); };
  const newId = () => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const plain = (r) => { const c = clone(r); delete c._p; return c; }; // _p = 還沒確認寫進雲端（只留在本機）
  const failed = (err) => setStatus(err && err.code === "permission-denied" ? "denied" : "error");

  // 第一次收到雲端資料：本機「還沒上傳」的補上去、本機已刪除的從雲端刪掉；本機有但雲端沒有、且已同步過的代表別台裝置刪了
  function reconcile(remote) {
    const byId = {};
    remote.forEach((r) => { byId[r.id] = r; });
    let merged = remote.slice();
    dels.forEach((id) => {
      if (byId[id]) { F.deleteDoc(F.doc(col, id)).catch(noop); merged = merged.filter((r) => r.id !== id); }
    });
    dels = [];
    rows.forEach((l) => {
      const r = byId[l.id];
      if (!r) {
        if (l._p) { F.setDoc(F.doc(col, l.id), plain(l)).catch(failed); merged.push(l); }
      } else if ((l.updatedAt || 0) > (r.updatedAt || 0)) {
        F.setDoc(F.doc(col, l.id), plain(l)).catch(failed);
        merged = merged.map((x) => (x.id === l.id ? l : x));
      }
    });
    rows = merged;
  }

  function start() {
    setStatus("syncing");
    connect().then((c) => {
      if (!c.user) { setStatus("nologin"); return; }
      F = c.F;
      col = F.collection(c.db, "user_data", c.user.uid, name);
      unsub = F.onSnapshot(col, (snap) => {
        const remote = snap.docs.map((d) => {
          const o = d.data();
          o.id = d.id;
          if (d.metadata.hasPendingWrites) o._p = 1;
          return o;
        });
        if (first) { first = false; reconcile(remote); } else rows = remote;
        persist();
        setStatus("cloud");
        notify();
      }, failed);
    }).catch(() => setStatus("error"));
  }
  function stop() {
    if (unsub) { try { unsub(); } catch (e) { /* ignore */ } }
    unsub = null; col = null; first = true;
  }

  start();
  // iOS Safari 的「上一頁」會還原整個頁面（bfcache）：離開時中斷監聽，還原時重新連線
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", (e) => { if (e.persisted) { rows = readJson(LK); dels = readJson(DK); notify(); start(); } });

  return {
    list: () => rows.map(plain),
    count: () => rows.length,
    status: () => status,
    onChange: (fn) => { cbs.push(fn); },
    onStatus: (fn) => { scbs.push(fn); },
    save(rec) {
      const r = clone(rec), now = Date.now();
      if (!r.id) r.id = newId();
      const old = rows.filter((x) => x.id === r.id)[0];
      r.createdAt = r.createdAt || (old && old.createdAt) || now;
      r.updatedAt = now;
      r._p = 1;
      const i = rows.findIndex((x) => x.id === r.id);
      if (i >= 0) rows[i] = r; else rows.push(r);
      persist();
      notify();
      if (col) F.setDoc(F.doc(col, r.id), plain(r)).catch(failed); // 不等待網路：離線也能立刻記下
      return plain(r);
    },
    remove(id) {
      rows = rows.filter((x) => x.id !== id);
      if (dels.indexOf(id) < 0) dels.push(id);
      persist();
      notify();
      if (col) F.deleteDoc(F.doc(col, id)).then(() => { dels = dels.filter((x) => x !== id); persist(); }).catch(failed);
    },
  };
}
