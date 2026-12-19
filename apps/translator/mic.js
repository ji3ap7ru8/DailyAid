// 麥克風／語音辨識工具（iOS Safari 相容：不使用 ?. ?? 與省略參數的 catch）。
//   ensureMic()    開始辨識「之前」先確認權限；回傳 null = 可以開始，字串 = 要顯示給使用者的原因
//   micErrMsg(err) 語音辨識／getUserMedia 的錯誤碼 → 白話說明；回傳 null = 可忽略（沒聲音、被中斷）
export const SR_CLASS = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;

const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
const isIOS = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1);

const blockedMsg = () =>
  isIOS
    ? "麥克風被封鎖：請到「設定 > Safari > 麥克風」改為允許；並確認「設定 > 一般 > 鍵盤」已開啟「啟用聽寫」，再重新整理網頁"
    : "麥克風被封鎖：請點網址列的鎖頭／設定圖示 → 網站設定 → 把「麥克風」改為允許，再重新整理網頁";

export function micErrMsg(err) {
  if (err === "not-allowed" || err === "service-not-allowed" || err === "NotAllowedError" || err === "SecurityError") return blockedMsg();
  if (err === "audio-capture" || err === "NotFoundError" || err === "OverconstrainedError") return "找不到麥克風：請確認裝置已接上，並在系統設定選為預設輸入裝置";
  if (err === "NotReadableError" || err === "AbortError") return "麥克風被其他程式佔用，請關閉後再試";
  if (err === "network") return "此瀏覽器的語音辨識服務無法連線，請改用 Safari、Chrome 或 Edge";
  if (err === "language-not-supported") return "此瀏覽器不支援這個語言的語音辨識";
  return null; // no-speech、aborted 等：不用打擾使用者
}

export function ensureMic() {
  if (!SR_CLASS) return Promise.resolve("此瀏覽器不支援語音辨識，請直接打字");
  if (typeof window !== "undefined" && window.isSecureContext === false) return Promise.resolve("語音功能需要使用 https:// 開頭的網址才能使用麥克風");
  // iPhone / iPad：getUserMedia 與語音辨識是兩次獨立詢問，先問會讓使用者連按兩次，直接開始辨識即可
  if (isIOS) return Promise.resolve(null);
  const askPermission = () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve(null);
    return navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => {
      s.getTracks().forEach((t) => t.stop());
      return null;
    }).catch((e) => {
      const name = e && e.name;
      if (name === "NotAllowedError" || name === "SecurityError") return "需要允許麥克風才能語音輸入：請在瀏覽器跳出的詢問視窗按「允許」；若沒看到視窗，" + blockedMsg().replace(/^麥克風被封鎖：/, "");
      return micErrMsg(name) || "無法開啟麥克風，請確認已允許權限";
    });
  };
  // 已經被明確封鎖：getUserMedia 不會再跳視窗，直接告訴使用者怎麼解除
  if (navigator.permissions && navigator.permissions.query) {
    return navigator.permissions.query({ name: "microphone" }).then((p) => (p && p.state === "denied" ? blockedMsg() : askPermission())).catch(askPermission);
  }
  return askPermission();
}
