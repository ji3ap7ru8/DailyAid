// 應用程式清單（首頁與各應用程式頁的左側欄共用）
// 之後新增功能：在此加入 { name: "名稱", icon: "assets/xxx.png", url: "apps/xxx/" }（路徑相對於網站根目錄）
// family: true = 家庭模式專用（有家庭 ID 才顯示並啟用；沒有家庭 ID 時整個隱藏。應用程式頁本身也會再檢查一次）
export const APPS = [
  { name: "公告欄", icon: "assets/icon-notice.png", url: "apps/notice/", family: true },
  { name: "家庭行程", icon: "assets/icon-calendar.png", url: "apps/calendar/", family: true }, // 家庭行程：讀寫 Google 日曆（透過 apps-script/Calendar.gs），設定存在 families/{家庭ID}/settings/calendar
  { name: "生活卡", icon: "assets/icon-lifecard.png", url: "apps/lifecard/", family: true },
  { name: "LINE 推送", icon: "assets/icon-linepush.png", url: "apps/linepush/", family: true }, // LINE 推送：資料（中繼站、Bot Token、接收對象）存在家庭 ID 內，需要綁定家庭 ID
  { name: "App 推送", icon: "assets/icon-push.png", url: "apps/push/", family: true }, // App 推送：可發送通知給家人，iPhone（加入主畫面）、電腦瀏覽器與 Android App 皆可接收；需要綁定家庭 ID
  { name: "換誰洗碗", icon: "assets/icon-bowl.png", url: "apps/bowl/", family: true }, // 換誰洗碗（由 OurHome 搬來）：成員與排班存在家庭 ID 內（families/{家庭ID}/bowl_*），需要綁定家庭 ID；發送用家庭設定的 LINE Notify
  { name: "家庭定位", icon: "assets/icon-location.webp", url: "apps/location/", family: true }, // 家庭定位：families/{家庭ID}/locations/{uid}，需要綁定家庭 ID
  { name: "值班表", icon: "assets/icon-duty.png", url: "apps/duty/" }, // 值班表：不需綁定家庭 ID；有綁定則家人可互相查看、編輯
  { name: "我的筆記", icon: "assets/icon-memo.png", url: "apps/memo/" }, // 我的筆記、記帳本：各自獨立的應用程式，不需要綁定家庭 ID（資料存本機，登入後同步到自己的帳號）
  { name: "記帳本", icon: "assets/icon-ledger.png", url: "apps/ledger/" },
  { name: "計時器", icon: "assets/icon-timer.png", url: "apps/timer/" }, // 計時器、碼表、計算機、翻譯機：不需要綁定家庭 ID
  { name: "碼表", icon: "assets/icon-stopwatch.png", url: "apps/stopwatch/" },
  { name: "計算機", icon: "assets/icon-calculator.png", url: "apps/calculator/" },
  { name: "翻譯機", icon: "assets/icon-translator.png", url: "apps/translator/" }, // 翻譯機：語音辨識／朗讀都在本機瀏覽器，不需要綁定家庭 ID
];

// 家庭模式 = 已綁定家庭 ID。首頁讀到帳號資料後記在本機，各頁左側欄與首頁據此決定要不要顯示家庭專用應用程式
const FAMILY_KEY = "dailyaid.family";
export const hasFamily = () => { try { return localStorage.getItem(FAMILY_KEY) === "1"; } catch (e) { return false; } };
export const setHasFamily = (on) => { try { if (on) localStorage.setItem(FAMILY_KEY, "1"); else localStorage.removeItem(FAMILY_KEY); } catch (e) { /* 無痕模式 */ } };
// keep：永遠保留的項目（例如目前所在的頁面）
// 排序：個人帳號底下的 users/{uid}.appOrder（網址陣列），本機也留一份讓各頁左側欄立即套用
const ORDER_KEY = "dailyaid.order";
export const getOrder = () => { try { const v = JSON.parse(localStorage.getItem(ORDER_KEY) || "null"); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
export const setOrder = (list) => { try { if (list && list.length) localStorage.setItem(ORDER_KEY, JSON.stringify(list)); else localStorage.removeItem(ORDER_KEY); } catch (e) { /* 無痕模式 */ } };
// 使用名稱：首頁讀到帳號資料後記在本機，各頁左側欄「Hi~ 名稱」顯示
const NAME_KEY = "dailyaid.name";
export const getName = () => { try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; } };
export const setName = (n) => { try { if (n) localStorage.setItem(NAME_KEY, n); else localStorage.removeItem(NAME_KEY); } catch (e) { /* 無痕模式 */ } };
export const visibleApps = (keep) => {
  const o = getOrder();
  const rank = (a) => { const i = o.indexOf(a.url); return i < 0 ? 1e6 + APPS.indexOf(a) : i; }; // 沒排過的（新功能）接在最後
  return APPS.filter((a) => !a.family || hasFamily() || (keep && keep(a))).sort((x, y) => rank(x) - rank(y));
};
// 大頭貼：只能存「圖片直接連結」（Firebase 免費方案不能存圖片檔），存在個人帳號 users/{uid}.photoURL，本機也留一份讓各頁立即顯示
const PHOTO_KEY = "dailyaid.photo";
export const okPhoto = (u) => /^https?:\/\/\S+$/i.test(u || "");
export const getPhoto = () => { try { const v = localStorage.getItem(PHOTO_KEY) || ""; return okPhoto(v) ? v : ""; } catch (e) { return ""; } };
export const setPhoto = (u) => { try { if (okPhoto(u)) localStorage.setItem(PHOTO_KEY, u); else localStorage.removeItem(PHOTO_KEY); } catch (e) { /* 無痕模式 */ } };
// 把元素畫成圓形大頭貼；沒有圖片（或圖片載入失敗）就顯示名稱第一個字
export const paintAvatar = (el, px, name, photo) => {
  el.style.cssText = "flex:none;width:" + px + "px;height:" + px + "px;border-radius:50%;overflow:hidden;display:grid;place-items:center;background:var(--tint,#2F62B8);color:var(--on,#fff);font-weight:800;line-height:1;font-size:" + Math.round(px * 0.45) + "px";
  el.textContent = "";
  const letter = () => { el.textContent = Array.from(name || "?")[0]; };
  if (!okPhoto(photo)) { letter(); return; }
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;border-radius:0";
  img.onerror = letter;
  img.src = photo;
  el.append(img);
};
// 各頁左側欄最上方：「Hi~ 名稱」＋大頭貼
export const renderBrand = () => {
  if (typeof document === "undefined") return;
  const name = getName() || "使用者", photo = getPhoto();
  Array.prototype.forEach.call(document.querySelectorAll(".brand"), (el) => {
    const av = document.createElement("span"), t = document.createElement("span");
    paintAvatar(av, 40, name, photo);
    t.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    t.textContent = "Hi~ " + name;
    el.textContent = "";
    el.style.minWidth = "0";
    el.append(av, t);
  });
};
export const setBrand = (name, photo) => { setName(name); setPhoto(photo); renderBrand(); };
if (typeof document !== "undefined") { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderBrand); else renderBrand(); }
