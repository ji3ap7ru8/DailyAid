// 翻譯機資料：語言清單、Google 翻譯存取層 translatorApi。
// 之後若改用官方 Cloud Translation API，只需替換 translatorApi.translate()，畫面不用改。

export const LANGS = [
  { code: "zh-TW", name: "繁體中文", speech: "zh-TW" },
  { code: "en", name: "英文", speech: "en-US" },
  { code: "ja", name: "日文", speech: "ja-JP" },
  { code: "ko", name: "韓文", speech: "ko-KR" },
  { code: "vi", name: "越南文", speech: "vi-VN" },
  { code: "th", name: "泰文", speech: "th-TH" },
  { code: "id", name: "印尼文", speech: "id-ID" },
  { code: "zh-CN", name: "簡體中文", speech: "zh-CN" },
];
export const AUTO = { code: "auto", name: "自動偵測", speech: "" };

export const langOf = (code) => (code === "auto" ? AUTO : LANGS.find((l) => l.code === code) || LANGS[0]);

export const googleUrl = (from, to, text) =>
  "https://translate.google.com/?sl=" + encodeURIComponent(from) + "&tl=" + encodeURIComponent(to) + "&text=" + encodeURIComponent(text) + "&op=translate";

export const MAX_CHARS = 500;

export const translatorApi = {
  // 使用 Google 翻譯的公開網頁端點（無需金鑰，非官方保證）。失敗時由畫面引導改開 Google 翻譯頁面。
  translate(text, from, to, opts) {
    const signal = opts && opts.signal;
    const url = "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=" + encodeURIComponent(from) + "&tl=" + encodeURIComponent(to) + "&q=" + encodeURIComponent(text);
    return fetch(url, signal ? { signal: signal } : {}).then((res) => {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then((data) => {
      const segs = (data && data[0]) || [];
      const out = segs.map((seg) => (seg && seg[0]) || "").join("");
      if (!out) throw new Error("empty");
      return { text: out, detected: (data && data[2]) || null };
    });
  },
};
