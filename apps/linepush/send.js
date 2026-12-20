// 通用「發送到 LINE」：選發送對象（可複選）→ 再確認 → 經 Apps Script 中繼站送出。搬自 OurHome core/line-send.js，流程與功能不變。
// 設定（中繼站 URL、Bot Token、接收對象）來自家庭設定 > LINE Notify，存在 families/{家庭ID}/settings/lineNotify。
const ID = "lineSendDialog";
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 回傳實際發送的人數；失敗會 throw Error（訊息可直接顯示給使用者）
export async function sendLineMessages(cfg, userIds, messages) {
  const url = cfg.relayUrl, token = cfg.botToken;
  if (!url) throw new Error("尚未設定中繼站 URL（家庭設定 > LINE Notify）");
  if (!token) throw new Error("尚未設定 Bot Token（家庭設定 > LINE Notify）");
  // Apps Script 不支援 CORS 預檢，所以用 text/plain 送出 JSON
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action: "push", token, to: userIds, messages }),
  });
  let r;
  try { r = await res.json(); } catch (e) { throw new Error("中繼站回應異常（請確認網址與部署權限為「所有人」）"); }
  const ok = r.ok !== undefined ? r.ok : r.success; // 中繼站回 ok/sent 或 success/message 兩種格式都接受
  if (!ok) throw new Error(r.error || r.message || "發送失敗");
  if (typeof r.sent === "number") return r.sent;
  const m = /(\d+)/.exec(r.message || "");
  return m ? Number(m[1]) : userIds.length;
}

// 把 families/{家庭ID}/settings/lineNotify 讀到的資料整理成 { relayUrl, botToken, targets }（壞掉或重複的接收對象直接略過）；公告欄與 LINE 推送共用
export function parseLineCfg(d) {
  d = d || {};
  const url = typeof d.relayUrl === "string" ? d.relayUrl.trim() : "", tok = typeof d.botToken === "string" ? d.botToken.trim() : "", seen = new Set(), targets = [];
  (Array.isArray(d.targets) ? d.targets : []).forEach((x) => {
    const userId = String((x && (x.userId || x.botId)) || "").trim();
    if (!userId || /\s/.test(userId) || seen.has(userId.toLowerCase())) return;
    seen.add(userId.toLowerCase());
    targets.push({ name: String((x && x.name) || "").trim().slice(0, 20), userId });
  });
  return { relayUrl: /^https:\/\/\S+$/.test(url) ? url : "", botToken: /\s/.test(tok) ? "" : tok, targets };
}

export function closeSendDialog() { const el = document.getElementById(ID); if (el) el.remove(); }

// title 主題；subtitle 可省略；targets 接收對象 [{name,userId}]；buildMessages() 按下「確定發送」當下才組訊息；send(ids, messages) 實際送出；onDone(n) 送出成功後
export function openSendDialog({ title = "發送訊息", subtitle = "", targets = [], buildMessages, send, onDone, confirmText } = {}) {
  if (document.getElementById(ID)) return;
  if (typeof buildMessages !== "function" || typeof send !== "function") throw new Error("openSendDialog 需要 buildMessages() 與 send()");
  const list = targets;
  const wrap = document.createElement("div");
  wrap.id = ID;
  wrap.className = "sdov";
  const rows = list.map((x) => `<label class="sditem"><input type="checkbox" data-uid="${esc(x.userId)}" data-name="${esc(x.name || x.userId)}"><span>${esc(x.name || x.userId)}</span></label>`).join("");
  wrap.innerHTML = `
  <div class="sdbox" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <button type="button" class="sdx" data-m="close" aria-label="關閉">✕</button>
    <div data-view-select>
      <h3>${esc(title)}</h3>
      ${subtitle ? `<p class="ssub">${esc(subtitle)}</p>` : ""}
      <div class="sdhead"><span>發送給（LINE 名稱，可複選）</span>${list.length ? '<button type="button" data-m="all">全選 / 取消</button>' : ""}</div>
      <div class="sdgrid">${list.length ? rows : '<p class="sdnone">還沒有 LINE 接收對象，請先到「家庭設定 > LINE Notify」新增。</p>'}</div>
      <p class="sdmsg" data-m="msg"></p>
      <button type="button" class="sdbtn" data-m="next" ${list.length ? "" : "disabled"}>發送</button>
    </div>
    <div data-view-confirm hidden>
      <h3>${esc(confirmText || `確定要發送「${title}」嗎？`)}</h3>
      <p class="sdcount" data-m="count"></p>
      <div class="sdnames" data-m="names"></div>
      <p class="sdmsg" data-m="msg2"></p>
      <div class="sdrow">
        <button type="button" class="sdbtn gray" data-m="back">返回修改</button>
        <button type="button" class="sdbtn" data-m="go">確定發送</button>
      </div>
    </div>
  </div>`;
  (document.getElementById("layer") || document.body).appendChild(wrap);

  const q = (k) => wrap.querySelector(`[data-m="${k}"]`);
  const items = () => [...wrap.querySelectorAll("input[data-uid]")];
  const vSel = wrap.querySelector("[data-view-select]"), vCon = wrap.querySelector("[data-view-confirm]");
  let busy = false;
  const close = () => wrap.remove();

  wrap.addEventListener("change", (e) => {
    const cb = e.target.closest("input[data-uid]");
    if (cb) cb.closest("label").classList.toggle("on", cb.checked);
    q("msg").textContent = "";
  });
  wrap.addEventListener("click", async (e) => {
    if (e.target === wrap || e.target.closest('[data-m="close"]')) { if (!busy) close(); return; }
    if (e.target.closest('[data-m="all"]')) {
      const on = items().some((b) => !b.checked);
      items().forEach((b) => { b.checked = on; b.closest("label").classList.toggle("on", on); });
      q("msg").textContent = "";
      return;
    }
    if (e.target.closest('[data-m="next"]')) { // 第一步：選好對象 → 進入再次確認
      const picked = items().filter((b) => b.checked);
      if (!picked.length) { q("msg").textContent = "請至少選擇一位"; return; }
      q("count").textContent = `將發送給 ${picked.length} 位`;
      q("names").innerHTML = picked.map((b) => `<span>${esc(b.dataset.name)}</span>`).join("");
      q("msg2").textContent = "";
      vSel.hidden = true; vCon.hidden = false;
      return;
    }
    if (e.target.closest('[data-m="back"]')) { if (busy) return; vCon.hidden = true; vSel.hidden = false; return; }
    if (e.target.closest('[data-m="go"]')) { // 第二步：確定發送
      if (busy) return;
      const ids = items().filter((b) => b.checked).map((b) => b.dataset.uid);
      const go = q("go"), back = q("back");
      busy = true; q("msg2").textContent = ""; go.disabled = true; back.disabled = true;
      go.textContent = "發送中…";
      try {
        const n = await send(ids, await buildMessages());
        close();
        if (onDone) onDone(n);
      } catch (ex) {
        busy = false; go.disabled = false; back.disabled = false;
        go.textContent = "確定發送";
        q("msg2").textContent = ex.message || String(ex);
      }
    }
  });
}
