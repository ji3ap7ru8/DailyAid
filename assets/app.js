import { firebaseConfig } from "./firebase-config.js";
import { visibleApps, setHasFamily, getOrder, setOrder, setName, getName, getPhoto, setPhoto, paintAvatar, renderBrand, okPhoto } from "./apps.js";

(() => {
  const $ = (id) => document.getElementById(id);
  const sheet = $("sheet"), scroll = $("scroll"), note = $("note");

  // 家庭模式（有家庭 ID）才顯示公告欄、生活卡；首頁格子與左側欄共用同一份清單
  const renderApps = () => {
    const apps = visibleApps(), grid = $("appGrid"), side = $("sideList");
    grid.innerHTML = side.innerHTML = "";
    apps.forEach(({ name, icon, url }) => {
      const li = document.createElement("li"), a = document.createElement("a"), img = new Image(), label = document.createElement("span");
      a.href = url;
      img.src = icon;
      img.alt = "";
      img.width = img.height = 64;
      img.decoding = "async";
      label.textContent = name;
      a.append(img, label);
      li.append(a);
      li.dataset.url = url;
      grid.append(li);
      const li2 = li.cloneNode(true), im2 = li2.querySelector("img");
      im2.width = im2.height = 28;
      side.append(li2);
    });
  };
  renderApps();

  // 排序：點右上「排序」進入編輯，拖曳調整，按「完成」後存到個人帳號（users/{uid}.appOrder）
  let sorting = false, drag = null;
  const grid = $("appGrid");
  const setSorting = (on) => {
    sorting = on;
    grid.classList.toggle("sorting", on);
    $("sortBtn").setAttribute("aria-pressed", String(on));
    $("sortBtn").lastElementChild.textContent = on ? "完成" : "排序";
    $("sortHint").hidden = !on;
  };
  grid.addEventListener("click", (e) => { if (sorting) e.preventDefault(); });
  grid.addEventListener("pointerdown", (e) => {
    if (!sorting || (e.pointerType === "mouse" && e.button !== 0)) return;
    const li = e.target.closest("#appGrid > li");
    if (!li) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    drag = { li, id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    li.classList.add("drag");
    try { grid.setPointerCapture(e.pointerId); } catch (err) { /* 不支援就算了 */ }
  });
  grid.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const li = drag.li;
    li.style.pointerEvents = "none";
    const under = document.elementFromPoint(e.clientX, e.clientY);
    li.style.pointerEvents = "";
    const t = under && under.closest("#appGrid > li");
    if (t && t !== li) {
      const items = Array.from(grid.children), from = items.indexOf(li), to = items.indexOf(t);
      const before = items.map((n) => n.getBoundingClientRect());
      grid.insertBefore(li, to > from ? t.nextSibling : t);
      items.forEach((n, i) => { // 其他項目滑到新位置
        if (n === li || !n.animate) return;
        const b = n.getBoundingClientRect(), dx = before[i].left - b.left, dy = before[i].top - b.top;
        if (dx || dy) n.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }], { duration: 180, easing: "ease-out" });
      });
    }
    li.style.transform = "none";
    const n = li.getBoundingClientRect();
    li.style.transform = "translate(" + (e.clientX - drag.dx - n.left) + "px," + (e.clientY - drag.dy - n.top) + "px)";
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const li = drag.li;
    drag = null;
    li.classList.remove("drag");
    li.style.transition = "transform .18s ease-out";
    li.style.transform = "none";
    setTimeout(() => { li.style.transition = ""; li.style.transform = ""; }, 200);
  };
  grid.addEventListener("pointerup", endDrag);
  grid.addEventListener("pointercancel", endDrag);
  $("sortBtn").addEventListener("click", () => {
    if (!sorting) { setSorting(true); return; }
    setSorting(false);
    const order = Array.from(grid.children).map((li) => li.dataset.url);
    const full = order.concat(getOrder().filter((u) => order.indexOf(u) < 0)); // 目前隱藏的項目保留原本的排序資訊
    setOrder(full);
    renderApps();
    if (api && user) api.saveOrder(full).catch((err) => console.error(err));
  });

  let user = null, mode = "login", api = null, busy = false;
  const say = (t) => { note.textContent = t; if (t && note.scrollIntoView) note.scrollIntoView({ block: "nearest" }); };
  // 懸浮載入動畫：計數式，登入＋讀取帳號資料等連續動作期間只會亮一個；放在視窗內才不會被 dialog 蓋住
  let hudN = 0;
  const placeHud = () => { if (hudN) ($("sheet").open ? sheet : document.body).append($("hud")); };
  const hud = (on) => {
    hudN = Math.max(0, hudN + (on ? 1 : -1));
    $("hud").hidden = !hudN;
    placeHud();
  };
  // 視窗內容：account 帳號選單（手機）／profile 用戶設定預覽／edit 編輯／password 變更密碼／family 家庭設定
  let view = "account";
  const VIEWS = { settings: "profile", profile: "profile", family: "family", account: "family" };
  const go = (v) => {
    view = v;
    say("");
    if (v === "edit") { $("name").value = profile.displayName || ""; $("photo").value = profile.photoURL || ""; }
    if (v === "password") $("pwCur").value = $("pwNew").value = $("pwNew2").value = "";
    if (v !== "family") $("optMembers").setAttribute("aria-expanded", "false"), $("memList").hidden = true;
    if (v === "line") loadLine();
    if (v === "cal") loadCal();
    render();
  };
  const open = (v) => {
    go(VIEWS[v] || "account");
    if (!sheet.open) { sheet.showModal(); placeHud(); }
  };
  sheet.addEventListener("close", () => { view = "account"; placeHud(); });
  let profile = {}, profileReady = false;
  // 首頁右上角：有大頭貼就顯示大頭貼，沒有就維持原本的人像圖示
  const topBtn = document.querySelector(".avatar"), topSvg = topBtn.innerHTML;
  const paintTop = () => {
    const ph = getPhoto();
    if (!ph) { topBtn.innerHTML = topSvg; topBtn.style.overflow = ""; return; }
    topBtn.style.overflow = "hidden";
    const img = new Image();
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block";
    img.onerror = () => { topBtn.innerHTML = topSvg; };
    img.src = ph;
    topBtn.textContent = "";
    topBtn.append(img);
  };
  let wizard = 0; // 註冊步驟：0 = 沒在註冊；2 使用名稱、3 是否家庭模式、4 家庭 ID
  const render = () => {
    $("auth").hidden = !!user;
    document.querySelectorAll("[data-view]").forEach((el) => { el.hidden = !user || !!wizard || el.dataset.view !== view; });
    $("wizard").hidden = !wizard;
    renderBrand();
    paintTop();
    sheet.classList.toggle("signed", !!user);
    sheet.classList.toggle("appview", !!user && !wizard); // 帳號相關視窗不顯示上方的「生活小幫手」標題
    document.querySelectorAll("[data-step]").forEach((s) => { s.hidden = Number(s.dataset.step) !== wizard; });
    $("wStep").textContent = "步驟 " + wizard;
    if (!user) return;
    const nm = getName() || "使用者", ph = getPhoto();
    $("who").textContent = $("pMail").textContent = $("eMail").textContent = user.email;
    $("miniName").textContent = $("pName").textContent = nm;
    paintAvatar($("miniAv"), 48, nm, ph);
    paintAvatar($("pAv"), 96, nm, ph);
    paintAvatar($("eAv"), 72, nm, ph);
    $("famState").textContent = profile.familyId ? "已啟用" : "未啟用";
    const has = !!profile.familyId;
    $("hasFamily").hidden = !has;
    $("noFamily").hidden = has;
    $("famId").textContent = profile.familyId || "";
  };
  const pickFamily = (choice) => {
    document.querySelectorAll("[data-fam]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.fam === choice));
    document.querySelectorAll("[data-panel]").forEach((p) => { p.hidden = p.dataset.panel !== choice; });
    say("");
  };
  document.querySelectorAll("[data-fam]").forEach((b) => b.addEventListener("click", () => pickFamily(b.dataset.fam)));
  // 每次關閉視窗後，家庭選項回到未選擇
  sheet.addEventListener("close", () => pickFamily(""));
  const wPick = (choice) => {
    document.querySelectorAll("[data-wfam]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.wfam === choice));
    document.querySelectorAll("[data-wpanel]").forEach((p) => { p.hidden = p.dataset.wpanel !== choice; });
    $("wSeg").hidden = choice === "done";
    $("wBack").hidden = choice === "done";
  };
  document.querySelectorAll("[data-wfam]").forEach((b) => b.addEventListener("click", () => { wPick(b.dataset.wfam); say(""); }));
  const showStep = (n) => {
    wizard = n; wPick(""); render(); open(); say("");
    if (n === 3) { $("wFamMode").checked = false; $("wFamNext").textContent = "完成"; } // 家庭模式預設關閉
  };
  const setMode = (m) => {
    mode = m;
    const reg = m === "register";
    document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
    $("pass2").hidden = !reg;
    $("step1").hidden = !reg;
    $("forgot").hidden = reg;
    $("pass").autocomplete = reg ? "new-password" : "current-password";
    $("submit").textContent = reg ? "下一步" : "登入";
    say("");
  };

  document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => open(b.dataset.open)));
  $("goProfile").addEventListener("click", () => go("profile"));
  $("goFamily").addEventListener("click", () => go("family"));
  $("pEdit").addEventListener("click", () => go("edit"));
  $("pPw").addEventListener("click", () => go("password"));
  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go)));
  $("optMembers").addEventListener("click", () => {
    const on = $("optMembers").getAttribute("aria-expanded") !== "true";
    $("optMembers").setAttribute("aria-expanded", String(on));
    $("memList").hidden = !on;
  });
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => sheet.close()));
  // 左側欄（電腦版）：「應用程式」「帳號」點哪個展開哪個；手機版的帳號分頁則直接開帳號視窗
  const desk = () => matchMedia("(min-width:900px) and (min-height:500px)").matches;
  const SECS = [["tabApps", "sideList"], ["secAcct", "sideAcct"]];
  const setSection = (openId) => SECS.forEach(([btn, box]) => {
    const on = btn === openId;
    $(btn).setAttribute("aria-expanded", String(on));
    $(box).hidden = !on;
  });
  const toggleSection = (i) => setSection($(SECS[i][0]).getAttribute("aria-expanded") === "true" ? SECS[1 - i][0] : SECS[i][0]);
  $("tabApps").addEventListener("click", () => { if (desk()) toggleSection(0); });
  $("secAcct").addEventListener("click", () => { if (desk()) toggleSection(1); else open(); });
  setSection(["#account", "#family", "#settings"].indexOf(location.hash) >= 0 ? "secAcct" : "tabApps");
  // 未登入時不能關閉登入視窗
  sheet.addEventListener("cancel", (e) => { if (!user || wizard) e.preventDefault(); });
  sheet.addEventListener("close", () => { if (!user || wizard) open(); });

  const ERRORS = {
    "auth/email-already-in-use": "這個帳號已經有人使用。",
    "auth/invalid-credential": "帳號或密碼錯誤。",
    "auth/user-not-found": "帳號或密碼錯誤。",
    "auth/wrong-password": "帳號或密碼錯誤。",
    "auth/too-many-requests": "嘗試次數過多，請稍後再試。",
    "auth/network-request-failed": "網路連線失敗，請檢查網路。",
    "auth/operation-not-allowed": "尚未啟用帳號密碼登入。",
    "auth/invalid-email": "電子郵件格式不正確。",
    "permission-denied": "沒有權限，請檢查 Firestore 規則。",
    "auth/weak-password": "密碼強度不足。",
  };

  $("auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const mail = $("user").value.trim(), pw = $("pass").value;
    if (!mail) return say("請輸入電子郵件。");
    if (pw.length < 6) return say("密碼至少需要 6 個字元。");
    if (mode === "register" && pw !== $("pass2").value) return say("兩次輸入的密碼不一致。");
    if (!api) return say("登入服務尚未連線，請確認網路與 Firebase 設定後重新整理。");
    busy = true; $("submit").disabled = true; say(""); hud(true);
    try {
      const keep = $("remember").checked;
      await api.persist(keep);
      await api[mode](mail, pw);
      remember(mail, pw, keep);
      say("");
    } catch (err) {
      say(ERRORS[err.code] || "操作失敗，請稍後再試。");
    }
    hud(false);
    busy = false; $("submit").disabled = false;
  });

  const run = async (task, done) => {
    if (busy || !api) return;
    busy = true; say(""); hud(true);
    try { await task(); say(done || ""); }
    catch (err) { say(ERRORS[err.code] || err.message || "操作失敗，請稍後再試。"); }
    hud(false);
    busy = false;
  };
  document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
    const act = b.dataset.act;
    if (act === "leave" && !confirm("確定要退出家庭嗎？")) return;
    if (act === "logout" && !confirm("確定要登出嗎？")) return;
    run(() => api[act](), { copy: "已複製家庭 ID。" }[act]);
  }));
  // LINE Notify（由 OurHome 系統設定搬來）：中繼站 URL、Bot Token、接收對象（名稱＋User ID）。
  // 資料存在 families/{家庭ID}/settings/lineNotify，同一個家庭的成員共用；輸入停下來（離開輸入框／按 Enter）或新增、編輯、刪除後立即儲存。
  const ln = { ready: false, url: "", token: "", targets: [], edit: "" };
  let lnQ = Promise.resolve();
  const lnNewId = () => "line_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const lnClean = (v) => String(v == null ? "" : v).trim().replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, ""); // 從文件複製時常會多帶引號
  const lnUrlOk = (u) => /^https:\/\/[^\s]+$/.test(u) && u.length <= 500;
  const lnUidErr = (u) => (!u ? "請先輸入 User ID。" : /\s/.test(u) ? "User ID 不能有空白。" : u.length > 100 ? "User ID 太長。" : "");
  const lnRender = () => {
    if ($("lnUrl") !== document.activeElement) $("lnUrl").value = ln.url;
    if ($("lnToken") !== document.activeElement) $("lnToken").value = ln.token;
    $("lnAdd").textContent = ln.edit ? "儲存修改" : "新增 User ID";
    $("lnCancel").hidden = !ln.edit;
    $("lnCount").textContent = ln.targets.length ? "（" + ln.targets.length + " 個）" : "";
    const ul = $("lnList");
    ul.textContent = "";
    if (!ln.targets.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "還沒有 User ID";
      ul.append(li);
      return;
    }
    ln.targets.forEach((x) => {
      const li = document.createElement("li"), t = document.createElement("div"), main = document.createElement("b");
      t.className = "t";
      main.textContent = x.name || x.userId;
      t.append(main);
      if (x.name) { const sub = document.createElement("span"); sub.textContent = x.userId; t.append(sub); }
      li.append(t);
      [["edit", "編輯"], ["del", "刪除"]].forEach(([k, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.ln = k;
        b.dataset.id = x.id;
        b.textContent = label;
        if (k === "del") b.className = "del";
        li.append(b);
      });
      ul.append(li);
    });
  };
  const lnReadFields = () => { // 檢查並套用中繼站 URL、Bot Token；回傳錯誤訊息（沒有錯誤回傳空字串）
    const u = $("lnUrl").value.trim(), t = $("lnToken").value.trim();
    if (u && !lnUrlOk(u)) return "中繼站 URL 請貼上 https:// 開頭的網址。";
    if (/\s/.test(t) || t.length > 500) return "Bot Token 不能有空白，也不能太長。";
    ln.url = u;
    ln.token = t;
    return "";
  };
  const lnPersist = (done) => { // 依序寫入，避免快速連按時舊資料蓋掉新資料
    if (!api) return;
    const data = { relayUrl: ln.url, botToken: ln.token, targets: ln.targets.map((x) => ({ id: x.id, name: x.name, userId: x.userId })) };
    lnQ = lnQ.then(() => api.lineSave(data)).then(() => say(done || ""), (err) => say(ERRORS[err.code] || err.message || "儲存失敗，請稍後再試。"));
  };
  const lnSaveFields = () => {
    if (!ln.ready) return;
    const err = lnReadFields();
    if (err) return say(err);
    lnRender();
    lnPersist("已儲存。");
  };
  const lnClearForm = () => { ln.edit = ""; $("lnName").value = $("lnUid").value = ""; };
  const lnSubmit = () => {
    if (!ln.ready) return say("資料還在讀取，請稍候。");
    const fe = lnReadFields();
    if (fe) return say(fe);
    const uid = lnClean($("lnUid").value), name = $("lnName").value.trim().slice(0, 20), ue = lnUidErr(uid);
    if (ue) return say(ue);
    if (ln.targets.some((x) => x.id !== ln.edit && x.userId.toLowerCase() === uid.toLowerCase())) return say("這個 User ID 已經新增過了。");
    const it = ln.edit && ln.targets.find((x) => x.id === ln.edit), edited = !!it;
    if (it) { it.name = name; it.userId = uid; } else ln.targets.push({ id: lnNewId(), name, userId: uid });
    lnClearForm();
    lnRender();
    lnPersist(edited ? "已更新。" : "已新增。");
  };
  // 家庭行程設定：families/{家庭ID}/settings/calendar = { url, key }，家庭成員共用
  const loadCal = async () => {
    $("calUrl").value = $("calKey").value = "";
    $("calKey").classList.remove("show");
    $("calEye").textContent = "顯示";
    $("calEye").setAttribute("aria-pressed", "false");
    if (!api) return;
    $("calSave").disabled = true; // 讀取完成前不能儲存，避免蓋掉原本的設定
    hud(true);
    try {
      const d = await api.calLoad();
      $("calUrl").value = d.url || "";
      $("calKey").value = d.key || "";
      $("calSave").disabled = false;
    } catch (err) { say(ERRORS[err.code] || err.message || "家庭行程設定讀取失敗。"); }
    hud(false);
  };
  $("calEye").addEventListener("click", () => {
    const on = $("calKey").classList.toggle("show");
    $("calEye").textContent = on ? "隱藏" : "顯示";
    $("calEye").setAttribute("aria-pressed", String(on));
  });
  $("calSave").addEventListener("click", () => {
    const url = $("calUrl").value.trim(), key = $("calKey").value.trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) return say("網址需為 script.google.com 開頭、/exec 結尾。");
    if (!key) return say("請輸入通行碼。");
    run(async () => { await api.calTest(url, key); await api.calSave({ url, key }); }, "已連接 Google 日曆。");
  });
  const loadLine = async () => {
    Object.assign(ln, { ready: false, url: "", token: "", targets: [], edit: "" });
    $("lnName").value = $("lnUid").value = "";
    $("lnToken").classList.remove("show");
    $("lnEye").textContent = "顯示";
    $("lnEye").setAttribute("aria-pressed", "false");
    lnRender();
    if (!api) return;
    hud(true);
    try {
      const d = await api.lineLoad(), seen = new Set(), t = typeof d.botToken === "string" ? d.botToken.trim() : "", u = typeof d.relayUrl === "string" ? d.relayUrl.trim() : "";
      ln.url = lnUrlOk(u) ? u : "";
      ln.token = /\s/.test(t) || t.length > 500 ? "" : t;
      (Array.isArray(d.targets) ? d.targets : []).forEach((x) => { // 壞掉或重複的項目直接略過
        const userId = lnClean(x && (x.userId || x.botId));
        if (lnUidErr(userId) || seen.has(userId.toLowerCase())) return;
        seen.add(userId.toLowerCase());
        ln.targets.push({ id: x.id && typeof x.id === "string" ? x.id : lnNewId(), name: String(x.name || "").trim().slice(0, 20), userId });
      });
      ln.ready = true;
    } catch (err) { say(ERRORS[err.code] || err.message || "LINE Notify 設定讀取失敗。"); }
    hud(false);
    lnRender();
  };
  $("lnUrl").addEventListener("change", lnSaveFields);
  $("lnToken").addEventListener("change", lnSaveFields);
  ["lnUrl", "lnToken", "lnName", "lnUid"].forEach((id) => $(id).addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    if (id === "lnName") $("lnUid").focus(); else if (id === "lnUid") lnSubmit(); else $(id).blur();
  }));
  $("lnEye").addEventListener("click", () => {
    const on = $("lnToken").classList.toggle("show");
    $("lnEye").textContent = on ? "隱藏" : "顯示";
    $("lnEye").setAttribute("aria-pressed", String(on));
  });
  $("lnAdd").addEventListener("click", lnSubmit);
  $("lnCancel").addEventListener("click", () => { lnClearForm(); lnRender(); say(""); });
  $("lnList").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-id]"), it = b && ln.targets.find((x) => x.id === b.dataset.id);
    if (!it || !ln.ready) return;
    say("");
    if (b.dataset.ln === "edit") {
      ln.edit = it.id;
      $("lnName").value = it.name;
      $("lnUid").value = it.userId;
      lnRender();
      $("lnUid").focus();
      return;
    }
    if (!confirm("確定刪除這個 User ID 嗎？")) return;
    ln.targets = ln.targets.filter((x) => x.id !== it.id);
    if (ln.edit === it.id) lnClearForm();
    lnRender();
    lnPersist("已刪除。");
  });

  // 用戶設定：編輯（使用名稱＋大頭貼）、變更密碼，完成後回到預覽
  $("eSave").addEventListener("click", () => run(async () => { await api.saveProfile(); go("profile"); }, "已儲存。"));
  $("pwSave").addEventListener("click", () => run(async () => { await api.changepw(); go("profile"); }, "密碼已變更。"));
  // 註冊步驟 2：使用名稱
  $("wNameForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const nm = $("wNick").value.trim();
    if (!nm) return say("請輸入使用名稱。");
    run(async () => { await api.nick(nm); showStep(3); });
  });
  // 步驟 3：家庭模式
  const syncFam = () => { $("wFamNext").textContent = $("wFamMode").checked ? "下一步" : "完成"; };
  $("wFamMode").addEventListener("change", syncFam);
  $("wFamNext").addEventListener("click", () => {
    if ($("wFamMode").checked) showStep(4); else run(() => api.finish());
  });
  // 步驟 4：加入或註冊家庭 ID
  $("wBack").addEventListener("click", () => { showStep(3); $("wFamMode").checked = true; syncFam(); });
  $("wJoin").addEventListener("click", () => run(async () => { await api.join($("wJoinId").value); await api.finish(); }));
  $("wCreate").addEventListener("click", () => run(async () => {
    await api.create();
    $("wFamId").textContent = profile.familyId;
    wPick("done");
  }));
  $("wCopy").addEventListener("click", () => run(() => api.copy($("wFamId")), "已複製家庭 ID。"));
  $("wDone").addEventListener("click", () => run(() => api.finish()));
  $("forgot").addEventListener("click", () => {
    const mail = $("user").value.trim();
    if (!mail) return say("請先輸入電子郵件。");
    run(() => api.reset(mail), "若此信箱已註冊，重設信將寄達。");
  });

  // 只記住 Email；密碼交給瀏覽器／iCloud 鑰匙圈保管
  const KEY = "dailyaid.email";
  function remember(mail, pw, keep) {
    try { keep ? localStorage.setItem(KEY, mail) : localStorage.removeItem(KEY); } catch (e) { /* 無痕模式 */ }
    if (keep && window.PasswordCredential) {
      navigator.credentials.store(new PasswordCredential({ id: mail, password: pw })).catch(() => {});
    }
  }
  try { $("user").value = localStorage.getItem(KEY) || ""; } catch (e) { /* 無痕模式 */ }

  async function connect() {
    const V = "https://www.gstatic.com/firebasejs/10.12.2";
    const [{ initializeApp }, A, F] = await Promise.all(
      ["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
    const app = initializeApp(firebaseConfig);
    const auth = A.getAuth(app), db = F.getFirestore(app);

    // 資料格式與 Android 版一致：users/{uid}、families/{家庭ID}
    const userRef = () => F.doc(db, "users", auth.currentUser.uid);
    const famRef = (id) => F.doc(db, "families", id);
    const save = (data) => F.setDoc(userRef(), data, { merge: true });
    const lineRef = () => {
      if (!profile.familyId) throw new Error("尚未加入家庭。");
      return F.doc(db, "families", profile.familyId, "settings", "lineNotify");
    };

    const calRef = () => {
      if (!profile.familyId) throw new Error("尚未加入家庭。");
      return F.doc(db, "families", profile.familyId, "settings", "calendar");
    };

    const refresh = async () => {
      const u = auth.currentUser;
      if (!u) return;
      const snap = await F.getDoc(userRef());
      const data = snap.data() || {};
      if (!snap.exists()) {
        await save({ email: u.email, familyId: "", familyRole: "", ...(u.displayName && { displayName: u.displayName }) });
      }
      profile = { ...data, displayName: u.displayName || data.displayName || "", photoURL: okPhoto(data.photoURL) ? data.photoURL : "" };
      profileReady = true;
      setHasFamily(!!profile.familyId);
      setName(profile.displayName);
      setPhoto(profile.photoURL);
      setOrder(Array.isArray(profile.appOrder) ? profile.appOrder : []);
      renderApps();
      loadMembers().catch(() => {});
      render();
    };

    const loadMembers = async () => {
      const box = $("members"), list = $("memList"), fid = profile.familyId;
      if (!fid) { box.hidden = true; return; }
      const snap = await F.getDocs(F.query(F.collection(db, "users"), F.where("familyId", "==", fid)));
      const me = auth.currentUser.uid;
      const rows = snap.docs.map((d) => ({ uid: d.id, owner: d.data().familyRole === "owner", name: d.data().displayName || (d.data().email || "").split("@")[0] || "家人" }))
        .sort((x, y) => (y.uid === me) - (x.uid === me) || y.owner - x.owner || x.name.localeCompare(y.name, "zh-Hant"));
      list.innerHTML = "";
      rows.forEach((m) => {
        const li = document.createElement("li"), nm = document.createElement("span");
        nm.className = "mn";
        nm.textContent = m.name;
        if (m.uid === me) { const em = document.createElement("em"); em.textContent = "你"; nm.append(em); }
        li.append(nm);
        if (m.owner) { const r = document.createElement("span"); r.className = "role"; r.textContent = "建立者"; li.append(r); }
        list.append(li);
      });
      $("memCount").textContent = rows.length + " 人";
      box.hidden = false;
    };
    const setUserName = async (displayName) => {
      await A.updateProfile(auth.currentUser, { displayName });
      await save({ displayName, email: auth.currentUser.email });
    };
    const setFamily = async (familyId, familyRole) => {
      // 註冊流程中設好家庭，就算完成註冊
      await save({ familyId, familyRole, email: auth.currentUser.email, ...(wizard && { onboarded: true }) });
      await refresh();
    };

    api = {
      persist: (keep) => A.setPersistence(auth, keep ? A.browserLocalPersistence : A.browserSessionPersistence),
      login: (m, p) => A.signInWithEmailAndPassword(auth, m, p),
      // 註冊步驟 1：建立帳號後進入步驟 2；onboarded:false 代表還沒走完註冊，中途離開下次登入會從中斷處繼續
      register: async (m, p) => {
        wizard = 2;
        try { await A.createUserWithEmailAndPassword(auth, m, p); } catch (err) { wizard = 0; throw err; }
        $("pass").value = $("pass2").value = "";
        showStep(2);
        await save({ email: m, familyId: "", familyRole: "", onboarded: false });
        await refresh();
      },
      nick: async (name) => { await setUserName(name); await refresh(); },
      finish: async () => {
        await save({ onboarded: true, email: auth.currentUser.email });
        wizard = 0;
        await refresh();
        if (sheet.open) sheet.close();
      },
      reset: (m) => A.sendPasswordResetEmail(auth, m),
      saveOrder: (order) => save({ appOrder: order }),
      logout: async () => {
        await A.signOut(auth);
        $("pass").value = $("pass2").value = "";
      },
      saveProfile: async () => {
        const name = $("name").value.trim(), url = $("photo").value.trim();
        if (!name) throw new Error("使用名稱不能空白。");
        if (url && !okPhoto(url)) throw new Error("請貼上以 http:// 或 https:// 開頭的圖片連結。");
        await setUserName(name);
        await save({ photoURL: url, email: auth.currentUser.email });
        await refresh();
      },
      changepw: async () => {
        const cur = $("pwCur").value, n1 = $("pwNew").value, n2 = $("pwNew2").value, u = auth.currentUser;
        if (!cur) throw new Error("請輸入目前密碼。");
        if (n1.length < 6) throw new Error("新密碼至少需要 6 個字元。");
        if (n1 !== n2) throw new Error("兩次輸入的新密碼不一致。");
        if (n1 === cur) throw new Error("新密碼不能與目前密碼相同。");
        try { await A.reauthenticateWithCredential(u, A.EmailAuthProvider.credential(u.email, cur)); }
        catch (err) {
          if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") throw new Error("目前密碼不正確。");
          throw err;
        }
        await A.updatePassword(u, n1);
        $("pwCur").value = $("pwNew").value = $("pwNew2").value = "";
        try { if (localStorage.getItem(KEY)) remember(u.email, n1, true); } catch (e) { /* 忽略 */ }
      },
      copy: async (el) => {
        if (!el || !el.nodeType) el = $("famId");
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(el.textContent); return; } } catch (e) { /* 改用下面的備援 */ }
        const r = document.createRange(), sel = window.getSelection();
        r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r);
        if (!document.execCommand("copy")) throw new Error("無法自動複製，請長按家庭 ID 手動複製。");
      },
      create: async () => {
        const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => chars[n % 32]).join("");
        await F.setDoc(famRef(id), { familyName: "我的家庭", ownerUid: auth.currentUser.uid, createdAt: Date.now() });
        await setFamily(id, "owner");
      },
      join: async (raw) => {
        const id = (typeof raw === "string" ? raw : $("joinId").value).toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (id.length < 16) throw new Error("家庭 ID 格式不正確，請確認是否完整貼上。");
        if (!(await F.getDoc(famRef(id))).exists()) throw new Error("找不到此家庭 ID。");
        await setFamily(id, "member");
      },
      leave: async () => { await setFamily("", ""); pickFamily(""); },
      calLoad: async () => (await F.getDoc(calRef())).data() || {},
      calSave: (data) => F.setDoc(calRef(), data),
      calTest: async (url, key) => {
        let r;
        try { // text/plain 避免 CORS 預檢
          r = await (await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "ping", key }) })).json();
        } catch (e) { throw new Error("連不到中繼站，請檢查網址，以及部署的存取權是否為「任何人」。"); }
        if (!r.success) throw new Error(r.message || "測試失敗");
      },
      lineLoad: async () => (await F.getDoc(lineRef())).data() || {},
      lineSave: (data) => F.setDoc(lineRef(), { ...data, updatedAt: Date.now(), updatedBy: auth.currentUser.uid }),
    };

    await new Promise((ready) => A.onAuthStateChanged(auth, (u) => {
      user = u;
      profile = {};
      profileReady = false;
      if (!u) { wizard = 0; setHasFamily(false); setName(""); setPhoto(""); setOrder([]); renderApps(); }
      render();
      ready();
      if (!u) { open(); return; }
      setMode("login");
      if (wizard) return; // 註冊進行中：由 register 流程自己更新資料與畫面
      // 資料讀完才決定：沒有使用名稱 → 步驟 2；註冊沒走完 → 步驟 3；其餘直接進首頁
      hud(true); // 登入後讀取帳號資料
      refresh().then(() => {
        const n = !profile.displayName ? 2 : profile.onboarded === false ? 3 : 0;
        if (n) showStep(n); else if (sheet.open) sheet.close();
      }).catch((err) => say(ERRORS[err.code] || "帳號資料讀取失敗。")).finally(() => hud(false));
    }));
  }

  const hideSplash = () => {
    $("splash").classList.add("hide");
    setTimeout(() => $("splash").remove(), 250);
  };
  const timeout = new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 8000));
  Promise.race([connect(), timeout])
    .catch((err) => { console.error(err); if (!user) { open(); say("無法連線到登入服務。"); } })
    .finally(() => {
      hideSplash();
      const h = location.hash;
      if (user && (h === "#account" || h === "#family" || h === "#settings")) open(h.slice(1));
      if (user && h === "#logout") { // 從各應用程式頁左側「帳號」→「登出」進來
        history.replaceState(null, "", location.pathname + location.search);
        if (confirm("確定要登出嗎？")) run(() => api.logout());
      }
    }); // 從應用程式頁左側「帳號」進來

  // 離線 / 快取：計時器、碼表、計算機看過一次後，沒網路也能開（永遠先向伺服器確認新版，見 sw.js）
  if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
})();
