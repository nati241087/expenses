/* Sends waiting expenses to the box (docs/b-006/spec.md). No DOM here: window.PExpSync in the browser, require() in node.
   An expense counts as sent only after the box confirmed that exact version of it. */
(function (root) {
  'use strict';

  var KEY = 'pexp.sync.v1';
  var CHUNK = 50;
  var TIMEOUT = 25000;
  var BACKOFF = [5000, 20000, 60000, 300000, 900000];
  var CHECK_EVERY = 10 * 60000;

  /* d: { core, storage, fetch, getPayload, now, setTimer, clearTimer, onChange } */
  function createSync(d) {
    var core = d.core;
    var conn = null;            // { secret, origin, gen, sent: Map, lastOkAt }; gen: marks of another gen are never mixed in
    var epoch = 0;              // changes on connect / disconnect / resend; answers to older requests are ignored
    var keys = null;            // { secret, promise }
    var running = null, again = false, wantCheck = false;
    var problem = '';           // '' | 'offline' | 'server' | 'full' | 'revoked'
    var fails = 0, retryTimer = 0, lastCheck = 0;
    var attempt = 0, connecting = null;     // the connection being made now, so it can be cancelled
    var stuck = new Map();      // id -> version that cannot be packed

    function changed() { if (d.onChange) { try { d.onChange(); } catch (e) { /* the screen must not break sending */ } } }

    function read() {
      try {
        var o = JSON.parse(d.storage.getItem(KEY));
        var ok = o && core.parseCode(core.makeCode(o.secret, o.origin));
        if (!ok) return null;
        var sent = new Map();
        Object.entries(o.sent && typeof o.sent === 'object' ? o.sent : {}).forEach(function (e) {
          if (typeof e[1] === 'number') sent.set(e[0], e[1]);
        });
        return { secret: ok.secret, origin: ok.origin, gen: typeof o.gen === 'number' ? o.gen : 0, sent: sent, lastOkAt: typeof o.lastOkAt === 'number' ? o.lastOkAt : 0 };
      } catch (e) { return null; }
    }
    function write(c) {
      try {
        d.storage.setItem(KEY, JSON.stringify({ secret: c.secret, origin: c.origin, gen: c.gen, sent: Object.fromEntries(c.sent), lastOkAt: c.lastOkAt }));
        return true;
      } catch (e) { return false; }
    }

    function same(a, b) { return !!a && !!b && a.secret === b.secret && a.origin === b.origin && a.gen === b.gen; }
    function newGen() { var c = read(); return Math.max(d.now(), (c ? c.gen : 0) + 1, (conn ? conn.gen : 0) + 1); }
    function mergeMarks(c) { c.sent.forEach(function (v, id) { if (!(conn.sent.get(id) >= v)) conn.sent.set(id, v); }); }

    function waitingRows() {
      if (!conn) return [];
      return d.getPayload().expenses
        .filter(function (e) { var s = conn.sent.get(e.id); return s === undefined || e.updatedAt > s; })
        .sort(function (a, b) { return a.updatedAt - b.updatedAt; });
    }
    function isStuck(e) { return stuck.get(e.id) === e.updatedAt; }

    function status() {
      var rows = waitingRows();
      return {
        connected: !!conn, problem: conn ? problem : '', lastOkAt: conn ? conn.lastOkAt : 0, sending: !!running,
        waiting: rows.length, stuck: rows.filter(isStuck).length, origin: conn ? conn.origin : ''
      };
    }

    function keysFor(secret) {
      if (!keys || keys.secret !== secret) keys = { secret: secret, promise: core.phoneKeys(secret) };
      return keys.promise;
    }

    /* -> { ok:true, body } or { ok:false, problem } */
    async function call(c, method, path, body, ctl) {
      ctl = ctl || new AbortController();
      var timer = d.setTimer(function () { ctl.abort(); }, TIMEOUT);
      try {
        var k = await keysFor(c.secret);
        var headers = { Authorization: 'Bearer ' + k.writeToken };
        if (body) headers['Content-Type'] = 'application/json';
        var r = await d.fetch(c.origin + path, {
          method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal,
          credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', mode: 'cors'
        });
        if (r.status === 401) return { ok: false, problem: 'revoked' };
        if (r.status === 507) return { ok: false, problem: 'full' };
        if (r.status !== 200) return { ok: false, problem: 'server' };
        var o = null;
        try { o = JSON.parse(await r.text()); } catch (e) { if (ctl.signal.aborted) throw e; }
        return o && o.ok === true ? { ok: true, body: o } : { ok: false, problem: 'server' };   // e.g. a wifi login page
      } catch (e) {
        return { ok: false, problem: 'offline' };
      } finally { d.clearTimer(timer); }
    }

    function good() {
      problem = ''; fails = 0; conn.lastOkAt = d.now(); lastCheck = conn.lastOkAt;
    }
    function save() {
      var now = read();                                 // another window may have marked, disconnected or reconnected
      if (!same(now, conn)) { reload(); return; }       // never write an old secret, or marks from before "send all again"
      mergeMarks(now);
      write(conn);                                      // on failure the marks stay in memory; sending twice is harmless
    }

    async function pass() {
      while (conn) {
        var c = conn, at = epoch;
        var payload = d.getPayload();
        var rows = waitingRows().filter(function (e) { return !isStuck(e); }).slice(0, CHUNK);
        if (!rows.length) {
          if (!wantCheck) return;
          wantCheck = false;
          var p = await call(c, 'GET', '/v1/ping');
          if (at !== epoch) continue;
          if (!p.ok) return failed(p.problem);
          good(); save(); changed();
          continue;
        }
        var k = await keysFor(c.secret), items = [], marks = [];
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          var cat = payload.categories.find(function (x) { return x.id === row.cat; }) || null;
          try { items.push(await core.seal(k, { row: row, cat: cat })); marks.push([row.id, row.updatedAt]); }
          catch (e) { stuck.set(row.id, row.updatedAt); }
        }
        if (at !== epoch || !items.length) continue;
        var r = await call(c, 'POST', '/v1/items', { items: items });
        if (at !== epoch) continue;
        if (!r.ok) return failed(r.problem);
        marks.forEach(function (m) { if (!(c.sent.get(m[0]) >= m[1])) c.sent.set(m[0], m[1]); });
        good(); wantCheck = false; save(); changed();
      }
    }

    function failed(what) {
      problem = what; wantCheck = false;
      if (what === 'revoked') { fails = 0; return; }                 // retrying cannot help; tried again on the next opening
      retryTimer = d.setTimer(function () { return kick(true); }, BACKOFF[Math.min(fails++, BACKOFF.length - 1)]);
    }

    /* Call after every change, on start, when online, when visible. Never throws. check: also verify a quiet connection. */
    function kick(check) {
      if (!conn) return Promise.resolve();
      if (check && (problem || d.now() - lastCheck > CHECK_EVERY)) wantCheck = true;
      if (running) { again = true; return running; }
      if (!wantCheck && !waitingRows().some(function (e) { return !isStuck(e); })) return Promise.resolve();
      d.clearTimer(retryTimer);
      running = (async function () {
        try { do { again = false; await pass(); } while (again && !problem); }
        catch (e) { failed('server'); }
        running = null;
        changed();
      })();
      return running;
    }

    function reset() { epoch++; d.clearTimer(retryTimer); problem = ''; fails = 0; stuck.clear(); }

    /* -> {ok:true} | {ok:true, later:true} (no network yet) | {ok:false, reason:'code'|'revoked'|'storage'|'cancelled'}
       Answers once the connection is saved; the upload goes on in the background. */
    async function connect(text) {
      var c = core.parseCode(text);
      if (!c) return { ok: false, reason: 'code' };
      cancelConnect();
      var me = attempt, ctl = connecting = new AbortController();
      var next = { secret: c.secret, origin: c.origin, gen: 0, sent: new Map(), lastOkAt: 0 };
      var r = await call(next, 'GET', '/v1/ping', null, ctl);
      if (me !== attempt) return { ok: false, reason: 'cancelled' };
      connecting = null;
      if (!r.ok && r.problem === 'revoked') return { ok: false, reason: 'revoked' };
      if (r.ok && r.body.role !== 'write') return { ok: false, reason: 'code' };
      next.gen = newGen();
      if (r.ok) next.lastOkAt = d.now();
      if (!write(next)) return { ok: false, reason: 'storage' };
      reset(); conn = next; lastCheck = next.lastOkAt;
      changed();
      if (!r.ok) { failed(r.problem); changed(); return { ok: true, later: true }; }
      kick();
      return { ok: true };
    }
    function cancelConnect() { attempt++; if (connecting) connecting.abort(); connecting = null; }

    function disconnect() {
      cancelConnect();
      try { d.storage.removeItem(KEY); } catch (e) { return false; }
      reset(); conn = null; keys = null; changed();
      return true;
    }

    /* -> false when the cleared marks could not be saved: then nothing changes, so "all sent" is never claimed by mistake. */
    async function resendAll() {
      if (!conn) return false;
      var next = { secret: conn.secret, origin: conn.origin, gen: newGen(), sent: new Map(), lastOkAt: conn.lastOkAt };
      if (!write(next)) return false;
      reset(); conn = next; wantCheck = true; changed();
      await kick();
      return true;
    }

    /* Another window changed the settings. */
    function reload() {
      var c = read();
      if (same(c, conn)) { mergeMarks(c); conn.lastOkAt = Math.max(conn.lastOkAt, c.lastOkAt); }
      else if (c || conn) { reset(); conn = c; lastCheck = 0; }
      changed();
    }

    conn = read();
    return { status: status, kick: kick, connect: connect, cancelConnect: cancelConnect, disconnect: disconnect, resendAll: resendAll, reload: reload };
  }

  var api = { createSync: createSync, KEY: KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PExpSync = api;
})(typeof self !== 'undefined' ? self : this);
