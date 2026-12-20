// 換誰洗碗的常數與資料存取層（搬自 OurHome services/bowl/data.js，邏輯不變）。
// 差別只有「存哪裡」：OurHome 存全站共用的 Firestore 集合；這裡改存在自己的家庭 ID 底下（只有綁定家庭 ID 的帳號能讀寫）：
//   families/{家庭ID}/bowl_members/{成員id}、families/{家庭ID}/bowl_days/{YYYY-MM-DD}、families/{家庭ID}/bowl_settings/view
// 兩個集合：bowl_members（成員，文件 id = 成員 id）、bowl_days（排班，文件 id = 日期 YYYY-MM-DD）。
import {
  daysGrid, MAX_AHEAD, ymd, nextPerson, toggleTask, toggleOff, isEmptyDay, autoSchedule, clearFuture,
  checkMemberPatch, checkRemove, checkNewMember,
} from "./engine.js";

export const MEMBER_EMOJIS = ["🐮", "🐯", "🐰", "🐶", "🐱", "🐻", "🐼", "🦊", "🐸", "🐵", "🐷", "🐧"];
export const MEMBER_COLORS = ["#2563eb", "#e11d48", "#059669", "#7c3aed", "#ea580c", "#0891b2", "#be185d", "#4d7c0f"];
export const VACATION_COLOR = "#d97706";

// 預設成員取自原型 bowl.html（牛牛、虎虎）
const seedMembers = () => [
  { id: "m-niuniu", name: "牛牛", emoji: "🐮", color: MEMBER_COLORS[0], chore: true, canView: true },
  { id: "m-huhu", name: "虎虎", emoji: "🐯", color: MEMBER_COLORS[1], chore: true, canView: true },
];

// ---------- 家庭資料倉庫（對應 OurHome core/repo.js 的 server 倉庫，只留這裡用得到的部分）----------
const clone = (o) => JSON.parse(JSON.stringify(o));
const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("連線逾時，請確認網路後再試")), ms))]);
const changeCbs = new Set();
const notifyAll = () => changeCbs.forEach((fn) => fn());
export const onBowlChange = (fn) => { changeCbs.add(fn); return () => changeCbs.delete(fn); }; // 伺服器同步 / 其他家人修改時通知畫面

function createRepo({ name, prefix, sort = byCreated }) {
  let rows = [];
  let remote = null; // { sdk, db, col, unsub, ready }
  const newId = () => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const repo = {
    name,
    isRemote: () => !!remote,
    // 綁定到 families/{家庭ID}/{name}，並用 onSnapshot 即時同步
    bind(sdk, db, familyId) {
      if (remote) { try { remote.unsub(); } catch (e) { /* ignore */ } remote = null; }
      const col = sdk.collection(db, "families", familyId, name);
      rows = [];
      let ok, fail, done = false;
      const ready = new Promise((res, rej) => { ok = res; fail = rej; });
      ready.catch(() => {}); // 錯誤由 list() / bind 回傳值處理
      const unsub = sdk.onSnapshot(col, (snap) => {
        rows = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
        rows.sort(sort);
        if (!done) { done = true; ok(); }
        notifyAll();
      }, (err) => { if (!done) { done = true; fail(err); } });
      remote = { sdk, db, col, unsub, ready };
      return ready;
    },
    unbind() {
      if (remote) { try { remote.unsub(); } catch (e) { /* ignore */ } }
      remote = null; rows = [];
    },
    async list() { if (remote) await remote.ready; return rows.map(clone); },
    async get(id) { if (remote) await remote.ready; const r = rows.find((x) => x.id === id); return r ? clone(r) : null; },
    async save(rec) {
      const r = clone(rec);
      if (!r.id) r.id = newId();
      if (!r.createdAt) r.createdAt = Date.now();
      if (!remote) throw new Error("尚未連上伺服器 Firebase");
      await remote.ready;
      await withTimeout(remote.sdk.setDoc(remote.sdk.doc(remote.col, r.id), r), 15000);
      return clone(r);
    },
    async remove(id) {
      if (!remote) throw new Error("尚未連上伺服器 Firebase");
      await remote.ready;
      await withTimeout(remote.sdk.deleteDoc(remote.sdk.doc(remote.col, id)), 15000);
    },
    async clear() { await repo.removeMany((await repo.list()).map((r) => r.id)); },
    async removeMany(ids) {
      if (!ids.length || !remote) return;
      await remote.ready;
      const { sdk } = remote;
      for (let i = 0; i < ids.length; i += 400) {
        const batch = sdk.writeBatch(remote.db);
        ids.slice(i, i + 400).forEach((id) => batch.delete(sdk.doc(remote.col, id)));
        await withTimeout(batch.commit(), 20000);
      }
    },
    // 備份還原 / 覆蓋儲存用：依 id 新增或覆蓋，不會刪除其他資料
    async importMany(list) {
      if (!remote) throw new Error("尚未連上伺服器 Firebase");
      const items = list.map((x) => ({ ...clone(x), id: x.id || newId(), createdAt: x.createdAt || Date.now() }));
      await remote.ready;
      const { sdk } = remote;
      for (let i = 0; i < items.length; i += 400) {
        const batch = sdk.writeBatch(remote.db);
        items.slice(i, i + 400).forEach((r) => batch.set(sdk.doc(remote.col, r.id), r));
        await withTimeout(batch.commit(), 20000);
      }
      return items.length;
    },
  };
  return repo;
}

