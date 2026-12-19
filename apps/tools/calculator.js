// 實用計算機 — 上方顯示區、工具列（紀錄／科學／折扣／分數／刪除）、下方 4 欄按鍵。運算邏輯在 calc-engine.js。
// 不需要登入，也不需要綁定家庭。歷史紀錄只存在記憶體（重新整理網頁即清除）。
import { newState, press, applyDiscount, foldToPct, foldLabel, fmt, exprText, preview, fractionText, insertValue, OPS } from "./calc-engine.js";
import { esc, ic, toast } from "./util.js";

const QUICK_FOLDS = [90, 85, 80, 70, 50]; // 實付百分比：9折、85折、8折、7折、5折
const MAIN = [
  ["C", "()", "%", "÷"],
  ["7", "8", "9", "×"],
  ["4", "5", "6", "−"],
  ["1", "2", "3", "+"],
  ["±", "0", ".", "="],
];
// 科學面板（4 欄，與主鍵盤對齊）。k 是引擎用的代號，l 是畫面文字
const SCI = [
  { k: "sin", l: "sin" }, { k: "cos", l: "cos" }, { k: "tan", l: "tan" }, { k: "deg", l: "DEG" },
  { k: "log", l: "log" }, { k: "ln", l: "ln" }, { k: "√", l: "√" }, { k: "π", l: "π" },
  { k: "²", l: "x²" }, { k: "^", l: "xʸ" }, { k: "!", l: "x!" }, { k: "e", l: "e" },
];
const KEYMAP = { "*": "×", "/": "÷", "-": "−", Enter: "=", Backspace: "⌫", Escape: "C", ",": ".", "(": "()", ")": "()", "^": "^", "!": "!" };
const KEYS_OK = [".", "+", "−", "×", "÷", "=", "⌫", "C", "%", "()", "^", "!"];
const LABELS = {
  C: "全部清除", "()": "括號", "%": "百分比", "÷": "除", "×": "乘", "−": "減", "+": "加", "=": "等於", "±": "正負號",
  sin: "正弦 sin", cos: "餘弦 cos", tan: "正切 tan", log: "常用對數 log", ln: "自然對數 ln", "√": "開根號",
  "π": "圓周率 π", e: "自然常數 e", "²": "平方", "^": "次方", "!": "階乘",
};
const HISTORY_MAX = 30;

let root = null;
let s = newState();
let panel = ""; // "" | "hist" | "sci" | "disc"
let customOpen = false;
let fracMode = false;
let history = []; // { expr, res }
let active = () => true;

const fold$ = (n) => fmt(String(Math.round(n * 100) / 100));

// 數值顯示：分數模式下，能換成分數就用分數
const showNum = (str) => {
  if (fracMode && /^-?\d*\.?\d+$/.test(str)) {
    const f = fractionText(Number(str));
    if (f) return f;
  }
  return fmt(str);
};

function keyClass(k) {
  if (k === "=") return "ck ck-eq";
  if (OPS.indexOf(k) >= 0) return "ck ck-op";
  if (["C", "()", "%", "±"].indexOf(k) >= 0) return "ck ck-fn";
  return "ck ck-num";
}

function toolBtn(id, icon, label, on) {
  return `<button type="button" data-tool="${id}" aria-label="${label}" aria-pressed="${on}" class="ct${on ? " ct-on" : ""}">${ic(icon)}<span>${label}</span></button>`;
}

function renderDisplay() {
  const prev = preview(s);
  let above = "";
  let big;
  if (s.error) big = `<span class="c-err">${esc(s.error)}</span>`;
  else if (s.done) {
    above = s.lastExpr;
    big = showNum(s.cur);
  } else big = exprText(s) || "0";
  const len = String(big).replace(/<[^>]+>/g, "").length;
  const size = s.error ? "" : len > 26 ? "1.5rem" : len > 16 ? "2rem" : len > 10 ? "2.6rem" : "3.2rem";
  const info = s.info;
  const sub = info
    ? `<span class="c-tint">${fold$(info.orig)} 元 → ${foldLabel(info.pct)}</span> <span class="c-mute">＝ 應付 <b>${fold$(info.result)}</b> 元，省 <b class="c-save">${fold$(info.saved)}</b> 元</span>`
    : prev != null ? `<span class="c-mute">＝ ${showNum(prev)}</span>` : "";
  return `
    <div class="card calc-screen" aria-live="polite">
      <div class="c-above">${above ? esc(above) : "&nbsp;"}</div>
      <div class="calc-main" style="${size ? "font-size:" + size : ""}">${big}</div>
      <div class="c-sub">${sub || "&nbsp;"}</div>
    </div>`;
}

