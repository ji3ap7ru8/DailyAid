import { firebaseConfig, DOMAIN } from "./firebase-config.js";

(() => {
  const $ = (id) => document.getElementById(id);
  const sheet = $("sheet"), scroll = $("scroll"), note = $("note");

  let user = null, mode = "login", api = null, busy = false;
  const say = (t) => { note.textContent = t; };
  const open = () => {
    if (!sheet.open) { say(""); sheet.showModal(); }
  };
  const render = () => {
    $("auth").hidden = !!user;
    $("account").hidden = !user;
    $("who").textContent = user ? user.email.split("@")[0] : "";
  };
  const setMode = (m) => {
    mode = m;
    const reg = m === "register";
    document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
    $("pass2").hidden = !reg;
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
    "auth/weak-password": "密碼強度不足。",
  };

  $("auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const name = $("user").value.trim().toLowerCase(), pw = $("pass").value;
    if (!/^[a-z0-9_]{4,20}$/.test(name)) return say("帳號需為 4–20 個英文字母、數字或底線。");
    if (pw.length < 6) return say("密碼至少需要 6 個字元。");
    if (mode === "register" && pw !== $("pass2").value) return say("兩次輸入的密碼不一致。");
    if (!api) return say("登入服務尚未連線，請確認網路與 Firebase 設定後重新整理。");
    busy = true; $("submit").disabled = true; say("處理中…");
    try {
      await api[mode](`${name}@${DOMAIN}`, pw);
    } catch (err) {
      say(ERRORS[err.code] || "操作失敗，請稍後再試。");
    }
    busy = false; $("submit").disabled = false;
  });

  $("logout").addEventListener("click", () => api.logout().catch(() => say("登出失敗，請再試一次。")));

  async function connect() {
    const V = "https://www.gstatic.com/firebasejs/10.12.2";
    const [{ initializeApp }, A, F] = await Promise.all(
      ["app", "auth", "firestore"].map((n) => import(`${V}/firebase-${n}.js`)));
    const app = initializeApp(firebaseConfig);
    const auth = A.getAuth(app), db = F.getFirestore(app);

    // Firestore 只存帳號資料；密碼由 Firebase Authentication 加密保管
    const saveProfile = async (u) => {
      const ref = F.doc(db, "users", u.uid);
      if (!(await F.getDoc(ref)).exists()) {
        await F.setDoc(ref, { username: u.email.split("@")[0], createdAt: F.serverTimestamp() });
      }
    };

    api = {
      login: (m, p) => A.signInWithEmailAndPassword(auth, m, p),
      register: (m, p) => A.createUserWithEmailAndPassword(auth, m, p),
      logout: () => A.signOut(auth),
    };

    await new Promise((ready) => A.onAuthStateChanged(auth, (u) => {
      user = u;
      render();
      if (u) {
        $("auth").reset(); setMode("login");
        if (sheet.open) sheet.close();
        saveProfile(u).catch((err) => console.error("帳號資料寫入失敗", err));
      } else open();
      ready();
    }));
  }

  // 大標題捲動後收合到導覽列
  scroll.addEventListener("scroll", () => $("nav").classList.toggle("show", scroll.scrollTop > 40), { passive: true });
  $("tabApps").addEventListener("click", () => scroll.scrollTo({ top: 0, behavior: "smooth" }));

  const hideSplash = () => {
    $("splash").classList.add("hide");
    setTimeout(() => $("splash").remove(), 250);
  };
  const timeout = new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 8000));
  Promise.race([connect(), timeout])
    .catch((err) => { console.error(err); if (!user) { open(); say("無法連線到登入服務。"); } })
    .finally(hideSplash);
})();
