// 應用程式清單（首頁與各應用程式頁的左側欄共用）
// 之後新增功能：在此加入 { name: "名稱", icon: "assets/xxx.png", url: "apps/xxx/" }（路徑相對於網站根目錄）
// family: true = 家庭模式專用（有家庭 ID 才顯示並啟用；沒有家庭 ID 時整個隱藏。應用程式頁本身也會再檢查一次）
export const APPS = [
  { name: "公告欄", icon: "assets/icon-notice.png", url: "apps/notice/", family: true },
  { name: "生活卡", icon: "assets/icon-lifecard.png", url: "apps/lifecard/", family: true },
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
export const visibleApps = (keep) => APPS.filter((a) => !a.family || hasFamily() || (keep && keep(a)));
