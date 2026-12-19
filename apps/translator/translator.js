// 翻譯機：獨立應用程式頁（由 OurHome 翻譯機移植）。不需要登入，也不需要綁定家庭 ID（不連線 Firebase）。
// 功能：文字翻譯、語音輸入、朗讀、複製、全螢幕／告示牌、即時翻譯（邊說邊翻、可打字、統整）。
// iOS Safari 相容：不使用 ?. ?? replaceAll at() 邏輯指派運算子與省略參數的 catch。
import { $, esc, toast, load, save } from "../../assets/tools/util.js";
import { setupNav } from "../../assets/tools/nav.js";
import { holdAwake, releaseAwake } from "../../assets/tools/wakelock.js";
import { LANGS, AUTO, langOf, googleUrl, MAX_CHARS, translatorApi } from "./data.js";
import { SR_CLASS, micErrMsg, ensureMic } from "./mic.js";

setupNav();

const PREF_KEY = "dailyaid-translator";
const pane = $("pane");
const bar = $("trBar");
const liveToggle = $("liveToggle");

const pref = load(PREF_KEY) || {};
const validCode = (c, allowAuto) => (allowAuto && c === "auto") || LANGS.some((l) => l.code === c);
let st = {
  from: validCode(pref.from, true) ? pref.from : "zh-TW",
  to: validCode(pref.to, false) ? pref.to : "en",
  text: "", result: "", status: "idle", detected: null,
};
if (st.from === st.to) st.to = st.from === "en" ? "zh-TW" : "en";

let seq = 0;            // 避免舊回應蓋掉新結果
let ctrl = null;        // 取消進行中的請求
let rec = null;         // 單次語音輸入實例
let listening = false;
// 即時翻譯：持續聆聽、邊說邊翻，語音辨識中斷時自動接續
let live = { on: false, items: [], interim: "", interimTr: "", rec: null, timer: null, iseq: 0, restarts: 0, paused: false, summary: false, draft: "", draftTr: "", dtimer: null, dseq: 0 };
let liveSpeak = false;  // 即時翻譯：自動朗讀譯文（預設關）
let speaking = 0;
let big = null;         // 全螢幕：{ el, rot }

const SR = SR_CLASS;
const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance !== "undefined";

