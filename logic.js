/* Pure logic for the private-expenses app. No DOM, no storage: usable in the browser (window.PExp) and in node. */
(function (root) {
  'use strict';

  var DEFAULT_CATS = [
    { id: 'food', name: 'אוכל', icon: '🍕', color: '#ef4444' },
    { id: 'super', name: 'סופר', icon: '🛒', color: '#f97316' },
    { id: 'out', name: 'יציאות', icon: '🎭', color: '#eab308' },
    { id: 'cloth', name: 'ביגוד', icon: '👕', color: '#ec4899' },
    { id: 'maint', name: 'אחזקה', icon: '🔧', color: '#6366f1' },
    { id: 'misc', name: 'שונות', icon: '📦', color: '#64748b' },
    { id: 'sea', name: 'ים', icon: '🌊', color: '#0ea5e9' },
    { id: 'abu', name: 'אבו', icon: '🍽️', color: '#84cc16' },
    { id: 'hlth', name: 'רפואה', icon: '💊', color: '#10b981' },
    { id: 'car2', name: 'רכב', icon: '🚗', color: '#8b5cf6' }
  ];
  var EXTRA_COLORS = ['#14b8a6', '#f43f5e', '#a855f7', '#0891b2', '#d97706', '#65a30d', '#db2777', '#4f46e5'];
  var MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
  var WEEKDAYS = ['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'יום שישי', 'שבת'];
  var DAY_MS = 86400000;
  var MAX_AMOUNT = 1e9;

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function localDateStr(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function isRealDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function validAmount(a) {
    return typeof a === 'number' && isFinite(a) && a > 0 && a <= MAX_AMOUNT &&
      Math.abs(a * 100 - Math.round(a * 100)) < 1e-6;
  }

  function parseAmount(v) {
    if (typeof v !== 'string') return null;
    var s = v.replace(/[\s₪]/g, '');
    if (!/^\d+([.,]\d{1,2})?$/.test(s)) return null;
    var n = Number(s.replace(',', '.'));
    n = Math.round(n * 100) / 100;
    return validAmount(n) ? n : null;
  }

  function uuid(c) {
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var bytes = [], i;
    if (c && typeof c.getRandomValues === 'function') {
      var arr = new Uint8Array(16);
      c.getRandomValues(arr);
      for (i = 0; i < 16; i++) bytes.push(arr[i]);
    } else {
      for (i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256));
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var h = bytes.map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function newId() {
    return 'm-' + uuid(typeof crypto !== 'undefined' ? crypto : null);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function emptyState() {
    return { v: 1, customCats: [], expenses: [], lastSentAt: 0, lastCat: '' };
  }

  function nextStamp(prev, now) {
    return Math.max(now, (prev || 0) + 1);
  }

  function cleanNote(n) {
    return String(n == null ? '' : n).trim().slice(0, 500);
  }

  function withState(s, patch) {
    var o = {}, k;
    for (k in s) o[k] = s[k];
    for (k in patch) o[k] = patch[k];
    return o;
  }

  function addExpense(state, f, now) {
    var e = {
      id: newId(), date: f.date, cat: f.cat, amount: f.amount,
      note: cleanNote(f.note), updatedAt: nextStamp(0, now), deleted: false
    };
    return withState(state, { expenses: state.expenses.concat([e]), lastCat: f.cat });
  }

  function updateExpense(state, id, patch, now) {
    return withState(state, {
      expenses: state.expenses.map(function (e) {
        if (e.id !== id) return e;
        var n = {};
        for (var k in e) n[k] = e[k];
        if (patch.date !== undefined) n.date = patch.date;
        if (patch.cat !== undefined) n.cat = patch.cat;
        if (patch.amount !== undefined) n.amount = patch.amount;
        if (patch.note !== undefined) n.note = cleanNote(patch.note);
        n.updatedAt = nextStamp(e.updatedAt, now);
        return n;
      })
    });
  }

  function deleteExpense(state, id, now) {
    return withState(state, {
      expenses: state.expenses.map(function (e) {
        if (e.id !== id) return e;
        var n = {};
        for (var k in e) n[k] = e[k];
        n.deleted = true;
        n.updatedAt = nextStamp(e.updatedAt, now);
        return n;
      })
    });
  }

  function allCats(state) { return DEFAULT_CATS.concat(state.customCats || []); }

  function addCategory(state, f) {
    var name = String(f.name == null ? '' : f.name).trim().slice(0, 30);
    if (!name) return state;
    var taken = allCats(state).some(function (c) { return c.name === name; });
    if (taken) return state;
    var icon = String(f.icon == null ? '' : f.icon).trim().slice(0, 8) || '🏷️';
    var color = EXTRA_COLORS[(state.customCats || []).length % EXTRA_COLORS.length];
    var c = { id: newId(), name: name, icon: icon, color: color };
    return withState(state, { customCats: (state.customCats || []).concat([c]) });
  }

  function monthOf(date) { return date.slice(0, 7); }

  function monthItems(expenses, ym) {
    return expenses
      .filter(function (e) { return !e.deleted && monthOf(e.date) === ym; })
      .sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return b.updatedAt - a.updatedAt;
      });
  }

  function cents(a) { return Math.round(a * 100); }

  function monthTotals(expenses, ym) {
    var total = 0, by = {};
    monthItems(expenses, ym).forEach(function (e) {
      var c = cents(e.amount);
      total += c;
      by[e.cat] = (by[e.cat] || 0) + c;
    });
    var list = Object.keys(by).map(function (k) { return { cat: k, total: by[k] / 100 }; });
    list.sort(function (a, b) { return b.total - a.total; });
    return { total: total / 100, byCat: list };
  }

  function groupByDay(items) {
    var out = [], idx = {};
    items.forEach(function (e) {
      if (!(e.date in idx)) { idx[e.date] = out.length; out.push({ date: e.date, items: [], c: 0 }); }
      var g = out[idx[e.date]];
      g.items.push(e);
      g.c += cents(e.amount);
    });
    return out.map(function (g) { return { date: g.date, items: g.items, total: g.c / 100 }; });
  }

  function shiftMonth(ym, delta) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + delta;
    y += Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    return y + '-' + pad(m + 1);
  }

  function monthLabel(ym) { return MONTHS[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4); }

  function dayLabel(date) {
    var d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
    return WEEKDAYS[d.getDay()] + ', ' + d.getDate() + '.' + (d.getMonth() + 1);
  }

  function formatMoney(n) {
    var whole = Math.abs(n % 1) < 1e-9;
    var s = whole ? String(Math.round(n)) : n.toFixed(2);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return '₪' + parts.join('.');
  }

  function exportPayload(state, now) {
    return {
      app: 'private-expenses',
      version: 1,
      exportedAt: now.toISOString(),
      categories: allCats(state).map(function (c) { return { id: c.id, name: c.name, icon: c.icon, color: c.color }; }),
      expenses: state.expenses.map(function (e) {
        return { id: e.id, date: e.date, cat: e.cat, amount: e.amount, note: e.note, updatedAt: e.updatedAt, deleted: !!e.deleted };
      })
    };
  }

  function exportFileName(now) { return 'הוצאות-' + localDateStr(now) + '.txt'; }

  function cleanExpense(e) {
    if (!e || typeof e !== 'object') return null;
    if (typeof e.id !== 'string' || !e.id || e.id.length > 100) return null;
    if (!isRealDate(e.date)) return null;
    if (typeof e.cat !== 'string' || !e.cat || e.cat.length > 100) return null;
    if (!validAmount(e.amount)) return null;
    if (typeof e.updatedAt !== 'number' || !isFinite(e.updatedAt) || e.updatedAt < 0) return null;
    return {
      id: e.id, date: e.date, cat: e.cat, amount: e.amount,
      note: cleanNote(e.note), updatedAt: e.updatedAt, deleted: e.deleted === true
    };
  }

  function cleanCat(c) {
    if (!c || typeof c !== 'object') return null;
    if (typeof c.id !== 'string' || !c.id || c.id.length > 100) return null;
    var name = String(c.name == null ? '' : c.name).trim().slice(0, 30);
    if (!name) return null;
    var color = /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : '#64748b';
    return { id: c.id, name: name, icon: String(c.icon == null ? '🏷️' : c.icon).slice(0, 8) || '🏷️', color: color };
  }

  function mergeCats(state, cats) {
    var known = {};
    allCats(state).forEach(function (c) { known[c.id] = true; });
    var add = [];
    (cats || []).forEach(function (raw) {
      var c = cleanCat(raw);
      if (c && !known[c.id]) { known[c.id] = true; add.push(c); }
    });
    return add.length ? (state.customCats || []).concat(add) : (state.customCats || []);
  }

  function mergeImport(state, file) {
    if (!file || typeof file !== 'object' || file.app !== 'private-expenses') {
      return { ok: false, reason: 'not-ours' };
    }
    if (file.version !== 1) return { ok: false, reason: 'version' };
    if (!Array.isArray(file.expenses)) return { ok: false, reason: 'shape' };
    var byId = Object.create(null);          // ids come from a file; a name like "constructor" is only a name
    state.expenses.forEach(function (e, i) { byId[e.id] = i; });
    var list = state.expenses.slice();
    var added = 0, updated = 0, skipped = 0;
    file.expenses.forEach(function (raw) {
      var e = cleanExpense(raw);
      if (!e) { skipped++; return; }
      if (!(e.id in byId)) { byId[e.id] = list.length; list.push(e); added++; }
      else if (e.updatedAt > list[byId[e.id]].updatedAt) { list[byId[e.id]] = e; updated++; }
    });
    var next = withState(state, { expenses: list });
    next.customCats = mergeCats(state, file.categories);
    return { ok: true, state: next, added: added, updated: updated, skipped: skipped };
  }

  function parseStored(raw) {
    if (raw == null) return { state: emptyState(), corrupt: false };
    var o;
    try { o = JSON.parse(raw); } catch (e) { return { state: emptyState(), corrupt: true }; }
    if (!o || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.expenses)) {
      return { state: emptyState(), corrupt: true };
    }
    var dropped = 0, expenses = [];
    o.expenses.forEach(function (e) {
      var c = cleanExpense(e);
      if (c) expenses.push(c); else dropped++;
    });
    var cats = [];
    (Array.isArray(o.customCats) ? o.customCats : []).forEach(function (c) {
      var k = cleanCat(c);
      if (k) cats.push(k); else dropped++;
    });
    return {
      state: {
        v: 1, customCats: cats, expenses: expenses,
        lastSentAt: typeof o.lastSentAt === 'number' && isFinite(o.lastSentAt) ? o.lastSentAt : 0,
        lastCat: typeof o.lastCat === 'string' ? o.lastCat : ''
      },
      corrupt: dropped > 0
    };
  }

  function needsReminder(state, now) {
    var since = state.lastSentAt || 0;
    var changed = state.expenses.filter(function (e) { return e.updatedAt > since; });
    if (!changed.length) return false;
    if (since) return now - since > 7 * DAY_MS;
    var oldest = Math.min.apply(null, changed.map(function (e) { return e.updatedAt; }));
    return now - oldest > 7 * DAY_MS;
  }

  var api = {
    DEFAULT_CATS: DEFAULT_CATS, localDateStr: localDateStr, isRealDate: isRealDate, parseAmount: parseAmount,
    uuid: uuid, newId: newId, esc: esc, emptyState: emptyState, addExpense: addExpense,
    updateExpense: updateExpense, deleteExpense: deleteExpense, allCats: allCats, addCategory: addCategory,
    monthItems: monthItems, monthTotals: monthTotals, groupByDay: groupByDay, shiftMonth: shiftMonth,
    monthLabel: monthLabel, dayLabel: dayLabel, formatMoney: formatMoney, exportPayload: exportPayload,
    exportFileName: exportFileName, mergeImport: mergeImport, parseStored: parseStored,
    needsReminder: needsReminder
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PExp = api;
})(typeof self !== 'undefined' ? self : this);