// 伺服器上每天一份文件 bowl_days/<日期>：{ id, date, clear, wash, off, createdAt }。
//   clear / wash 存成員的圖示（🐮 牛牛、🐯 虎虎…），沒安排是 ""；off = 是否休假（休假時 clear / wash 為 ""）。
const toDoc = (dateStr, r, members, createdAt = Date.now()) => {
  const icon = (id) => (r.off ? "" : (members.find((m) => m.id === id) || {}).emoji || "");
  return { id: dateStr, date: dateStr, clear: icon(r.clear), wash: icon(r.wash), off: !!r.off, createdAt };
};
const fromDoc = (d, members) => {
  const pick = (v) => (members.find((m) => m.emoji === v) || {}).id || (members.find((m) => m.id === v) || {}).id || null; // 也相容舊格式（直接存成員 id）
  if (d.off || (d.clear === "🏖️" && d.wash === "🏖️")) return { clear: null, wash: null, off: true };
  return { clear: pick(d.clear), wash: pick(d.wash), off: false };
};
const isTidy = (d, members) => {
  const t = toDoc(d.id, fromDoc(d, members), members, d.createdAt);
  return !!d.createdAt && typeof d.off === "boolean" && ["id", "date", "clear", "wash", "off"].every((k) => d[k] === t[k]) && Object.keys(d).length === 6;
};

const membersRepo = createRepo({ name: "bowl_members", prefix: "m", sort: (a, b) => (a.idx || 0) - (b.idx || 0) });
const daysRepo = createRepo({ name: "bowl_days", prefix: "d", sort: (a, b) => (a.id < b.id ? -1 : 1) });
// 畫面參數（目前：往後顯示到「今天 + N 天」）：存在 bowl_settings/view，全家共用
const settingsRepo = createRepo({ name: "bowl_settings", prefix: "s", sort: (a, b) => (a.id < b.id ? -1 : 1) });

const fail = (msg) => { throw new Error(msg); };
const order = (members) => members.filter((m) => m.chore).map((m) => m.id);

async function current() {
  const [members, days] = await Promise.all([membersRepo.list(), daysRepo.list()]);
  const records = {};
  days.forEach((d) => { records[d.id] = fromDoc(d, members); });
  return { members, records, days };
}

// 把「改完的 records」與「改之前的 records」做比對，只寫入有變動的日子
async function commitRecords(next, prev) {
  const [members, rows] = await Promise.all([membersRepo.list(), daysRepo.list()]);
  const made = new Map(rows.map((x) => [x.id, x.createdAt])); // 已存在的日子保留原本的 createdAt
  for (const d of Object.keys(prev)) if (!next[d]) await daysRepo.remove(d);
  for (const [d, r] of Object.entries(next)) {
    if (JSON.stringify(prev[d]) !== JSON.stringify(r)) await daysRepo.save(toDoc(d, r, members, made.get(d) || Date.now()));
  }
}

function put(map, dateStr, rec) {
  if (isEmptyDay(rec)) delete map[dateStr];
  else map[dateStr] = rec;
}

// 這個家庭第一次使用（成員集合是空的）時，寫入預設成員，之後家人共用同一份
async function ensureSeed() {
  if (!membersRepo.isRemote()) return;
  if ((await membersRepo.list()).length === 0) await membersRepo.importMany(seedMembers().map((m, i) => ({ ...m, idx: i })));
}

// 舊格式（欄位不齊、clear/wash 存成員 id）的日子文件，整理成標準格式；整理過就不會再動
async function tidyDays() {
  if (!daysRepo.isRemote()) return;
  const [members, rows] = await Promise.all([membersRepo.list(), daysRepo.list()]);
  for (const d of rows) if (!isTidy(d, members)) await daysRepo.save(toDoc(d.id, fromDoc(d, members), members, d.createdAt || Date.now()));
}