const ic = (n, cls) => `<svg class="ic ${cls || ""}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const opts = (list, sel) => list.map((l) => `<option value="${l.code}"${l.code === sel ? " selected" : ""}>${l.name}</option>`).join("");
const savePref = () => save(PREF_KEY, { from: st.from, to: st.to });

function render() {
  pane.innerHTML = `
    <div class="tr">
      <div class="tr-langs">
        <select class="tr-sel" data-from aria-label="來源語言">${opts([AUTO].concat(LANGS), st.from)}</select>
        <button type="button" class="tr-round tint" data-swap aria-label="對調語言">${ic("swap")}</button>
        <select class="tr-sel" data-to aria-label="目標語言">${opts(LANGS, st.to)}</select>
      </div>
      ${live.on ? liveCard() : `<div class="card">
        <textarea class="tr-ta sel" data-text rows="4" maxlength="${MAX_CHARS}" placeholder="輸入要翻譯的文字…" aria-label="要翻譯的文字" autocapitalize="sentences" enterkeyhint="done">${esc(st.text)}</textarea>
        <div class="tr-tools">
          ${SR ? `<button type="button" class="tr-round ${listening ? "rec" : "tint"}" data-mic aria-label="語音輸入">${ic("mic")}</button>` : ""}
          <button type="button" class="tr-round" data-clear aria-label="清除">${ic("x")}</button>
          <span class="tr-count" data-count>${st.text.length}/${MAX_CHARS}</span>
          <button type="button" class="tr-go" data-go>${ic("lang")} 翻譯</button>
        </div>
      </div>`}
      <div data-result-box></div>
    </div>`;
  renderResult();
  if (live.on) { renderLive(); renderBar(); }
}

function liveCard() {
  if (live.summary) {
    return `<div class="card">
      <p class="tr-cap">統整：原文與翻譯（共 ${live.items.length} 句）</p>
      <div class="tr-sum sel" data-live-src></div>
    </div>`;
  }
  return `<div class="card">
    <div class="tr-live-head">
      <span data-live-state></span>
      <span>${langOf(liveFrom()).name}</span>
    </div>
    <div class="tr-live-src sel" data-live-src></div>
    <div class="tr-live-in">
      <textarea class="tr-ta sel small" data-live-input rows="2" maxlength="${MAX_CHARS}" placeholder="也可以直接打字，邊打邊翻譯（Enter 送出）" aria-label="直接打字翻譯" enterkeyhint="send">${esc(live.draft)}</textarea>
      <button type="button" class="tr-send" data-live-send>${ic("send")} 送出</button>
    </div>
  </div>`;
}

function liveFrom() { return st.from === "auto" ? "zh-TW" : st.from; }

function liveCurrent() {
  const last = live.items[live.items.length - 1];
  const vsrc = live.interim || (last && last.src) || "";
  const typing = !!live.draft.trim();
  return {
    vsrc: vsrc,
    src: typing ? live.draft.trim() : vsrc,
    tr: typing ? live.draftTr : live.interim ? live.interimTr : (last && last.tr) || "",
    dim: typing || !!live.interim,
  };
}

function renderLive() {
  const srcBox = pane.querySelector("[data-live-src]");
  const box = pane.querySelector("[data-result-box]");
  if (!srcBox || !box) return;
  const to = langOf(st.to);
  if (live.summary) {
    srcBox.innerHTML = live.items.length
      ? live.items.map((i) => `<div><p class="s-src">${esc(i.src)}</p><p class="s-tr">${esc(i.tr) || "…"}</p></div>`).join("")
      : `<p class="tr-empty">這次沒有說話紀錄</p>`;
    box.innerHTML = "";
    return;
  }
  // 只顯示「最新一句」：新的一句開始說，就清掉上一句（完整紀錄保留到「結束」時統整）
  const cur = liveCurrent();
  srcBox.innerHTML = cur.vsrc
    ? `<span class="tr-mark">${ic("mic")}</span>${esc(cur.vsrc)}`
    : `<span class="tr-ph">${SR && !live.paused ? "開始說話，原文會顯示在這裡…" : "目前未使用麥克風，可在下方直接打字"}</span>`;
  box.innerHTML = cur.src ? `
    <div class="card tr-out">
      <p class="tr-cap">${to.name}</p>
      <p class="tr-text sel${cur.dim ? " dim" : ""}">${esc(cur.tr) || "…"}</p>
    </div>` : "";
  setLiveStatus();
  updateBig();
}

// 即時翻譯時，固定在底部的操作列：圖示 + 文字
function renderBar() {
  if (!live.on) return;
  const b = (attr, icon, text, cls) => `<button type="button" ${attr} class="tr-bb ${cls}">${ic(icon)}<span>${text}</span></button>`;
  const inner = live.summary
    ? b("data-live-restart", "rotate", "重新開始", "primary") + b("data-live-copyall", "copy", "複製全部", "") + b("data-live-exit", "exit", "離開", "")
    : b("data-live-pause", listening ? "pause" : "play", listening ? "暫停" : "開始", listening ? "rec" : "primary") +
      b("data-live-end", "stop", "結束", "dark") +
      b("data-live-clear", "eraser", "清除", "") +
      b("data-live-fs", "expand", "全螢幕", "") +
      b("data-live-speak", liveSpeak ? "vol" : "mute", liveSpeak ? "朗讀：開" : "朗讀：關", liveSpeak ? "tint" : "");
  bar.firstElementChild.innerHTML = inner;
}

function showBar(on) {
  bar.hidden = !on;
  document.body.classList.toggle("tr-live", !!on);
  if (on) renderBar();
}

function setLiveStatus() {
  renderBar();
  updateBig();
  const t = pane.querySelector("[data-live-state]");
  if (t) t.textContent = speaking ? "● 朗讀中…" : listening ? "● 聆聽中" : SR ? "麥克風已暫停（可打字）" : "文字模式（可打字）";
}

// 朗讀譯文：朗讀時暫停聆聽，避免麥克風把喇叭聲又聽進去；念完自動接續
function speakLive(text) {
  if (!liveSpeak || !canSpeak || !text || !langOf(st.to).speech) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = langOf(st.to).speech;
  u.rate = 0.95;
  u.onstart = () => { speaking++; stopRec(); setLiveStatus(); };
  const done = () => {
    speaking = Math.max(0, speaking - 1);
    if (!speaking && live.on && !live.paused) startLive();
    setLiveStatus();
  };
  u.onend = done;
  u.onerror = done;
  window.speechSynthesis.speak(u);
}

// iOS Safari 只允許在「點擊」當下啟動朗讀；打開「朗讀」開關時先靜音預熱一次，之後自動朗讀才不會被擋
function primeSpeech() {
  if (!canSpeak) return;
  try {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    window.speechSynthesis.speak(u);
  } catch (e) { /* ignore */ }
}

function liveTranslate(text, from) {
  return translatorApi.translate(text, from, st.to).then((r) => r.text);
}

function startLive() {
  if (!SR || !live.on) return;
  stopRec();
  const rc = new SR();
  live.rec = rc;
  rc.lang = langOf(liveFrom()).speech;
  rc.continuous = true;
  rc.interimResults = true;
  rc.onstart = () => { listening = true; live.restarts = 0; setLiveStatus(); };
  rc.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const said = ((r[0] && r[0].transcript) || "").trim();
      if (r.isFinal) {
        live.interim = ""; live.interimTr = "";
        if (said) pushItem(said);
      } else if (said) {
        live.interim = said;
        clearTimeout(live.timer);
        const my = ++live.iseq;
        live.timer = setTimeout(() => { // 稍停頓才翻譯暫時結果，避免狂送請求
          liveTranslate(said, liveFrom()).then((t) => {
            if (my === live.iseq && live.on) { live.interimTr = t; renderLive(); }
          }).catch(() => {});
        }, 450);
      }
    }
    renderLive();
  };
  rc.onerror = (e) => {
    const m = micErrMsg(e.error);
    if (m) { say(m + "。仍可直接打字翻譯", 5000); live.paused = true; stopRec(); setLiveStatus(); }
  };
  rc.onend = () => { // 瀏覽器會自動結束辨識（靜音、時間上限）：只要開關還開著就接續
    listening = false;
    if (live.rec === rc) live.rec = null;
    if (!live.on || live.paused) return setLiveStatus();
    setLiveStatus();
    live.restarts++;
    setTimeout(() => { if (live.on && !live.paused && !live.rec) startLive(); }, Math.min(300 * live.restarts, 2000));
  };
  try { rc.start(); } catch (e) { listening = false; setLiveStatus(); }
}

// 一句話完成（說完或打字送出）：存入統整並開始翻譯
function pushItem(text) {
  const item = { src: text, tr: "" };
  live.items.push(item);
  if (live.items.length > 40) live.items.shift();
  liveTranslate(text, liveFrom())
    .then((t) => { item.tr = t; speakLive(t); })
    .catch(() => { item.tr = "（翻譯失敗）"; })
    .then(() => { if (live.on) renderLive(); });
}

function stopRec() {
  const rc = live.rec;
  live.rec = null;
  if (rc) {
    rc.onend = null; rc.onresult = null; rc.onerror = null;
    try { rc.abort(); } catch (e) { /* ignore */ }
  }
  listening = false;
}

function setLive(v) {
  closeBig();
  v = !!v;
  live.on = v; live.paused = false; live.summary = false;
  clearTimeout(live.timer); clearTimeout(live.dtimer);
  live.iseq++; live.dseq++; live.draft = ""; live.draftTr = "";
  if (v) { stopAll(); live.items = []; live.interim = ""; live.interimTr = ""; holdAwake("translator-live"); }
  else { stopRec(); speaking = 0; if (canSpeak) window.speechSynthesis.cancel(); releaseAwake("translator-live"); live.interim = ""; live.interimTr = ""; }
  syncToggle();
  showBar(live.on);
  render();
  if (v && !SR) { live.paused = true; say("此瀏覽器不支援語音辨識，可直接打字即時翻譯", 3500); setLiveStatus(); }
  else if (v) {
    ensureMic().then((m) => {
      if (!live.on) return;
      if (m) { say(m + "。仍可直接打字翻譯", 5000); live.paused = true; return setLiveStatus(); }
      startLive();
    });
  }
}

function syncToggle() {
  liveToggle.setAttribute("aria-checked", live.on ? "true" : "false");
  liveToggle.querySelector(".knob").classList.toggle("on", live.on);
}

function renderResult() {
  const box = pane.querySelector("[data-result-box]");
  if (!box) return;
  const to = langOf(st.to);
  if (st.status === "loading") {
    box.innerHTML = `<div class="card tr-loading"><span class="tr-spin"></span> 翻譯中…</div>`;
  } else if (st.status === "error") {
    box.innerHTML = `
      <div class="tr-err">
        <p class="t">${ic("warn")} 目前無法連線翻譯</p>
        <p class="d">請檢查網路，或改用 Google 翻譯網頁開啟。</p>
        <div class="row">
          <button type="button" class="b1" data-go>再試一次</button>
          <a class="b2" href="${esc(googleUrl(st.from, st.to, st.text))}" target="_blank" rel="noopener noreferrer">用 Google 翻譯開啟</a>
        </div>
      </div>`;
  } else if (st.result) {
    const known = LANGS.filter((l) => l.code === st.detected)[0];
    const detected = st.from === "auto" && st.detected ? `（偵測為：${esc(known ? known.name : st.detected)}）` : "";
    box.innerHTML = `
      <div class="card tr-out">
        <p class="tr-cap">${to.name}${detected}</p>
        <p class="tr-text sel">${esc(st.result)}</p>
        <div class="tr-acts">
          ${canSpeak && to.speech ? `<button type="button" class="tr-chip" data-speak>${ic("vol")} 朗讀</button>` : ""}
          <button type="button" class="tr-chip" data-copy>${ic("copy")} 複製</button>
          <button type="button" class="tr-chip" data-big>${ic("expand")} 全螢幕</button>
        </div>
      </div>`;
  } else {
    box.innerHTML = "";
  }
}

// ---------- 行為 ----------
function say(msg, ms) { toast(msg, ms || 1800); }

function stopAll() {
  seq++;
  if (ctrl) ctrl.abort();
  ctrl = null;
  if (rec) { try { rec.abort(); } catch (e) { /* ignore */ } }
  rec = null;
  listening = false;
  speaking = 0;
  if (canSpeak) window.speechSynthesis.cancel();
}

function translate() {
  const text = st.text.trim();
  if (!text) return say("請先輸入要翻譯的文字");
  if (st.from !== "auto" && st.from === st.to) { st.result = text; st.status = "idle"; return renderResult(); }
  if (ctrl) ctrl.abort();
  ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const my = ++seq;
  const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, 8000);
  st.status = "loading"; st.result = "";
  renderResult();
  const opt = ctrl ? { signal: ctrl.signal } : {};
  translatorApi.translate(text, st.from, st.to, opt).then((r) => {
    if (my !== seq) return;
    st.result = r.text; st.detected = r.detected; st.status = "idle";
  }).catch(() => {
    if (my !== seq) return; // 已被新請求取代
    st.status = "error";
  }).then(() => {
    clearTimeout(timer);
    if (my === seq) renderResult();
  });
}

function changeLang(which, code) {
  const prev = st[which];
  st[which] = code;
  const other = which === "from" ? "to" : "from";
  if (st[other] === code && code !== "auto") st[other] = prev === "auto" ? (code === "en" ? "zh-TW" : "en") : prev; // 避免兩邊相同
  st.result = ""; st.status = "idle";
  savePref();
  render();
  if (live.on && !live.paused) startLive(); // 即時翻譯中換語言：以新語言重新聆聽
}

function swap() {
  if (st.from === "auto") return say("「自動偵測」無法對調，請先選擇來源語言");
  const t = st.from; st.from = st.to; st.to = t;
  st.text = st.result || st.text; // 把譯文帶回輸入框，方便回譯
  st.result = ""; st.status = "idle";
  savePref();
  render();
  if (live.on && !live.paused) startLive();
}

function speak() {
  if (!canSpeak) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(st.result);
  u.lang = langOf(st.to).speech;
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
}

function copy() {
  const text = st.result;
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { ta.setSelectionRange(0, text.length); } catch (e) { /* ignore */ }
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { /* ignore */ }
    ta.remove();
    say(ok ? "已複製" : "複製失敗，請長按文字手動複製");
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => say("已複製"), fallback);
  else fallback();
}

// ---------- 全螢幕 / 告示牌 ----------
// 中間分隔線，上＝原文、下＝譯文；可旋轉 90 度橫放當告示牌。即時翻譯中會跟著即時更新。
function bigContent() {
  if (live.on && !live.summary) { const c = liveCurrent(); return { src: c.src, tr: c.tr }; }
  return { src: st.text.trim(), tr: st.result };
}

const bigSize = (n, base) => (n > 60 ? base * 0.5 : n > 30 ? base * 0.65 : n > 12 ? base * 0.8 : base) + "rem";

function fitBig() {
  if (!big) return;
  const w = window.innerWidth, h = window.innerHeight;
  const o = big.el;
  if (!big.rot) { o.style.width = ""; o.style.height = ""; o.style.transform = ""; o.style.webkitTransform = ""; o.style.transformOrigin = ""; o.style.top = ""; o.style.left = ""; return; }
  const tf = big.rot > 0 ? "rotate(90deg) translateY(-100%)" : "rotate(-90deg) translateX(-100%)";
  o.style.top = "0"; o.style.left = "0";
  o.style.width = h + "px"; o.style.height = w + "px";
  o.style.transformOrigin = "top left";
  o.style.webkitTransform = tf; o.style.transform = tf;
}

function updateBig() {
  if (!big) return;
  const c = bigContent();
  const mb = big.el.querySelector("[data-big-mic]");
  if (mb) {
    mb.className = "tr-bigbtn " + (listening ? "rec" : "primary");
    mb.innerHTML = listening ? ic("pause") + " 暫停" : ic("play") + " 開始";
  }
  const k = big.rot ? 0.85 : 1;
  big.el.querySelector("[data-big-src]").innerHTML = `<p class="b-src" style="font-size:${bigSize(c.src.length, 2.4 * k)}">${esc(c.src) || "…"}</p>`;
  big.el.querySelector("[data-big-tr]").innerHTML = `<p class="b-tr" style="font-size:${bigSize(c.tr.length, 3.8 * k)}">${esc(c.tr) || "…"}</p>`;
}

function closeBig() {
  if (!big) return;
  window.removeEventListener("resize", fitBig);
  window.removeEventListener("orientationchange", fitBig);
  big.el.remove();
  big = null;
}

function openBig() {
  const c = bigContent();
  if (!c.tr && !live.on) return say("目前還沒有翻譯結果");
  closeBig();
  const o = document.createElement("div");
  o.className = "tr-big";
  o.innerHTML = `
    <div class="b-pane sel" data-big-src></div>
    <div class="b-line"></div>
    <div class="b-pane sel" data-big-tr></div>
    ${live.on ? `<div class="b-tl"><button type="button" data-big-mic></button></div>` : ""}
    <div class="b-tr-btns">
      <button type="button" class="tr-bigbtn" data-big-rot>${ic("rotate")} 旋轉</button>
      <button type="button" class="tr-bigbtn" data-big-close>${ic("x")} 關閉</button>
    </div>`;
  o.addEventListener("click", (e) => {
    const q = (s) => e.target.closest(s);
    if (q("[data-big-rot]")) { big.rot = big.rot === 0 ? 1 : big.rot === 1 ? -1 : 0; fitBig(); return updateBig(); }
    if (q("[data-big-mic]")) return togglePause();
    if (q("[data-big-close]") || !live.on) closeBig(); // 一般模式點畫面任何地方即關閉；即時翻譯只能按「關閉」避免誤觸
  });
  document.body.appendChild(o);
  big = { el: o, rot: 0 };
  window.addEventListener("resize", fitBig);
  window.addEventListener("orientationchange", fitBig);
  fitBig();
  updateBig();
}

// ---------- 單次語音輸入 ----------
function toggleMic() {
  if (!SR) return;
  if (listening) { if (rec) rec.stop(); return; }
  ensureMic().then((why) => {
    if (why) return say(why, 5000);
    rec = new SR();
    rec.lang = st.from === "auto" ? "zh-TW" : langOf(st.from).speech;
    rec.interimResults = false;
    rec.onresult = (e) => {
      const said = (e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript) || "";
      if (said) st.text = (st.text ? st.text + " " : "") + said;
    };
    rec.onerror = (e) => say(micErrMsg(e.error) || "無法使用麥克風，請確認已允許權限", 4500);
    rec.onend = () => { listening = false; rec = null; if (!live.on) render(); };
    try { rec.start(); listening = true; render(); } catch (e) { listening = false; }
  });
}

function togglePause() {
  if (!SR) return say("此瀏覽器不支援語音辨識，請直接打字");
  if (listening || live.rec) { live.paused = true; stopRec(); setLiveStatus(); }
  else { live.paused = false; startLive(); }
}

// ---------- 事件 ----------
function onClick(e) {
  const q = (s) => e.target.closest(s);
  if (q("[data-go]")) return translate();
  if (q("[data-swap]")) return swap();
  if (q("[data-clear]")) {
    stopAll(); st.text = ""; st.result = ""; st.status = "idle"; render();
    const ta = pane.querySelector("[data-text]");
    if (ta) ta.focus();
    return;
  }
  if (q("[data-speak]")) return speak();
  if (q("[data-copy]")) return copy();
  if (q("[data-big]")) return openBig();
  if (q("[data-mic]")) return toggleMic();
  if (q("[data-live-clear]")) { live.items = []; live.interim = ""; live.interimTr = ""; return renderLive(); }
  if (q("[data-live-speak]")) {
    liveSpeak = !liveSpeak;
    if (liveSpeak) primeSpeech();
    else if (canSpeak) window.speechSynthesis.cancel();
    return setLiveStatus();
  }
  if (q("[data-live-end]")) {
    commitDraft(true);
    live.paused = true; clearTimeout(live.timer); live.iseq++;
    stopRec(); speaking = 0;
    if (canSpeak) window.speechSynthesis.cancel();
    live.interim = ""; live.interimTr = ""; live.summary = true;
    return render();
  }
  if (q("[data-live-restart]")) { live.summary = false; live.paused = false; live.items = []; render(); return startLive(); }
  if (q("[data-live-exit]")) return setLive(false);
  if (q("[data-live-copyall]")) { st.result = live.items.map((i) => i.src + "\n" + i.tr).join("\n\n"); return copy(); }
  if (q("[data-live-send]")) return commitDraft();
  if (q("[data-live-pause]")) return togglePause();
  if (q("[data-live-fs]")) return openBig();
}

// 打字即時翻譯：停頓約 0.45 秒就翻；Enter / 送出 = 這一句完成，存入統整並清空輸入框
function onLiveInput(e) {
  live.draft = e.target.value;
  clearTimeout(live.dtimer);
  const my = ++live.dseq;
  const text = live.draft.trim();
  if (!text) { live.draftTr = ""; return renderLive(); }
  renderLive();
  live.dtimer = setTimeout(() => {
    liveTranslate(text, liveFrom()).then((t) => {
      if (my === live.dseq && live.on) { live.draftTr = t; renderLive(); }
    }).catch(() => {
      if (my === live.dseq && live.on) { live.draftTr = "（翻譯失敗）"; renderLive(); }
    });
  }, 450);
}

function commitDraft(silent) {
  const text = live.draft.trim();
  if (!text) { if (!silent) say("請先輸入文字"); return; }
  clearTimeout(live.dtimer);
  live.dseq++;
  live.draft = ""; live.draftTr = "";
  const ta = pane.querySelector("[data-live-input]");
  if (ta) { ta.value = ""; if (!silent) ta.focus(); }
  pushItem(text);
  renderLive();
}

function onInput(e) {
  if (e.target.matches("[data-live-input]")) return onLiveInput(e);
  if (!e.target.matches("[data-text]")) return;
  st.text = e.target.value;
  const c = pane.querySelector("[data-count]");
  if (c) c.textContent = st.text.length + "/" + MAX_CHARS;
}

function onChange(e) {
  if (e.target.matches("[data-from]")) changeLang("from", e.target.value);
  else if (e.target.matches("[data-to]")) changeLang("to", e.target.value);
}

function onKeydown(e) {
  // keyCode 229 = 中文輸入法選字中的 Enter，不要當成送出
  if (e.target.matches && e.target.matches("[data-live-input]") && e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); return commitDraft(); }
  if (e.target.matches && e.target.matches("[data-text]") && e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); translate(); }
}

pane.addEventListener("click", onClick);
pane.addEventListener("input", onInput);
pane.addEventListener("change", onChange);
pane.addEventListener("keydown", onKeydown);
bar.addEventListener("click", onClick);
liveToggle.addEventListener("click", () => setLive(!live.on));

// 離開頁面或切到背景（iOS 鎖屏、切換 App）：停止聆聽與朗讀，放開螢幕喚醒鎖
window.addEventListener("pagehide", () => {
  stopRec();
  stopAll();
  releaseAwake("translator-live");
});
// iOS Safari 的「上一頁」會直接還原整個頁面（bfcache）：還原時若在即時翻譯中，改為暫停讓使用者按「開始」
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  if (live.on) { live.paused = true; holdAwake("translator-live"); setLiveStatus(); renderLive(); }
});

render();
syncToggle();
// 網址加上 #live（或 ?live=1）：進入後自動開啟即時翻譯
if (location.hash === "#live" || /[?&]live=1/.test(location.search)) setLive(true);
