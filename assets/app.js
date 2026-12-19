import { firebaseConfig } from "./firebase-config.js";
import { visibleApps, setHasFamily } from "./apps.js";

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
      grid.append(li);
      const li2 = li.cloneNode(true), im2 = li2.querySelector("img");
      im2.width = im2.height = 28;
      side.append(li2);
    });
  };
  renderApps();

  let user = null, mode = "login", api = null, busy = false;
  const say = (t) => { note.textContent = t; };
  // 懸浮載入動畫：計數式，登入＋讀取帳號資料等連續動作期間只會亮一個；放在視窗內才不會被 dialog 蓋住
  let hudN = 0;
  const placeHud = () => { if (hudN) ($("sheet").open ? sheet : document.body).append($("hud")); };
  const hud = (on) => {
    hudN = Math.max(0, hudN + (on ? 1 : -1));
    $("hud").hidden = !hudN;
    placeHud();
  };
  const open = () => {
    if (!sheet.open) { say(""); sheet.showModal(); placeHud(); }
  };
  sheet.addEventListener("close", placeHud);
  let profile = {}, profileReady = false;
  let wizard = 0; // 註冊步驟：0 = 沒在註冊；2 使用名稱、3 是否家庭模式、4 家庭 ID
  const render = () => {
    $("auth").hidden = !!user;
    $("account").hidden = !user || !!wizard;
    $("wizard").hidden = !wizard;
    sheet.classList.toggle("signed", !!user);
    document.querySelectorAll("[data-step]").forEach((s) => { s.hidden = Number(s.dataset.step) !== wizard; });
    $("wStep").textContent = "步驟 " + wizard;
    if (!user) return;
    $("who").textContent = user.email;
    $("sideWho").textContent = profile.displayName || user.email;
    $("name").value = profile.displayName || "";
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

  document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", open));
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  $("close").addEventListener("click", () => sheet.close());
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
  setSection(location.hash === "#account" ? "secAcct" : "tabApps");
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
    run(() => api[act](), { rename: "使用名稱已更新。", copy: "已複製家庭 ID。" }[act]);
  }));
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
    try { keep ? localStorage.setItem(KEY, mail) : localStorage.removeItem(KEY); } catch {}
    if (keep && window.PasswordCredential) {
      navigator.credentials.store(new PasswordCredential({ id: mail, password: pw })).catch(() => {});
    }
  }
  try { $("user").value = localStorage.getItem(KEY) || ""; } catch {}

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

    const refresh = async () => {
      const u = auth.currentUser;
      if (!u) return;
      const snap = await F.getDoc(userRef());
      const data = snap.data() || {};
      if (!snap.exists()) {
        await save({ email: u.email, familyId: "", familyRole: "", ...(u.displayName && { displayName: u.displayName }) });
      }
      profile = { ...data, displayName: u.displayName || data.displayName || "" };
      profileReady = true;
      setHasFamily(!!profile.familyId);
      renderApps();
      render();
    };

    const setName = async (displayName) => {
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
      nick: async (name) => { await setName(name); await refresh(); },
      finish: async () => {
        await save({ onboarded: true, email: auth.currentUser.email });
        wizard = 0;
        await refresh();
        if (sheet.open) sheet.close();
      },
      reset: (m) => A.sendPasswordResetEmail(auth, m),
      logout: async () => {
        await A.signOut(auth);
        $("pass").value = $("pass2").value = "";
      },
      rename: async () => {
        const name = $("name").value.trim();
        if (!name) throw new Error("使用名稱不能空白。");
        await setName(name);
        await refresh();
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
    };

    await new Promise((ready) => A.onAuthStateChanged(auth, (u) => {
      user = u;
      profile = {};
      profileReady = false;
      if (!u) { wizard = 0; setHasFamily(false); renderApps(); }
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
    .finally(() => { hideSplash(); if (location.hash === "#account" && user) open(); }); // 從應用程式頁左側「帳號」進來

  // 離線 / 快取：計時器、碼表、計算機看過一次後，沒網路也能開（永遠先向伺服器確認新版，見 sw.js）
  if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
})();
