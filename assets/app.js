(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const sheet = $("sheet"), scroll = $("scroll"), note = $("note");

  const open = () => {
    if (sheet.open) return;
    note.textContent = "";
    sheet.style.transform = "";
    sheet.showModal();
  };
  const close = () => sheet.close();

  document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", open));
  $("close").addEventListener("click", close);
  $("guest").addEventListener("click", close);
  $("google").addEventListener("click", () => { note.textContent = "登入服務尚未啟用，請先以訪客身分繼續。"; });
  sheet.addEventListener("click", (e) => { if (e.target === sheet && e.clientY < sheet.getBoundingClientRect().top) close(); });

  // iOS 風格：下拉關閉登入視窗
  let start = null, dy = 0;
  $("grab").addEventListener("touchstart", (e) => { start = e.touches[0].clientY; dy = 0; }, { passive: true });
  $("grab").addEventListener("touchmove", (e) => {
    if (start === null) return;
    dy = Math.max(0, e.touches[0].clientY - start);
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  const end = () => { if (dy > 100) close(); else sheet.style.transform = ""; start = null; dy = 0; };
  $("grab").addEventListener("touchend", end);
  $("grab").addEventListener("touchcancel", end);

  // 大標題捲動後收合到導覽列
  scroll.addEventListener("scroll", () => $("nav").classList.toggle("show", scroll.scrollTop > 40), { passive: true });
  $("tabApps").addEventListener("click", () => scroll.scrollTo({ top: 0, behavior: "smooth" }));

  setTimeout(() => {
    $("splash").classList.add("hide");
    setTimeout(() => { $("splash").remove(); open(); }, 250);
  }, 700);
})();
