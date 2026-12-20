// Alfred sync relay: your phone WellTrack and Rise send their summaries here, and this script,
// running as you, writes them to your "Alfred sync" and "Rise workouts" calendars.
// It only ever opens those two calendars, and only changes events it made.
var CALS = ['Alfred sync', 'Rise workouts'];
var KINDS = { fd: 'Alfred sync', tr: 'Alfred sync', rk: 'Rise workouts' };

function doPost(e) {
  var out = { ok: true, done: [], failed: [] };
  try {
    var b = JSON.parse(e.postData.contents);
    var lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      (b.ops || []).slice(0, 40).forEach(function (op) {
        try { apply(op); out.done.push(op.id); } catch (err) { out.failed.push(op.id + ': ' + err); }
      });
    } finally { lock.releaseLock(); }
  } catch (err) { out = { ok: false, error: String(err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
function doGet() { return ContentService.createTextOutput('Alfred sync relay is running.'); }

function cal(name) {
  if (CALS.indexOf(name) < 0) throw 'unknown calendar';
  var c = CalendarApp.getCalendarsByName(name)[0];
  return c || CalendarApp.createCalendar(name, { summary: 'Written by your WellTrack and Rise apps for Alfred.' });
}
function day(s) { return Utilities.parseDate(s, Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function at(d, t, tz) { return Utilities.parseDate(d + ' ' + t, tz || 'Asia/Singapore', 'yyyy-MM-dd HH:mm'); }
function clip(s, n) { return String(s == null ? '' : s).slice(0, n); }

function apply(op) {
  var id = String(op.id || ''), m = id.match(/^(fd|tr|rk)(\d{8})$/);
  if (!m) throw 'bad id';
  var c = cal(KINDS[m[1]]), props = PropertiesService.getScriptProperties();
  var key = c.getId() + '/' + id, evId = props.getProperty(key), ev = evId ? c.getEventById(evId) : null;
  var date = m[2].slice(0, 4) + '-' + m[2].slice(4, 6) + '-' + m[2].slice(6);
  if (!ev) { // an event the earlier sign-in method made for the same day
    var tag = m[1] === 'fd' ? 'welltrack-today' : m[1] === 'tr' ? 'rise-today' : null;
    var probe = Utilities.parseDate(date + ' 12:00', Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
    ev = c.getEventsForDay(probe).filter(function (x) {
      var d = x.getDescription() || '';
      return tag ? d.indexOf('"kind":"' + tag + '"') >= 0 : x.getTitle().indexOf('Rise \u00b7') === 0;
    })[0] || null;
  }
  if (op.type === 'delete') { if (ev) ev.deleteEvent(); props.deleteProperty(key); return; }
  var title = clip(op.title, 120), desc = clip(op.description, 6000);
  if (op.type === 'day') {
    if (ev && !ev.isAllDayEvent()) { ev.deleteEvent(); ev = null; }
    if (ev) { ev.setTitle(title); ev.setDescription(desc); ev.setAllDayDate(day(date)); }
    else { ev = c.createAllDayEvent(title, day(date), { description: desc }); ev.removeAllReminders(); }
    ev.setTransparency(CalendarApp.EventTransparency.TRANSPARENT);
  } else if (op.type === 'timed') {
    if (!/^\d\d:\d\d$/.test(op.start || '')) throw 'bad time';
    var s = at(date, op.start, op.tz), e = new Date(s.getTime() + Math.max(10, Math.min(300, +op.minutes || 45)) * 60000);
    if (ev && ev.isAllDayEvent()) { ev.deleteEvent(); ev = null; }
    if (ev) { ev.setTitle(title); ev.setDescription(desc); ev.setTime(s, e); }
    else { ev = c.createEvent(title, s, e, { description: desc }); ev.removeAllReminders(); ev.addPopupReminder(30); }
  } else throw 'bad type';
  props.setProperty(key, ev.getId());
}

// Run this once from the editor to allow calendar access and check it works.
function setup() { CALS.forEach(cal); Logger.log('Ready: ' + CALS.join(', ')); }