function stripFuture(records, id) {
  const today = ymd();
  const next = clone(records);
  for (const [d, r] of Object.entries(next)) {
    if (d < today) continue;
    put(next, d, { ...r, clear: r.clear === id ? null : r.clear, wash: r.wash === id ? null : r.wash });
  }
  return next;
}

export const bowlApi = {
  // 綁定家庭 ID：連上 families/{家庭ID} 底下的三個集合；回傳連線完成的 Promise（失敗會 reject，例如 Firestore 規則沒開放）
  bind: (sdk, db, familyId) => Promise.all([membersRepo, daysRepo, settingsRepo].map((r) => r.bind(sdk, db, familyId))),
  unbind: () => { [membersRepo, daysRepo, settingsRepo].forEach((r) => r.unbind()); },

  load: async () => {
    await ensureSeed();
    await tidyDays();
    const view = await settingsRepo.get("view");
    return { ...clone(await current()), ahead: Number(view && view.ahead) || 0 };
  },
  synced: () => daysRepo.isRemote() && membersRepo.isRemote() && settingsRepo.isRemote(), // 是否已連上伺服器 Firebase
  setAhead: async (n) => { await settingsRepo.save({ id: "view", ahead: Math.max(0, Math.min(MAX_AHEAD, Math.round(n))) }); },

  // 把畫面上的排班一次存進伺服器（只寫有變動的日子；畫面停手 1.5 秒後由 bowl.js 呼叫）
  saveAll: async ({ records, ahead }) => {
    const { records: prev } = await current();
    await commitRecords(clone(records), prev);
    const view = await settingsRepo.get("view");
    if ((Number(view && view.ahead) || 0) !== (ahead || 0)) await bowlApi.setAhead(ahead || 0);
  },

  // 覆蓋儲存：先刪掉伺服器上整個「換誰洗碗」資料（日子、成員、畫面參數），再存入傳進來的目前資料
  overwrite: async ({ members, records, ahead }) => {
    if (!bowlApi.synced()) fail("尚未連上伺服器 Firebase");
    await daysRepo.clear();
    await membersRepo.clear();
    await settingsRepo.clear();
    await membersRepo.importMany(clone(members));
    await daysRepo.importMany(Object.entries(records).map(([d, r]) => toDoc(d, r, members)));
    if (ahead) await bowlApi.setAhead(ahead);
  },

  toggleTask: async (dateStr, task, id) => {
    if (dateStr < ymd()) fail("歷史紀錄不能修改");
    const { members, records } = await current();
    if (!members.some((m) => m.id === id && m.chore)) fail("這位成員目前沒有參與輪值");
    const next = clone(records);
    put(next, dateStr, toggleTask(records[dateStr], task, id));
    await commitRecords(next, records);
  },
  toggleOff: async (dateStr) => {
    if (dateStr < ymd()) fail("歷史紀錄不能修改");
    const { records } = await current();
    const next = clone(records);
    put(next, dateStr, toggleOff(records[dateStr]));
    await commitRecords(next, records);
  },
  autoSchedule: async (ahead) => {
    const { members, records } = await current();
    await commitRecords(autoSchedule(daysGrid(new Date(), ahead), clone(records), order(members)), records);
  },
  clearFuture: async (ahead) => {
    const { records } = await current();
    await commitRecords(clearFuture(daysGrid(new Date(), ahead), clone(records)), records);
  },

  addMember: async ({ name, emoji }) => {
    const { members } = await current();
    const r = checkNewMember(members, { name, emoji });
    if (r.error) fail(r.error);
    const color = MEMBER_COLORS.find((c) => !members.some((m) => m.color === c)) || MEMBER_COLORS[members.length % MEMBER_COLORS.length];
    const idx = members.reduce((mx, m) => Math.max(mx, m.idx == null ? 0 : m.idx), -1) + 1;
    await membersRepo.save({ id: "m" + Date.now() + Math.random().toString(36).slice(2, 5), name: r.name, emoji, color, chore: true, canView: true, idx });
  },
  updateMember: async (id, patch, actorId) => {
    const { members, records } = await current();
    const err = checkMemberPatch(members, id, patch, actorId);
    if (err) fail(err);
    const m = members.find((x) => x.id === id);
    await membersRepo.save({ ...m, ...patch });
    if (patch.chore === false) await commitRecords(stripFuture(records, id), records); // 退出輪值：今天起的指派一併清掉，歷史保留
  },
  removeMember: async (id, actorId) => {
    const { members, records } = await current();
    const err = checkRemove(members, id, actorId);
    if (err) fail(err);
    await membersRepo.remove(id);
    await commitRecords(stripFuture(records, id), records); // 歷史保留（畫面顯示「已移除」）
  },
};
