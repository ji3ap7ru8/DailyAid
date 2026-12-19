import { firebaseConfig } from "./firebase-config.js";
import { APPS } from "./apps.js";

(() => {
  const $ = (id) => document.getElementById(id);
  const sheet = $("sheet"), scroll = $("scroll"), note = $("note");

  $("appGrid").append(...APPS.map(({ name, icon, url, family }) => {
    const li = document.createElement("li"), a = document.createElement("a"), img = new Image(), label = document.createElement("span");
    a.href = url;
    // 需要家庭 ID 的應用程式：已確認尚未綁定家庭時，不進入，改開帳號視窗
    if (family) a.addEventListener("click", (e) => {
      if (!profileReady || profile.familyId) return;
      e.preventDefault();
      open();
      say(`請先加入或建立家庭，才能使用「${name}」。`);
    });
    img.src = icon;
    img.alt = "";
    img.width = img.height = 64;
    img.decoding = "async";
    label.textContent = name;
    a.append(img, label);
    li.append(a);
    return li;
  }));

  let user = null, mode = "login", api = null, busy = false;
  const say = (t) => { note.textContent = t; };
  const open = () => {
    if (!sheet.open) { say(""); sheet.showModal(); }
  };
  let profile = {}, profileReady = false;
  const render = () => {
    $("auth").hidden = !!user;
    $("account").hidden = !user;
    sheet.classList.toggle("signed", !!user);
    if (!user) return;
    $("who").textContent = user.email;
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
  const setMode = (m) => {
    mode = m;
    const reg = m === "register";
    document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
    $("pass2").hidden = !reg;
    $("nick").hidden = !reg;
    $("forgot").hidden = reg;
    $("pass").autocomplete = reg ? "new-password" : "current-password";
    $("submit").textContent = reg ? "建立帳號" : "登入";
    say("");
  };

  document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", open));
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  $("close").addEventListener("click", () => sheet.close());
  // 未登入時不能關閉登入視窗
  sheet.addEventListener("cancel", (e) => { if (!user) e.preventDefault(); });
  sheet.addEventListener("close", () => { if (!user) open(); });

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
    if (mode === "register" && !$("nick").value.trim()) return say("請輸入暱稱。");
    busy = true; $("submit").disabled = true; say("處理中…");
    try {
      const keep = $("remember").checked;
      await api.persist(keep);
      await api[mode](mail, pw, $("nick").value.trim());
      remember(mail, pw, keep);
      say("");
    } catch (err) {
      say(ERRORS[err.code] || "操作失敗，請稍後再試。");
    }
    busy = false; $("submit").disabled = false;
  });

  const run = async (task, done) => {
    if (busy || !api) return;
    busy = true; say("處理中…");
    try { await task(); say(done || ""); }
    catch (err) { say(ERRORS[err.code] || err.message || "操作失敗，請稍後再試。"); }
    busy = false;
  };
  document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
    const act = b.dataset.act;
    if (act === "leave" && !confirm("確定要退出家庭嗎？")) return;
    if (act === "logout" && !confirm("確定要登出嗎？")) return;
    run(() => api[act](), { rename: "暱稱已更新。", copy: "已複製家庭 ID。" }[act]);
  }));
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
      render();
    };

    const setName = async (displayName) => {
      await A.updateProfile(auth.currentUser, { displayName });
      await save({ displayName, email: auth.currentUser.email });
    };
    const setFamily = async (familyId, familyRole) => {
      await save({ familyId, familyRole, email: auth.currentUser.email });
      await refresh();
    };

    api = {
      persist: (keep) => A.setPersistence(auth, keep ? A.browserLocalPersistence : A.browserSessionPersistence),
      login: (m, p) => A.signInWithEmailAndPassword(auth, m, p),
      register: async (m, p, nick) => {
        await A.createUserWithEmailAndPassword(auth, m, p);
        if (nick) await setName(nick);
        await refresh();
      },
      reset: (m) => A.sendPasswordResetEmail(auth, m),
      logout: async () => {
        await A.signOut(auth);
        $("pass").value = $("pass2").value = "";
      },
      rename: async () => {
        const name = $("name").value.trim();
        if (!name) throw new Error("暱稱不能空白。");
        await setName(name);
        await refresh();
      },
      copy: async () => {
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(profile.familyId); return; } } catch (e) { /* 改用下面的備援 */ }
        const r = document.createRange(), sel = window.getSelection();
        r.selectNodeContents($("famId")); sel.removeAllRanges(); sel.addRange(r);
        if (!document.execCommand("copy")) throw new Error("無法自動複製，請長按家庭 ID 手動複製。");
      },
      create: async () => {
        const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => chars[n % 32]).join("");
        await F.setDoc(famRef(id), { familyName: "我的家庭", ownerUid: auth.currentUser.uid, createdAt: Date.now() });
        await setFamily(id, "owner");
      },
      join: async () => {
        const id = $("joinId").value.toUpperCase().replace(/[^A-Z0-9]/g, "");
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
      render();
      if (u) {
        setMode("login");
        if (sheet.open) sheet.close();
        refresh().catch((err) => say(ERRORS[err.code] || "帳號資料讀取失敗。"));
      } else open();
      ready();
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
