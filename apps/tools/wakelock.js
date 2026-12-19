// 螢幕喚醒鎖：計時中避免手機自動休眠（瀏覽器不支援時靜默略過；iOS 16.4 以上支援）。
// 多個功能可同時持有，全部放開才真正釋放；分頁切回前景時自動重新取得。
const holders = {};
let count = 0;
let lock = null;

function acquire() {
  if (!("wakeLock" in navigator) || lock || count === 0 || document.hidden) return;
  try {
    navigator.wakeLock.request("screen").then(function (l) {
      lock = l;
      lock.addEventListener("release", function () { lock = null; });
    }).catch(function () { lock = null; });
  } catch (e) { lock = null; }
}

export function wakeLockSupported() { return "wakeLock" in navigator; }

export function holdAwake(key) {
  if (!holders[key]) { holders[key] = true; count++; }
  acquire();
}

export function releaseAwake(key) {
  if (holders[key]) { delete holders[key]; count--; }
  if (count === 0 && lock) {
    try { lock.release().catch(function () {}); } catch (e) { /* ignore */ }
    lock = null;
  }
}

document.addEventListener("visibilitychange", function () {
  if (!document.hidden) acquire();
});
