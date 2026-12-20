/* Alfred sync: writes a short summary of each day to a private Google Calendar ("Alfred sync"),
   which Alfred reads. Only calendars this app created can be changed (calendar.app.created);
   the calendar list is read only to find that calendar again. Nothing else in Google is touched.
   Sign-in goes to Google's page and straight back here (no pop-up), which also works in the
   installed phone app. Google's pass lasts an hour; on the next open the app quietly renews it. */
(function () {
  'use strict';
  var S_APP = 'https://www.googleapis.com/auth/calendar.app.created';
  var S_LIST = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
  var API = 'https://www.googleapis.com/calendar/v3';
  var CAL_NAME = 'Alfred sync';
  var P = 'alfredSync.';
  var calOk = '', cfg = null, timer = 0, busy = false, again = false, listeners = [];
  var st = { state: 'idle', error: '' };

  function get(k, d) { try { var v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function put(k, v) { try { if (v == null) localStorage.removeItem(P + k); else localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) {} }
  function set(state, error) { st.state = state; st.error = error || ''; if (error) put('err', error); else if (state === 'ok') put('err', null); if (state === 'ok') put('at', Date.now()); listeners.forEach(function (f) { try { f(status()); } catch (e) {} }); }
  function relay() { return String(get('relay', '') || ''); }
  function on() { return !!relay() || (!!get('on', false) && !!get('clientId', '')); }
  function token() { var t = get('token', null); return t && t.exp > Date.now() + 60000 ? t.v : null; }
  function home() { return new URL('./', location.href).href.split('#')[0].split('?')[0]; }

  function status() {
    var s = st.state;
    if (!on()) s = 'off';
    else if (relay()) { if (s === 'idle') s = get('at', 0) ? 'ok' : 'idle'; }
    else if (s === 'idle' || s === 'ok') s = token() ? (get('at', 0) ? 'ok' : 'idle') : (get('everToken', false) ? 'renew' : 'signin');
    return { state: s, at: get('at', 0), error: st.error || get('err', '') || '', clientId: get('clientId', ''), relay: !!relay() };
  }

  // A setup link (…#alfred-relay=<your script's link>) saves the script link after you confirm it.
  (function readSetupLink() {
    var h = location.hash || '', i = h.indexOf('alfred-relay=');
    if (i < 0) return;
    var url = decodeURIComponent(h.slice(i + 13).split('&')[0]);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return;
    var ok = true; try { ok = window.confirm('Send this app\u2019s daily summaries to Alfred through your script?\n\n' + url); } catch (e) {}
    if (ok) { put('relay', url); put('sent', {}); put('wsent', {}); put('err', null); }
  })();
  // Back from Google: the pass comes in the part of the address after #.
  (function readReturn() {
    var h = location.hash || '';
    if (h.indexOf('access_token=') < 0 && h.indexOf('error=') < 0) return;
    var q = {}; h.slice(1).split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); });
    var expect = get('state', ''), ret = get('ret', '');
    put('state', null);
    try { history.replaceState(null, '', location.pathname + location.search + (ret || '')); } catch (e) {}
    if (!q.state || q.state !== expect) return; // not a sign-in this app started
    if (q.error) {
      put('failAt', Date.now());
      st.error = q.error === 'access_denied' ? 'Google sign-in was cancelled or blocked' : q.error === 'interaction_required' || q.error === 'login_required' || q.error === 'consent_required' ? 'Google needs you to tap Connect again' : 'Google said: ' + q.error;
      put('err', st.error);
      return;
    }
    var granted = String(q.scope || '');
    if (granted && granted.indexOf(S_APP) < 0) { put('err', 'Calendar access wasn\u2019t ticked on Google\u2019s screen. Tap Connect and tick both boxes.'); put('failAt', Date.now()); return; }
    put('token', { v: q.access_token, exp: Date.now() + (Number(q.expires_in) || 3600) * 1000 });
    if (granted) put('scopes', granted);
    put('everToken', true); put('failAt', null); put('err', null);
  })();

  function signIn(prompt) {
    var stateV = Math.random().toString(36).slice(2) + Date.now().toString(36);
    put('state', stateV);
    var p = { client_id: get('clientId', ''), redirect_uri: home(), response_type: 'token', scope: S_APP + ' ' + S_LIST, include_granted_scopes: 'true', state: stateV };
    if (prompt) p.prompt = prompt;
    var u = 'https://accounts.google.com/o/oauth2/v2/auth?' + Object.keys(p).map(function (k) { return k + '=' + encodeURIComponent(p[k]); }).join('&');
    set('signing');
    location.assign(u);
  }

  function call(method, path, body) {
    var t = token(); if (!t) return Promise.reject({ status: 401 });
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
    return fetch(API + path, { method: method, cache: 'no-store', signal: ctl ? ctl.signal : undefined, headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { clearTimeout(to); if (r.status === 204) return null; return r.json().catch(function () { return null; }).then(function (j) { if (!r.ok) throw { status: r.status, body: j }; return j; }); },
        function (e) { clearTimeout(to); throw { status: 0, msg: e && e.name === 'AbortError' ? 'Google took too long to answer' : 'No connection to Google' }; });
  }
  function calendarId() {
    var id = get('calId', '');
    if (id && id === calOk) return Promise.resolve(id);
    var check = id ? call('GET', '/calendars/' + encodeURIComponent(id)).then(function () { return id; }, function (e) { if (e.status === 404 || e.status === 403) return ''; throw e; }) : Promise.resolve('');
    return check.then(function (found) {
      if (found) return found;
      var make = function () { return call('POST', '/calendars', { summary: CAL_NAME, description: 'Daily summaries from ' + (cfg.name || 'your apps') + ' for Alfred. You can hide this calendar.', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Singapore' }).then(function (c) { return c.id; }, function (e) { e.step = 'creating the Alfred sync calendar'; throw e; }); };
      // Reading the calendar list is only to find this app's calendar again; if Google didn't grant it, make one.
      var sc = String(get('scopes', ''));
      if (sc && sc.indexOf(S_LIST) < 0) return make();
      return call('GET', '/users/me/calendarList?minAccessRole=owner&maxResults=250').then(function (l) {
        var hit = (l && l.items || []).filter(function (c) { return c.summary === CAL_NAME && String(c.description || '').indexOf(cfg.name || '') >= 0; })[0];
        return hit ? hit.id : make();
      }, function (e) { if (e.status === 403) return make(); throw e; });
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
    return call('PUT', path + id, body).catch(function (e) { if (e.status === 404) return call('POST', path, body); throw e; }).catch(function (e) { if (!e.step) e.step = 'saving today\u2019s summary'; throw e; });
  }
  function googleMsg(e) {
    var m = e && e.body && e.body.error && (e.body.error.message || e.body.error.status);
    if (e && e.msg) return e.msg;
    if (m && /has not been used|is disabled|accessNotConfigured/i.test(m)) return 'the Google Calendar API isn\u2019t turned on in your Google Cloud project';
    if (e && e.status === 403) return 'Google refused' + (e.step ? ' ' + e.step : '') + ': ' + (m || 'no permission');
    return m ? 'Google said: ' + String(m).slice(0, 160) : 'Google answered with an error' + (e && e.status ? ' (' + e.status + ')' : '');
  }

  // Timed events (Rise workouts) go to a second calendar of their own, so they can be shown or hidden together.
  var wcalOk = '';
  function workoutCal() {
    var id = get('wcalId', '');
    if (id && id === wcalOk) return Promise.resolve(id);
    var check = id ? call('GET', '/calendars/' + encodeURIComponent(id)).then(function () { return id; }, function (e) { if (e.status === 404 || e.status === 403) return ''; throw e; }) : Promise.resolve('');
    return check.then(function (found) {
      if (found) return found;
      return call('POST', '/calendars', { summary: cfg.workoutCalendar, description: 'Workouts from ' + (cfg.name || 'your app') + '. Change a time in the app and it moves here.', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Singapore' })
        .then(function (c) { return c.id; }, function (e) { e.step = 'creating the ' + cfg.workoutCalendar + ' calendar'; throw e; });
    }).then(function (cid) { put('wcalId', cid); wcalOk = cid; return cid; });
  }
  function hm(t, add) { var p = t.split(':').map(Number), m = p[0] * 60 + p[1] + (add || 0); return { d: Math.floor(m / 1440), t: String(Math.floor(m % 1440 / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') }; }
  function addD(d, n) { var p = d.split('-').map(Number), x = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)); return x.toISOString().slice(0, 10); }
  function pushWorkouts() {
    if (!cfg.workouts) return Promise.resolve();
    var w; try { w = cfg.workouts() || { from: '', to: '', list: [] }; } catch (e) { return Promise.resolve(); }
    var sent = get('wsent', {}), tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Singapore';
    var want = {}; (w.list || []).forEach(function (x) { if (x && x.date && /^\d\d:\d\d$/.test(x.start || '')) want[x.date] = x; });
    var jobs = [];
    Object.keys(want).forEach(function (d) {
      var x = want[d], key = JSON.stringify(x); if (sent[d] === key) return;
      jobs.push(function (cid) {
        var id = cfg.workoutPrefix + d.replace(/-/g, ''), e = hm(x.start, Math.max(10, x.minutes || 45));
        var body = { id: id, status: 'confirmed', summary: x.title, description: x.text || '',
          start: { dateTime: d + 'T' + x.start + ':00', timeZone: tz }, end: { dateTime: addD(d, e.d) + 'T' + e.t + ':00', timeZone: tz },
          reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] } };
        var path = '/calendars/' + encodeURIComponent(cid) + '/events/';
        return call('PUT', path + id, body).catch(function (er) { if (er.status === 404) return call('POST', path, body); throw er; })
          .then(function () { sent[d] = key; put('wsent', sent); }, function (er) { if (!er.step) er.step = 'saving a workout'; throw er; });
      });
    });
    // A day in the window that no longer has a workout loses its event.
    Object.keys(sent).forEach(function (d) {
      if (want[d] || d < w.from || d > w.to) return;
      jobs.push(function (cid) {
        return call('DELETE', '/calendars/' + encodeURIComponent(cid) + '/events/' + cfg.workoutPrefix + d.replace(/-/g, ''))
          .catch(function (er) { if (er.status === 404 || er.status === 410) return null; throw er; })
          .then(function () { delete sent[d]; put('wsent', sent); });
      });
    });
    Object.keys(sent).forEach(function (d) { if (d < addD(w.from, -60)) { delete sent[d]; put('wsent', sent); } });
    if (!jobs.length) return Promise.resolve();
    return workoutCal().then(function (cid) { return jobs.reduce(function (p, j) { return p.then(function () { return j(cid); }); }, Promise.resolve()); });
  }

  // Through your own Google Apps Script: it runs as you and never needs a sign-in on the phone.
  function pushRelay() {
    if (busy) { again = true; return; }
    busy = true; set('syncing');
    var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Singapore';
    var sent = get('sent', {}), wsent = get('wsent', {}), ops = [], marks = [];
    var days = []; try { days = cfg.days() || []; } catch (e) {}
    days.forEach(function (d) {
      if (!d || !d.date || sent[d.date] === JSON.stringify(d.data)) return;
      ops.push({ type: 'day', id: cfg.prefix + d.date.replace(/-/g, ''), title: d.title, tz: tz, description: (d.text ? d.text + '\n\n' : '') + 'ALFRED_SYNC ' + JSON.stringify(d.data) });
      marks.push(function () { sent[d.date] = JSON.stringify(d.data); });
    });
    if (cfg.workouts) {
      var w = { from: '', to: '', list: [] }; try { w = cfg.workouts() || w; } catch (e) {}
      var want = {}; (w.list || []).forEach(function (x) { if (x && x.date && /^\d\d:\d\d$/.test(x.start || '')) want[x.date] = x; });
      Object.keys(want).forEach(function (d) {
        var x = want[d], k = JSON.stringify(x); if (wsent[d] === k) return;
        ops.push({ type: 'timed', id: cfg.workoutPrefix + d.replace(/-/g, ''), title: x.title, description: x.text || '', start: x.start, minutes: x.minutes, tz: tz });
        marks.push(function () { wsent[d] = k; });
      });
      Object.keys(wsent).forEach(function (d) {
        if (want[d] || d < w.from || d > w.to) return;
        ops.push({ type: 'delete', id: cfg.workoutPrefix + d.replace(/-/g, '') });
        marks.push(function () { delete wsent[d]; });
      });
    }
    if (!ops.length) { busy = false; set('ok'); return; }
    var body = JSON.stringify({ ops: ops }), url = relay();
    var ctl = typeof AbortController === 'function' ? new AbortController() : null, to = setTimeout(function () { if (ctl) ctl.abort(); }, 30000);
    fetch(url, { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.json().catch(function () { return { ok: r.ok }; }); },
        function (e) { // some phones won't let the page read the script's answer; send it anyway and trust it
          if (e && e.name === 'AbortError') throw e;
          return fetch(url, { method: 'POST', body: body, mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' } }).then(function () { return { ok: true, blind: true }; });
        })
      .then(function (res) {
        clearTimeout(to);
        if (!res || res.ok === false) throw { msg: 'your Alfred sync script said: ' + String(res && res.error || 'error').slice(0, 120) };
        var failed = (res.failed || []).length;
        marks.forEach(function (f, i) { if (!res.failed || res.failed.every(function (x) { return x.indexOf(ops[i].id) !== 0; })) f(); });
        put('sent', sent); put('wsent', wsent);
        if (failed) set('error', 'the script couldn\u2019t save ' + failed + ' item' + (failed === 1 ? '' : 's') + ': ' + String(res.failed[0]).slice(0, 100)); else set('ok');
      })
      .catch(function (e) { clearTimeout(to); set('error', e && e.msg ? e.msg : e && e.name === 'AbortError' ? 'your Alfred sync script took too long to answer' : 'no connection to your Alfred sync script'); })
      .then(function () { busy = false; if (again) { again = false; push(); } });
  }

  function push() {
    if (!on() || !cfg) return;
    if (relay()) return pushRelay();
    if (busy) { again = true; return; }
    if (!token()) { set('idle'); return; }
    busy = true; set('syncing');
    var sent = get('sent', {}), days;
    try { days = cfg.days() || []; } catch (e) { days = []; }
    var todo = days.filter(function (d) { return d && d.date && sent[d.date] !== JSON.stringify(d.data); });
    calendarId().then(function (cid) {
      return todo.reduce(function (p, d) { return p.then(function () { return upsert(cid, d).then(function () { sent[d.date] = JSON.stringify(d.data); put('sent', sent); }); }); }, Promise.resolve());
    }).then(pushWorkouts).then(function () { set('ok'); }, function (e) {
      if (e && e.status === 401) { put('token', null); set('idle'); }
      else set('error', googleMsg(e));
    }).then(function () { busy = false; if (again) { again = false; push(); } });
  }
  // Renew Google's pass when the app opens, unless a recent try failed or something is mid-typing.
  function renewIfNeeded() {
    if (relay() || !on() || token() || !get('everToken', false) || !navigator.onLine) return false;
    var f = get('failAt', 0); if (f && Date.now() - f < 30 * 60000) return false;
    var a = document.activeElement; if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return false;
    put('ret', location.hash || ''); signIn('none'); return true;
  }

  var api = {
    // cfg: { prefix: 2+ letters a-v, clientId, days(): [{date, title, text, data}] }
    init: function (c) {
      cfg = c;
      if (c.clientId && !get('clientId', '')) put('clientId', c.clientId);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') api.changed(); });
      setTimeout(function () { if (!renewIfNeeded()) { set('idle'); push(); } }, 800);
    },
    connect: function (clientId) {
      clientId = String(clientId || '').trim();
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) return 'That doesn\u2019t look like a Google client ID. It ends in .apps.googleusercontent.com.';
      if (clientId !== get('clientId', '')) { put('calId', null); put('sent', {}); put('token', null); }
      put('clientId', clientId); put('on', true); put('failAt', null); put('err', null);
      put('ret', location.hash || ''); signIn('consent');
      return '';
    },
    setRelay: function (url) {
      url = String(url || '').trim();
      if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return 'That doesn\u2019t look like your script\u2019s web app link. It starts with https://script.google.com/macros/s/ and ends with /exec.';
      put('relay', url); put('sent', {}); put('wsent', {}); put('err', null); set('idle'); api.changed();
      return '';
    },
    off: function () {
      put('relay', null);
      var t = get('token', null);
      if (t && t.v) try { fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t.v), { method: 'POST' }).catch(function () {}); } catch (e) {}
      put('on', false); put('token', null); put('err', null); set('idle');
    },
    resend: function () { put('sent', {}); put('wsent', {}); if (relay()) { api.changed(); return; } if (!token()) { put('ret', location.hash || ''); signIn(get('everToken', false) ? '' : 'consent'); } else api.changed(); },
    tap: function () { if (relay()) { put('sent', {}); api.changed(); return; } put('ret', location.hash || ''); signIn(''); },
    changed: function () { clearTimeout(timer); timer = setTimeout(push, 1200); },
    status: status,
    // A short reason when sync is on but stuck and needs a tap from you; empty otherwise.
    needsYou: function () {
      var x = status();
      if (x.state === 'signin') return 'Google sign-in isn\u2019t finished';
      if (x.state === 'renew') return x.error ? x.error : 'Google\u2019s pass ran out';
      if (x.state === 'error') return x.error || 'Google answered with an error';
      return '';
    },
    onStatus: function (f) { listeners.push(f); }
  };
  window.AlfredSync = api;
})();
