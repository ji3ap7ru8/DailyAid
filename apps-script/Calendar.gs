/**
 * DailyAid「家庭行程」中繼站（Google Apps Script 網頁應用程式）
 * 以部署者的身分讀寫 Google 日曆，家人使用網站時不需要登入 Google。
 *
 * 請建立「獨立的新專案」（不要和 LINE 中繼站 Code.gs 放在一起，兩邊都有 doPost）。
 * 1. 貼上本檔案，把 KEY 改成自己的通行碼（至少 8 個字）
 * 2. 上方函式選 setup → 執行 → 授權
 * 3. 部署 → 新增部署作業 → 網頁應用程式 → 執行身分「我」→ 誰可以存取「任何人」→ 複製 /exec 網址
 * 4. 網站「家庭設定 → 家庭行程設定」填入網址與通行碼
 * 之後修改程式，要「管理部署作業 → 編輯 → 新版本」才會生效。
 */
var KEY = "請改成你的通行碼";
var CALENDAR_NAME = "家庭行程"; // 沒有這個日曆時會自動建立
var TIME_ZONE = "Asia/Taipei";

function setup() {
  Logger.log("使用日曆：" + calendar_().getName());
}

function calendar_() {
  var list = CalendarApp.getOwnedCalendarsByName(CALENDAR_NAME);
  return list.length ? list[0] : CalendarApp.createCalendar(CALENDAR_NAME, { timeZone: TIME_ZONE });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    if (KEY === "請改成你的通行碼" || KEY.length < 8) return json_({ success: false, message: "請先在 Calendar.gs 設定至少 8 個字的 KEY，再部署新版本" });
    if (req.key !== KEY) return json_({ success: false, message: "通行碼不正確" });
    if (req.action === "ping") { calendar_(); return json_({ success: true }); }

    var cal = calendar_();
    var tz = cal.getTimeZone();

    if (req.action === "list") {
      var from = parse_(req.from, "00:00", tz);
      var to = new Date(parse_(req.to, "00:00", tz).getTime() + 86400000);
      return json_({ success: true, events: cal.getEvents(from, to).map(function (ev) { return toJson_(ev, tz); }) });
    }
    if (req.action === "create") {
      save_(cal, null, req.event, tz);
      return json_({ success: true });
    }

    var ev = cal.getEventById(String(req.id || ""));
    if (!ev) return json_({ success: false, message: "找不到行程，可能已被刪除" });
    if (ev.isRecurringEvent()) return json_({ success: false, message: "重複行程請到 Google 日曆修改" });
    if (req.action === "update") save_(cal, ev, req.event, tz);
    else if (req.action === "delete") ev.deleteEvent();
    else return json_({ success: false, message: "不支援的動作" });
    return json_({ success: true });
  } catch (err) {
    return json_({ success: false, message: "日曆中繼站錯誤：" + err });
  }
}

function doGet() {
  return json_({ success: true, message: "DailyAid 家庭行程中繼站運作中" });
}

function parse_(date, time, tz) {
  return Utilities.parseDate(date + " " + time, tz, "yyyy-MM-dd HH:mm");
}

// 整天行程以「指令碼時區」的日期為準，取中午避免跨日
function day_(date, add) {
  var p = date.split("-");
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + (add || 0), 12);
}

function save_(cal, ev, d, tz) {
  var title = String(d.title || "").slice(0, 100);
  var opts = { location: String(d.location || "").slice(0, 200), description: String(d.note || "").slice(0, 1000) };
  // Google 日曆整天行程的結束日「不包含」當天，所以要加 1
  if (d.allDay) {
    if (!ev) { cal.createAllDayEvent(title, day_(d.startDate), day_(d.endDate, 1), opts); return; }
    ev.setAllDayDates(day_(d.startDate), day_(d.endDate, 1));
  } else {
    var start = parse_(d.startDate, d.startTime, tz);
    var end = parse_(d.endDate, d.endTime, tz);
    if (!ev) { cal.createEvent(title, start, end, opts); return; }
    ev.setTime(start, end);
  }
  ev.setTitle(title);
  ev.setLocation(opts.location);
  ev.setDescription(opts.description);
}

function toJson_(ev, tz) {
  var allDay = ev.isAllDayEvent();
  var zone = allDay ? Session.getScriptTimeZone() : tz;
  var start = allDay ? ev.getAllDayStartDate() : ev.getStartTime();
  // 結束時間減 1 毫秒：剛好 00:00 結束的行程不算在隔天
  var last = allDay
    ? new Date(ev.getAllDayEndDate().getTime() - 43200000)
    : new Date(Math.max(start.getTime(), ev.getEndTime().getTime() - 1));
  var f = function (d, pattern) { return Utilities.formatDate(d, zone, pattern); };
  return {
    id: ev.getId(),
    title: ev.getTitle(),
    allDay: allDay,
    recurring: ev.isRecurringEvent(),
    startDate: f(start, "yyyy-MM-dd"),
    endDate: f(last, "yyyy-MM-dd"),
    startTime: allDay ? "" : f(start, "HH:mm"),
    endTime: allDay ? "" : f(ev.getEndTime(), "HH:mm"),
    location: ev.getLocation(),
    note: ev.getDescription()
  };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
