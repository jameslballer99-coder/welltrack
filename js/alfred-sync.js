/* Alfred sync: sends a short summary of each day (and, from Rise, the coming workouts) to your own
   Google Apps Script, which runs as you and writes them to your "Alfred sync" and "Rise workouts"
   calendars. The phone never signs in to Google and holds no Google pass, only the script's link. */
(function () {
  'use strict';
  var P = 'alfredSync.';
  var cfg = null, timer = 0, busy = false, again = false, listeners = [];
  var st = { state: 'idle', error: '' };
  var LINK = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

  function get(k, d) { try { var v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function put(k, v) { try { if (v == null) localStorage.removeItem(P + k); else localStorage.setItem(P + k, JSON.stringify(v)); } catch (e) {} }
  function set(state, error) { st.state = state; st.error = error || ''; if (error) put('err', error); else if (state === 'ok') put('err', null); if (state === 'ok') put('at', Date.now()); listeners.forEach(function (f) { try { f(status()); } catch (e) {} }); }
  function relay() { var u = String(get('relay', '') || ''); return LINK.test(u) ? u : ''; }
  function on() { return !!relay(); }

  // The Google sign-in this app used before is gone: drop anything it left on this phone.
  ['token', 'clientId', 'on', 'everToken', 'state', 'ret', 'scopes', 'calId', 'wcalId', 'failAt'].forEach(function (k) { put(k, null); });

  function status() {
    var s = st.state;
    if (!on()) s = 'off';
    else if (s === 'idle') s = get('at', 0) ? 'ok' : 'idle';
    return { state: s, at: get('at', 0), error: st.error || get('err', '') || '', relay: on() };
  }

  // A setup link (…#alfred-relay=<your script's link>) saves the script link after you confirm it.
  (function readSetupLink() {
    var h = location.hash || '', i = h.indexOf('alfred-relay=');
    if (i < 0) return;
    var url = decodeURIComponent(h.slice(i + 13).split('&')[0]);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (!LINK.test(url)) return;
    var ok = true; try { ok = window.confirm('Send this app\u2019s daily summaries to Alfred through your script?\n\n' + url); } catch (e) {}
    if (ok) { put('relay', url); put('sent', {}); put('wsent', {}); put('err', null); }
  })();

  function push() {
    if (!on() || !cfg) return;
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

  var api = {
    // cfg: { prefix, days(): [{date, title, text, data}], workouts?(): {from, to, list}, workoutPrefix }
    init: function (c) {
      cfg = c;
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') api.changed(); });
      setTimeout(function () { set('idle'); push(); }, 800);
    },
    setRelay: function (url) {
      url = String(url || '').trim();
      if (!LINK.test(url)) return 'That doesn\u2019t look like your script\u2019s web app link. It starts with https://script.google.com/macros/s/ and ends with /exec.';
      put('relay', url); put('sent', {}); put('wsent', {}); put('err', null); set('idle'); api.changed();
      return '';
    },
    off: function () { put('relay', null); put('err', null); set('idle'); },
    resend: function () { put('sent', {}); put('wsent', {}); api.changed(); },
    tap: function () { put('sent', {}); api.changed(); },
    changed: function () { clearTimeout(timer); timer = setTimeout(push, 1200); },
    status: status,
    // A short reason when sync is on but stuck; empty otherwise.
    needsYou: function () { var x = status(); return x.state === 'error' ? (x.error || 'your Alfred sync script answered with an error') : ''; },
    onStatus: function (f) { listeners.push(f); }
  };
  window.AlfredSync = api;
})();