function renderPanel() {
  if (panel === "sci") {
    return `<div class="sci-grid">${SCI.map((o) => {
      const isDeg = o.k === "deg";
      const label = isDeg ? (s.deg ? "DEG" : "RAD") : o.l;
      const name = isDeg ? (s.deg ? "角度（度）" : "角度（弧度）") : (LABELS[o.k] || o.l);
      return `<button type="button" data-sci="${o.k}" aria-label="${name}" class="ck ck-sci${isDeg ? " ck-sci-mode" : ""}">${label}</button>`;
    }).join("")}</div>`;
  }
  if (panel === "disc") {
    return `<div class="disc">
        <div class="disc-title">${ic("tag")} 打折快算（先輸入原價）</div>
        <div class="fold-grid">
          ${QUICK_FOLDS.map((p) => `<button type="button" data-fold="${p}" aria-label="打${foldLabel(p)}" class="ck ck-fold">${foldLabel(p)}</button>`).join("")}
          <button type="button" data-fold-custom aria-label="自訂折數" class="ck ck-fold ck-fold-dash">其他</button>
        </div>
        ${customOpen ? `
        <div class="fold-custom">
          <input data-fold-input type="number" inputmode="decimal" step="any" placeholder="輸入幾折，例如 6.5 或 65">
          <button type="button" data-fold-go>套用</button>
        </div>
        <p data-fold-err class="fold-err" hidden>請輸入 1～100 之間的折數</p>` : ""}
      </div>`;
  }
  if (panel === "hist") {
    const items = history.length
      ? history.map((h, i) => `<button type="button" data-hist="${i}" class="hist-item"><span class="hist-expr">${esc(h.expr)}</span><b class="hist-res">${fmt(h.res)}</b></button>`).join("")
      : `<p class="hist-empty">還沒有紀錄，按 = 算出答案後會出現在這裡</p>`;
    return `<div class="histbox">
        <div class="hist-top">
          <span>計算紀錄（點一筆可帶回答案）</span>
          ${history.length ? `<button type="button" data-hist-clear>清除</button>` : ""}
        </div>
        <div class="hist-list">${items}</div>
      </div>`;
  }
  return "";
}

function render() {
  if (!root) return;
  root.innerHTML = `
    <div class="pane calc">
      ${renderDisplay()}
      <div class="tool-row">
        ${toolBtn("hist", "hist", "紀錄", panel === "hist")}
        ${toolBtn("sci", "sqrt", "科學", panel === "sci")}
        ${toolBtn("disc", "tag", "折扣", panel === "disc")}
        ${toolBtn("frac", "div", "分數", fracMode)}
        <button type="button" data-key="⌫" aria-label="刪除一格" class="ct ct-back">${ic("backsp")}</button>
      </div>
      ${renderPanel()}
      <div class="keys">
        ${MAIN.reduce((a, r) => a.concat(r), []).map((k) => `<button type="button" data-key="${k}" aria-label="${LABELS[k] || k}" class="${keyClass(k)}">${k === "()" ? "( )" : k === "±" ? "+/−" : k}</button>`).join("")}
      </div>
    </div>`;
}

function handleKey(k) {
  press(s, k);
  if (s.pushed) {
    history.unshift(s.pushed);
    if (history.length > HISTORY_MAX) history.pop();
  }
  render();
}

function handleFold(pct) {
  if (s.cur === "" && !s.tokens.length) { toast("請先輸入原價"); return; }
  applyDiscount(s, pct);
  customOpen = false;
  render();
}

function onClick(e) {
  const key = e.target.closest("[data-key]");
  if (key) { handleKey(key.dataset.key); return; }
  const sci = e.target.closest("[data-sci]");
  if (sci) {
    if (sci.dataset.sci === "deg") { s.deg = !s.deg; render(); return; }
    handleKey(sci.dataset.sci);
    return;
  }
  const tool = e.target.closest("[data-tool]");
  if (tool) {
    const id = tool.dataset.tool;
    if (id === "frac") {
      fracMode = !fracMode;
      toast(fracMode ? "分數模式：答案能換成分數就顯示分數" : "已關閉分數模式");
    } else {
      panel = panel === id ? "" : id;
      customOpen = false;
    }
    render();
    return;
  }
  const hist = e.target.closest("[data-hist]");
  if (hist) {
    const h = history[Number(hist.dataset.hist)];
    if (h) {
      if (!insertValue(s, h.res)) toast("請先輸入運算符號，再帶回答案");
      else panel = "";
    }
    render();
    return;
  }
  if (e.target.closest("[data-hist-clear]")) { history = []; render(); return; }
  const fold = e.target.closest("[data-fold]");
  if (fold) { handleFold(Number(fold.dataset.fold)); return; }
  if (e.target.closest("[data-fold-custom]")) {
    customOpen = !customOpen;
    render();
    const inp = root.querySelector("[data-fold-input]");
    if (inp) inp.focus();
    return;
  }
  if (e.target.closest("[data-fold-go]")) {
    const input = root.querySelector("[data-fold-input]");
    const pct = foldToPct(input.value);
    if (pct == null) { root.querySelector("[data-fold-err]").hidden = false; return; }
    handleFold(pct);
  }
}

// 外接鍵盤支援（電腦預覽時方便；輸入框內不攔截）
function onKey(e) {
  if (!active()) return;
  if (e.target.closest && e.target.closest("input, textarea")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = KEYMAP[e.key] || e.key;
  if (/^\d$/.test(k) || KEYS_OK.indexOf(k) >= 0) {
    e.preventDefault();
    handleKey(k);
  }
}

export function mount(el, isActive) {
  root = el;
  active = isActive;
  render();
  root.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
}
