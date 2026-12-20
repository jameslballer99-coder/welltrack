/* Alfred sync: writes a short summary of each day to a private Google Calendar ("Alfred sync"),
   which Alfred reads. Only calendars this app created can be changed (calendar.app.created);
   the calendar list is read only to find that calendar again. Nothing else in Google is touched. */
(function () {
  'use strict';
  var SCOPES = 'https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.calendarlist.readonly';
  var API = 'https://www.googleapis.com/calendar/v3';
  var CAL_NAME = 'Alfred sync';
  var P = 'alfredSync.';
  var calOk = '', cfg = null, tokenClient = null, gisLoading = null, timer = 0, busy = false, again = false, lastAsk = 0, listeners = [];
  var st = { state: 'off', at: 0, error: '' };

  function get(k, d) { try { var v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function put(k, v) { try { if (v == null) localStorage.removeItem(P + k); else localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) {} }
  function set(state, error) { st.state = state; st.error = error || ''; if (state === 'ok') { st.at = Date.now(); put('at', st.at); } listeners.forEach(function (f) { try { f(status()); } catch (e) {} }); }
  function on() { return !!get('on', false) && !!get('clientId', ''); }
  function token() { var t = get('token', null); return t && t.exp > Date.now() + 60000 ? t.v : null; }

  function status() {
    var s = st.state;
    if (!on()) s = 'off';
    else if (s === 'ok' || s === 'off' || s === 'idle') s = token() ? 'ok' : 'tap';
    return { state: s, at: st.at || get('at', 0), error: st.error, clientId: get('clientId', '') };
  }

  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (gisLoading) return gisLoading;
    gisLoading = new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = function () { res(); }; s.onerror = function () { gisLoading = null; rej(new Error('Google sign-in did not load')); };
      document.head.appendChild(s);
    });
    return gisLoading;
  }
  function client() {
    if (tokenClient) return tokenClient;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: get('clientId', ''), scope: SCOPES,
      callback: function (r) {
        if (!r || r.error || !r.access_token) { set('error', r && r.error === 'access_denied' ? 'Google said no' : 'Google sign-in did not finish'); return; }
        put('token', { v: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 });
        set('idle'); push();
      },
      error_callback: function (e) { set('tap', e && e.type === 'popup_closed' ? 'Sign-in window closed' : 'Google sign-in was blocked'); }
    });
    return tokenClient;
  }
  // Must run inside a tap: browsers only allow Google's window from one.
  function ask(prompt) {
    if (!(window.google && google.accounts && google.accounts.oauth2)) { loadGis().catch(function () {}); return false; }
    lastAsk = Date.now(); set('signing');
    client().requestAccessToken({ prompt: prompt });
    return true;
  }

  function call(method, path, body) {
    var t = token(); if (!t) return Promise.reject({ status: 401 });
    return fetch(API + path, { method: method, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { if (r.status === 204) return null; return r.json().catch(function () { return null; }).then(function (j) { if (!r.ok) throw { status: r.status, body: j }; return j; }); });
  }
  function calendarId() {
    var id = get('calId', '');
    if (id && id === calOk) return Promise.resolve(id);
    var check = id ? call('GET', '/calendars/' + encodeURIComponent(id)).then(function () { return id; }, function (e) { if (e.status === 404 || e.status === 403) return ''; throw e; }) : Promise.resolve('');
    return check.then(function (found) {
      if (found) return found;
      return call('GET', '/users/me/calendarList?minAccessRole=owner&maxResults=250').then(function (l) {
        var hit = (l && l.items || []).filter(function (c) { return c.summary === CAL_NAME; })[0];
        if (hit) return hit.id;
        return call('POST', '/calendars', { summary: CAL_NAME, description: 'Daily summaries from WellTrack and Rise for Alfred. You can hide this calendar.', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Singapore' }).then(function (c) { return c.id; });
      });
    }).then(function (cid) { put('calId', cid); calOk = cid; return cid; });
  }
  function nextDay(d) { var p = d.split('-').map(Number), x = new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1)); return x.toISOString().slice(0, 10); }
  function upsert(cid, day) {
    var id = cfg.prefix + day.date.replace(/-/g, '');
    var body = {
      id: id, status: 'confirmed', summary: day.title, transparency: 'transparent',
      start: { date: day.date }, end: { date: nextDay(day.date) },
      reminders: { useDefault: false, overrides: [] },
      description: (day.text ? day.text + '\n\n' : '') + 'ALFRED_SYNC ' + JSON.stringify(day.data)
    };
    var path = '/calendars/' + encodeURIComponent(cid) + '/events/';
    return call('PUT', path + id, body).catch(function (e) { if (e.status === 404) return call('POST', path, body); throw e; });
  }

  function push() {
    if (!on() || !cfg) return;
    if (busy) { again = true; return; }
    if (!token()) { set('tap'); return; }
    busy = true; set('syncing');
    var sent = get('sent', {}), days;
    try { days = cfg.days() || []; } catch (e) { days = []; }
    var todo = days.filter(function (d) { return d && d.date && sent[d.date] !== JSON.stringify(d.data); });
    calendarId().then(function (cid) {
      return todo.reduce(function (p, d) { return p.then(function () { return upsert(cid, d).then(function () { sent[d.date] = JSON.stringify(d.data); put('sent', sent); }); }); }, Promise.resolve());
    }).then(function () { set('ok'); }, function (e) {
      if (e && e.status === 401) { put('token', null); set('tap'); }
      else set('error', e && e.status === 403 ? 'Google refused the change' : "Can't reach Google right now");
    }).then(function () { busy = false; if (again) { again = false; push(); } });
  }

  var api = {
    // cfg: { prefix: 2+ letters a-v, days(): [{date, title, text, data}] }
    init: function (c) {
      cfg = c;
      if (c.clientId && !get('clientId', '')) put('clientId', c.clientId);
      if (on()) loadGis().catch(function () {});
      // The first tap after the hour-long Google pass runs out quietly asks Google for a new one.
      document.addEventListener('click', function () {
        if (on() && !token() && Date.now() - lastAsk > 5000 && st.state !== 'signing') ask('');
      }, true);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') api.changed(); });
      setTimeout(function () { set('idle'); push(); }, 1500);
    },
    connect: function (clientId) {
      clientId = String(clientId || '').trim();
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) return 'That doesn\u2019t look like a Google client ID. It ends in .apps.googleusercontent.com.';
      if (clientId !== get('clientId', '')) { tokenClient = null; put('calId', null); put('sent', {}); put('token', null); }
      put('clientId', clientId); put('on', true);
      if (!ask('consent')) { set('tap', 'Loading Google sign-in, tap Connect again in a second'); }
      return '';
    },
    off: function () {
      var t = token();
      if (t && window.google && google.accounts && google.accounts.oauth2) try { google.accounts.oauth2.revoke(t, function () {}); } catch (e) {}
      put('on', false); put('token', null); set('off');
    },
    resend: function () { put('sent', {}); api.changed(); },
    tap: function () { return ask(''); },
    changed: function () { clearTimeout(timer); timer = setTimeout(push, 1200); },
    status: status,
    onStatus: function (f) { listeners.push(f); }
  };
  window.AlfredSync = api;
})();
