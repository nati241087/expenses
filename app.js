/* Screens for the private-expenses app. All text is Hebrew; every user string goes through esc(). */
(function () {
  'use strict';
  var P = window.PExp;
  var Core = window.SyncCore;    // may be missing if an update was only partly downloaded: entry must still work
  var sync = null;
  var esc = P.esc;
  var KEY = 'pexp.v1';
  var HINT_KEY = 'pexp.hint';
  var appEl = document.getElementById('app');
  var tabsEl = document.getElementById('tabs');
  var sheetEl = document.getElementById('sheet');
  var toastEl = document.getElementById('toast');

  var S = P.emptyState();
  var readOnly = false;          // true when the stored data is damaged and could not be set aside
  var notices = [];              // persistent banners {text, bad}
  var view = 'add';
  var month = P.localDateStr(new Date()).slice(0, 7);
  var draft = { cat: '', date: P.localDateStr(new Date()), dateAuto: true, amount: '', note: '', err: '' };
  var installEvent = null;
  var toastTimer = 0;
  var lastRaw = null;            // what storage held when S was last read or written
  var pairCode = '';             // the code shown in the connection sheet; kept in memory only
  var pairBusy = false;

  /* ---------- storage ---------- */
  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); }
    catch (e) { readOnly = true; notices.push({ bad: true, text: 'הדפדפן לא מאפשר לשמור נתונים במכשיר, אז הוצאות לא יישמרו. בדקו שאתם לא במצב גלישה פרטית.' }); return; }
    var r = P.parseStored(raw);
    S = r.state; lastRaw = raw;
    if (r.corrupt) {
      var aside = KEY + '.corrupt.' + Date.now();
      try {
        localStorage.setItem(aside, raw);
        notices.push({ bad: true, text: 'חלק מהנתונים השמורים היו פגומים. הועתק גיבוי של הנתונים המקוריים בצד, ומה שאפשר היה לקרוא נטען.' });
      } catch (e) {
        readOnly = true;
        notices.push({ bad: true, text: 'הנתונים השמורים פגומים ולא הצלחנו לשמור מהם עותק, ולכן לא נשמור שינויים כדי לא לדרוס אותם. פנו אליי לעזרה.' });
      }
    }
    if (!draft.cat) draft.cat = S.lastCat || P.DEFAULT_CATS[0].id;
  }

  /* The browser tab and the installed app can be open together and share storage: take the newest copy before changing it. */
  function refresh() {
    if (readOnly) return false;
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { return false; }
    if (raw === null || raw === lastRaw) return false;
    var r = P.parseStored(raw);
    if (r.corrupt) return false;
    S = r.state; lastRaw = raw;
    return true;
  }

  function persist(next) {
    if (readOnly) { toast('לא ניתן לשמור כרגע: הנתונים השמורים פגומים.', true); return false; }
    try {
      var raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      lastRaw = raw;
    } catch (e) {
      toast('השמירה נכשלה, ההוצאה לא נשמרה. ייתכן שהמקום במכשיר אזל.', true);
      return false;
    }
    S = next;
    if (sync) sync.kick();          // in the background; saving never waits for it
    return true;
  }

  function askPersistent() {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* best effort */ }
  }

  /* ---------- helpers ---------- */
  function catOf(id) {
    var all = P.allCats(S);
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return { id: id, name: 'אחר', icon: '📦', color: '#64748b' };
  }
  function money(n) { return '<bdi dir="ltr">' + esc(P.formatMoney(n)) + '</bdi>'; }

  function toast(msg, bad) {
    toastEl.textContent = msg;
    toastEl.className = 'toast' + (bad ? ' bad' : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, bad ? 6000 : 2600);
  }

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function hintDismissed() { try { return localStorage.getItem(HINT_KEY) === '1'; } catch (e) { return false; } }

  /* ---------- shared pieces ---------- */
  function unsentCount() {
    var since = S.lastSentAt || 0;
    return S.expenses.filter(function (e) { return e.updatedAt > since; }).length;
  }

  /* ---------- connection to the computer ---------- */
  function syncStatus() {
    try { if (sync) return sync.status(); } catch (e) { /* treated as not connected */ }
    return { connected: false, problem: '', lastOkAt: 0, waiting: 0, stuck: 0, sending: false };
  }
  function whenTxt(ms) {
    var d = new Date(ms), t = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return (P.localDateStr(d) === P.localDateStr(new Date()) ? 'היום' : 'ב-' + d.getDate() + '.' + (d.getMonth() + 1)) + ' בשעה ' + t;
  }
  function waitTxt(n) { return n === 1 ? 'הוצאה אחת ממתינה לשליחה למחשב' : n + ' הוצאות ממתינות לשליחה למחשב'; }

  function syncIndHtml() {
    var s = syncStatus();
    if (!s.connected) return '';
    if (s.problem === 'revoked') return '<button type="button" class="ind bad" data-act="goto-more">החיבור בוטל, צריך לחבר מחדש</button>';
    if (!s.waiting || s.sending) return '';
    return '<button type="button" class="ind" data-act="goto-more">⏳ ' + esc(waitTxt(s.waiting)) + '</button>';
  }

  function pairFormHtml() {
    return '<label class="f">הקוד מהמחשב<input id="pair" type="text" dir="ltr" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="2000"></label>' +
      '<p class="err" id="pair-err" role="alert"></p>' +
      '<div class="gap"><button type="button" class="primary" data-act="pair-paste">חיבור</button></div>';
  }
  function syncCardHtml() {
    if (!sync) return '<b>חיבור למחשב</b><p class="muted">החיבור עוד לא זמין. סגרו את האפליקציה ופתחו אותה שוב כשיש אינטרנט.</p>';
    var s = syncStatus(), h = '<b>חיבור למחשב</b>';
    if (!s.connected) {
      return h + '<p class="st">לא מחובר</p>' +
        '<p class="muted">כדי שההוצאות יעברו למחשב לבד, הדביקו כאן את הקוד שמופיע בפיננסי PRO תחת ״חיבור לטלפון״.</p>' + pairFormHtml();
    }
    if (s.problem === 'revoked') {
      return h + '<p class="st bad">החיבור בוטל, צריך לחבר מחדש</p>' +
        '<p class="muted">ההוצאות שמורות בטלפון. הדביקו קוד חדש מפיננסי PRO, תחת ״חיבור לטלפון״.</p>' + pairFormHtml() +
        '<div class="gap"><button type="button" class="danger wide" data-act="unpair-ask">ניתוק</button></div>';
    }
    h += s.lastOkAt ? '<p class="st ok">מחובר</p>' : '<p class="st">הקוד נשמר, עוד לא הצלחנו להתחבר</p>';
    h += '<p class="muted">' + (s.lastOkAt ? 'הוצאות עוברות לפיננסי PRO לבד. עבר בהצלחה ' + esc(whenTxt(s.lastOkAt)) + '.' : 'ננסה שוב לבד. אם זה נמשך, בדקו שהקוד הועתק במלואו.') + '</p>';
    if (s.waiting) h += '<p class="muted">' + esc(waitTxt(s.waiting)) + '.</p>'; else if (s.lastOkAt) h += '<p class="muted">הכול נשלח.</p>';
    if (s.problem === 'full') h += '<p class="muted">אין מקום להוצאות נוספות עד שפיננסי PRO ייפתח במחשב.</p>';
    else if (s.problem && s.lastOkAt) h += '<p class="muted">אין כרגע קשר. ננסה שוב לבד.</p>';
    if (s.stuck) h += '<p class="muted">יש הוצאות שלא ניתן לשלוח (' + s.stuck + '). אפשר להעביר אותן עם קובץ.</p>';
    return h + '<div class="row2"><button type="button" class="ghost" data-act="resend">שלח הכול שוב</button>' +
      '<button type="button" class="danger" data-act="unpair-ask">ניתוק</button></div>';
  }

  var lastCard = '';
  /* Refreshes only the connection parts, so typing elsewhere on the screen is never disturbed. */
  function syncChanged() {
    var ind = document.getElementById('sync-ind'), card = document.getElementById('sync-card');
    if (ind) { var i = syncIndHtml(); if (ind.innerHTML !== i) ind.innerHTML = i; }
    if (card) {
      var h = syncCardHtml(), field = document.getElementById('pair');
      if (h === lastCard || pairBusy || (field && field.value && h.indexOf('id="pair"') > 0)) return;
      card.innerHTML = lastCard = h;
    }
  }

  function pairSheet(code) {
    var c = Core && Core.parseCode(code);
    if (!c) { toast('הקוד לא שלם, כדאי להעתיק אותו שוב', true); return; }
    cancelPair();
    pairCode = code;
    var toApp = isIos() && !isStandalone();
    var connect = '<div class="gap"><button type="button" class="' + (toApp ? 'ghost wide' : 'primary') + '" data-act="pair-go">' + (toApp ? 'חיבור כאן בדפדפן' : 'חיבור') + '</button></div>';
    var copy = '<div class="gap"><button type="button" class="' + (toApp ? 'primary' : 'ghost wide') + '" data-act="pair-copy">העתק קוד</button></div>';
    var how = '<p class="muted">' + (toApp ? 'באייפון' : 'האפליקציה כבר במסך הבית של אייפון?') +
      ' העתיקו את הקוד, פתחו את האפליקציה ממסך הבית והדביקו אותו תחת ״עוד״.</p>';
    sheetEl.innerHTML = '<div class="overlay"><div class="sheet" role="dialog" aria-modal="true" aria-label="חיבור למחשב">' +
      '<h1>חיבור למחשב</h1>' +
      '<p>אחרי החיבור, ההוצאות מהטלפון יעברו לפיננסי PRO לבד.</p>' +
      (syncStatus().connected ? '<p><b>זה יחליף את החיבור הקיים.</b></p>' : '') +
      '<p class="muted">חברו רק אם הקוד הגיע מהמחשב שלכם. הכתובת: <bdi dir="ltr" class="addr">' + esc(c.origin.replace(/^https:\/\//, '')) + '</bdi></p>' +
      (toApp ? how + copy + connect : connect + how + copy) +
      '<div id="pair-manual"></div><p class="err" id="pair-err" role="alert"></p>' +
      '<div class="gap"><button type="button" class="ghost wide" data-act="pair-cancel">ביטול</button></div></div></div>';
  }

  /* From here on nothing of the connection being made is saved or sent, whatever arrives later. */
  function cancelPair() { pairCode = ''; pairBusy = false; if (sync) sync.cancelConnect(); }

  function pairWith(code, btn, fromSheet) {
    var errEl = document.getElementById('pair-err');
    if (!sync || pairBusy) return;
    if (!Core.parseCode(code)) { errEl.textContent = 'הקוד לא שלם, כדאי להעתיק אותו שוב'; return; }
    pairBusy = true; btn.disabled = true; btn.textContent = 'מתחבר…'; errEl.textContent = '';
    sync.connect(code).then(function (r) {
      if (r.reason === 'cancelled') return;
      pairBusy = false; btn.disabled = false; btn.textContent = 'חיבור';
      if (!r.ok) {
        errEl.textContent = r.reason === 'revoked' ? 'הקוד הזה כבר לא בתוקף. קחו קוד חדש מפיננסי PRO.'
          : r.reason === 'storage' ? 'לא הצלחנו לשמור את החיבור במכשיר. ייתכן שהמקום אזל.' : 'הקוד לא תקין. העתיקו אותו שוב, במלואו.';
        return;
      }
      if (fromSheet) { pairCode = ''; closeSheet(); }
      askPersistent();
      toast(r.later ? 'הקוד נשמר. נתחבר לבד כשיהיה קשר.' : 'מחובר');
      if (view !== 'add') { lastCard = ''; render(); } else syncChanged();
    });
  }

  function copyPair() {
    function manual() {
      document.getElementById('pair-manual').innerHTML = '<label class="f">סמנו והעתיקו<input id="pair-out" type="text" dir="ltr" readonly value="' + esc(pairCode) + '"></label>';
      var el = document.getElementById('pair-out'); el.focus(); el.select();
    }
    try { navigator.clipboard.writeText(pairCode).then(function () { toast('הקוד הועתק'); }, manual); } catch (e) { manual(); }
  }

  /* A pairing link: take the code out of the address (and the history) at once, then ask. */
  function takePairLink() {
    var m = /^#pair=(.*)$/.exec(location.hash);
    if (!m) return;
    try { history.replaceState(null, '', location.pathname); } catch (e) { location.hash = ''; }
    if (window.top !== window.self) return;          // never ask from inside someone else's page
    if (!sync) { toast('החיבור עוד לא זמין. נסו שוב בעוד רגע.', true); return; }
    pairSheet(m[1]);
  }

  function bannersHtml() {
    var h = '';
    notices.forEach(function (n, i) {
      h += '<div class="banner bad" role="alert"><span class="msg">' + esc(n.text) + '</span>' +
        '<button type="button" data-act="dismiss-notice" data-i="' + i + '">הבנתי</button></div>';
    });
    if (!syncStatus().connected && P.needsReminder(S, Date.now())) {
      h += '<div class="banner"><span class="msg">יש שינויים שעוד לא נשלחו למחשב. כדאי לשלוח אותם.</span>' +
        '<button type="button" class="primary" style="width:auto;min-height:44px;font-size:16px" data-act="send">שלח למחשב</button></div>';
    }
    return h;
  }

  function chipsHtml(selected, withAdd) {
    var h = '<div class="chips" role="radiogroup" aria-label="קטגוריה">';
    P.allCats(S).forEach(function (c) {
      h += '<button type="button" class="chip" role="radio" aria-checked="' + (c.id === selected) + '" data-act="pick" data-cat="' + esc(c.id) + '">' +
        '<span aria-hidden="true">' + esc(c.icon) + '</span><span class="t">' + esc(c.name) + '</span></button>';
    });
    if (withAdd) h += '<button type="button" class="chip add" data-act="new-cat"><span aria-hidden="true">＋</span><span class="t">קטגוריה חדשה</span></button>';
    return h + '</div>';
  }

  /* ---------- screens ---------- */
  function renderAdd() {
    var hint = '';
    if (!isStandalone() && !hintDismissed() && (isIos() || installEvent)) {
      hint = '<div class="banner"><span class="msg">' + (isIos()
        ? 'כדי שתהיה אפליקציה במסך הבית: לחצו על שתף ואז על הוסף למסך הבית.'
        : 'אפשר להתקין את האפליקציה במסך הבית.') + '</span>' +
        (installEvent ? '<button type="button" data-act="install">התקנה</button>' : '') +
        '<button type="button" class="ghost" data-act="hint-off">לא עכשיו</button></div>';
    }
    appEl.innerHTML = bannersHtml() + hint +
      '<h1>הוצאה חדשה</h1>' +
      '<div class="card">' +
      '<label class="sr" for="amt">סכום בשקלים</label>' +
      '<div class="amount"><span class="cur" aria-hidden="true">₪</span>' +
      '<input id="amt" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="0" value="' + esc(draft.amount) + '"></div>' +
      '<div id="chipbox">' + chipsHtml(draft.cat, true) + '</div>' +
      '<div class="grid2">' +
      '<label class="f">תאריך<input id="date" type="date" value="' + esc(draft.date) + '"></label>' +
      '<label class="f">הערה (לא חובה)<input id="note" type="text" maxlength="200" autocomplete="off" value="' + esc(draft.note) + '"></label>' +
      '</div>' +
      '<p class="err" id="err" role="alert">' + esc(draft.err) + '</p>' +
      '<div style="margin-top:12px"><button type="button" class="primary" data-act="save">שמירה</button></div>' +
      '</div><div id="sync-ind">' + syncIndHtml() + '</div>';
  }

  function renderMonth() {
    var items = P.monthItems(S.expenses, month);
    var totals = P.monthTotals(S.expenses, month);
    var h = bannersHtml() +
      '<div class="mnav">' +
      '<button type="button" data-act="prev" aria-label="לחודש הקודם">›</button>' +
      '<div class="lbl">' + esc(P.monthLabel(month)) + '</div>' +
      '<button type="button" data-act="next" aria-label="לחודש הבא">‹</button></div>';
    if (!items.length) {
      h += '<div class="card empty"><div class="big" aria-hidden="true">🌱</div>' +
        '<p><b>עדיין אין הוצאות בחודש הזה</b></p>' +
        '<p class="muted">הוצאה שתוסיפו תופיע כאן, עם סיכום לפי קטגוריות.</p>' +
        '<button type="button" class="primary" style="max-width:260px" data-act="goto-add">הוספת הוצאה</button></div>';
      appEl.innerHTML = h;
      return;
    }
    h += '<div class="card"><div class="muted">סך הכול בחודש</div><p class="total">' + money(totals.total) + '</p>';
    totals.byCat.forEach(function (x) {
      var c = catOf(x.cat);
      var pct = totals.total ? Math.max(3, Math.round(x.total / totals.total * 100)) : 0;
      h += '<div class="catrow"><span class="nm"><span aria-hidden="true">' + esc(c.icon) + '</span> ' + esc(c.name) + '</span>' +
        '<span class="bar" aria-hidden="true"><i style="width:' + pct + '%;background:' + esc(c.color) + '"></i></span>' +
        '<span class="sum">' + money(x.total) + '</span></div>';
    });
    h += '</div>';
    P.groupByDay(items).forEach(function (d) {
      h += '<div class="day"><span>' + esc(P.dayLabel(d.date)) + '</span><span>' + money(d.total) + '</span></div>';
      d.items.forEach(function (e) {
        var c = catOf(e.cat);
        h += '<button type="button" class="item" data-act="edit" data-id="' + esc(e.id) + '">' +
          '<span class="ic" style="background:' + esc(c.color) + '33" aria-hidden="true">' + esc(c.icon) + '</span>' +
          '<span class="tx">' + esc(e.note || c.name) + (e.note ? '<small>' + esc(c.name) + '</small>' : '') + '</span>' +
          '<span class="am">' + money(e.amount) + '</span></button>';
      });
    });
    appEl.innerHTML = h;
  }

  function renderMore() {
    var n = unsentCount();
    var last = S.lastSentAt ? new Date(S.lastSentAt) : null;
    var sentTxt = last ? 'נשלח לאחרונה ב-' + last.getDate() + '.' + (last.getMonth() + 1) + '.' + last.getFullYear() : 'עוד לא נשלח למחשב';
    var on = syncStatus().connected;
    lastCard = syncCardHtml();
    var h = bannersHtml() + '<h1>עוד</h1>' +
      '<div class="card" id="sync-card">' + lastCard + '</div>' +
      (on ? '<div class="card"><b>קובץ גיבוי</b>' +
      '<p class="muted">קובץ עם כל ההוצאות, לשמירה בצד או להעברה ידנית לפיננסי PRO.</p>' +
      '<button type="button" class="ghost wide" data-act="send">יצירת קובץ</button></div>'
      : '<div class="card"><b>שליחה למחשב</b>' +
      '<p class="muted">יוצר קובץ עם כל ההוצאות ושולח אותו. אחר כך מייבאים אותו בפיננסי PRO במחשב.</p>' +
      '<p class="muted">' + esc(sentTxt) + (n ? ' · ' + n + ' שינויים שעוד לא נשלחו' : ' · הכול נשלח') + '</p>' +
      '<button type="button" class="primary" data-act="send">שלח למחשב</button></div>') +
      '<div class="card"><b>שחזור מקובץ</b>' +
      '<p class="muted">לטלפון חדש, או אם משהו אבד: בחרו קובץ הוצאות ששלחתם בעבר. ההוצאות הקיימות בטלפון לא נמחקות.</p>' +
      '<button type="button" class="ghost" style="width:100%" data-act="restore">בחירת קובץ</button>' +
      '<input id="file" type="file" accept=".txt,.json,text/plain,application/json" hidden></div>' +
      '<div class="card"><b>קטגוריות</b><p class="muted">אפשר להוסיף קטגוריה משלכם.</p>' +
      '<button type="button" class="ghost" style="width:100%" data-act="new-cat">הוספת קטגוריה</button></div>';
    if (!isStandalone()) {
      h += '<div class="card"><b>במסך הבית</b><p class="muted">' + (isIos()
        ? 'לחצו על שתף ואז על הוסף למסך הבית, ותקבלו אפליקציה שנפתחת ישר על הוספת הוצאה.'
        : 'התקנה במסך הבית נותנת אפליקציה שנפתחת ישר על הוספת הוצאה.') + '</p>' +
        (installEvent ? '<button type="button" class="ghost" style="width:100%" data-act="install">התקנה</button>' : '') + '</div>';
    }
    appEl.innerHTML = h;
  }

  function renderTabs() {
    var t = [['add', '➕', 'הוספה'], ['month', '📅', 'החודש'], ['more', '⚙️', 'עוד']];
    tabsEl.innerHTML = t.map(function (x) {
      return '<button type="button" data-act="tab" data-v="' + x[0] + '"' + (view === x[0] ? ' aria-current="page"' : '') + '>' +
        '<span class="e" aria-hidden="true">' + x[1] + '</span><span>' + x[2] + '</span></button>';
    }).join('');
  }

  function render() {
    renderTabs();
    if (view === 'add') renderAdd(); else if (view === 'month') renderMonth(); else renderMore();
  }

  /* ---------- actions ---------- */
  function readDraft() {
    var a = document.getElementById('amt'), d = document.getElementById('date'), n = document.getElementById('note');
    if (a) draft.amount = a.value;
    if (d) { if (d.value !== draft.date) draft.dateAuto = false; draft.date = d.value; }
    if (n) draft.note = n.value;
  }

  function save() {
    readDraft();
    var amt = P.parseAmount(draft.amount);
    var err = '';
    if (amt == null) err = 'הזינו סכום תקין, למשל 42.5 (עד שתי ספרות אחרי הנקודה).';
    else if (!P.isRealDate(draft.date)) err = 'בחרו תאריך.';
    var errEl = document.getElementById('err');
    if (err) {
      draft.err = err; errEl.textContent = err;
      var f = document.getElementById(amt == null ? 'amt' : 'date'); if (f) f.focus();
      return;
    }
    draft.err = ''; errEl.textContent = '';
    refresh();
    var next = P.addExpense(S, { date: draft.date, cat: draft.cat, amount: amt, note: draft.note }, Date.now());
    if (!persist(next)) return;       // failure is shown by persist(); the draft stays
    askPersistent();
    draft.amount = ''; draft.note = '';
    toast('נשמר: ' + P.formatMoney(amt) + ' · ' + catOf(draft.cat).name);
    render();
    var a = document.getElementById('amt'); if (a) a.focus();
  }

  function openEdit(id) {
    refresh();
    var e = null;
    S.expenses.forEach(function (x) { if (x.id === id) e = x; });
    if (!e) return;
    sheetEl.innerHTML = '<div class="overlay" data-act="close-sheet"><div class="sheet" role="dialog" aria-modal="true" aria-label="עריכת הוצאה" data-id="' + esc(e.id) + '">' +
      '<h1>עריכת הוצאה</h1>' +
      '<label class="f">סכום בשקלים<input id="e-amt" type="text" inputmode="decimal" autocomplete="off" value="' + esc(String(e.amount)) + '"></label>' +
      '<label class="f">קטגוריה<select id="e-cat">' + P.allCats(S).map(function (c) {
        return '<option value="' + esc(c.id) + '"' + (c.id === e.cat ? ' selected' : '') + '>' + esc(c.icon + ' ' + c.name) + '</option>';
      }).concat(catIsKnown(e.cat) ? [] : ['<option value="' + esc(e.cat) + '" selected>📦 אחר</option>']).join('') + '</select></label>' +
      '<label class="f">תאריך<input id="e-date" type="date" value="' + esc(e.date) + '"></label>' +
      '<label class="f">הערה<input id="e-note" type="text" maxlength="200" autocomplete="off" value="' + esc(e.note) + '"></label>' +
      '<p class="err" id="e-err" role="alert"></p>' +
      '<div class="row"><button type="button" class="primary" data-act="edit-save" style="min-height:48px">שמירה</button>' +
      '<button type="button" class="ghost" data-act="close-sheet-btn">ביטול</button></div>' +
      '<div class="row"><button type="button" class="danger" data-act="del-ask">מחיקה</button></div>' +
      '</div></div>';
    var el = document.getElementById('e-amt'); if (el) el.focus();
  }
  function catIsKnown(id) { return P.allCats(S).some(function (c) { return c.id === id; }); }
  function closeSheet() { if (pairCode) cancelPair(); sheetEl.innerHTML = ''; }

  function editSave(id) {
    var amt = P.parseAmount(document.getElementById('e-amt').value);
    var date = document.getElementById('e-date').value;
    var errEl = document.getElementById('e-err');
    if (amt == null) { errEl.textContent = 'הזינו סכום תקין, למשל 42.5.'; return; }
    if (!P.isRealDate(date)) { errEl.textContent = 'בחרו תאריך.'; return; }
    refresh();
    var next = P.updateExpense(S, id, {
      amount: amt, date: date, cat: document.getElementById('e-cat').value, note: document.getElementById('e-note').value
    }, Date.now());
    if (!persist(next)) return;
    closeSheet(); toast('השינוי נשמר'); month = date.slice(0, 7); render();
  }

  function delAsk(btn) {
    btn.textContent = 'בטוחים? לחצו שוב למחיקה';
    btn.setAttribute('data-act', 'del-do');
  }
  function delDo(id) {
    refresh();
    if (!persist(P.deleteExpense(S, id, Date.now()))) return;
    closeSheet(); toast('ההוצאה נמחקה'); render();
  }

  function newCatSheet() {
    sheetEl.innerHTML = '<div class="overlay" data-act="close-sheet"><div class="sheet" role="dialog" aria-modal="true" aria-label="קטגוריה חדשה">' +
      '<h1>קטגוריה חדשה</h1>' +
      '<label class="f">שם<input id="c-name" type="text" maxlength="30" autocomplete="off"></label>' +
      '<label class="f">סמל (אימוג׳י, לא חובה)<input id="c-icon" type="text" maxlength="4" autocomplete="off"></label>' +
      '<p class="err" id="c-err" role="alert"></p>' +
      '<div class="row"><button type="button" class="primary" data-act="cat-save" style="min-height:48px">הוספה</button>' +
      '<button type="button" class="ghost" data-act="close-sheet-btn">ביטול</button></div></div></div>';
    document.getElementById('c-name').focus();
  }
  function catSave() {
    var name = document.getElementById('c-name').value, icon = document.getElementById('c-icon').value;
    refresh();
    var next = P.addCategory(S, { name: name, icon: icon });
    if (next === S) { document.getElementById('c-err').textContent = name.trim() ? 'כבר יש קטגוריה בשם הזה.' : 'כתבו שם לקטגוריה.'; return; }
    if (!persist(next)) return;
    var added = next.customCats[next.customCats.length - 1];
    draft.cat = added.id;
    closeSheet(); toast('הקטגוריה נוספה'); render();
  }

  function markSent(now) {
    refresh();
    var next = {}; for (var k in S) next[k] = S[k];
    next.lastSentAt = now.getTime();
    if (!persist(next)) toast('הקובץ נשלח, אבל לא הצלחנו לסמן זאת. התזכורת עלולה להופיע שוב.', true);
  }

  function download(file) {
    var url = URL.createObjectURL(file);
    var a = document.createElement('a');
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function send() {
    refresh();
    var now = new Date();
    var text = JSON.stringify(P.exportPayload(S, now));
    var name = P.exportFileName(now);
    var file = null;
    try { file = new File([text], name, { type: 'text/plain' }); } catch (e) { file = null; }
    function fallback() {
      try {
        download(file || new Blob([text], { type: 'text/plain' }));
        markSent(now);
        toast('הקובץ ירד לטלפון (' + name + '). העבירו אותו למחשב.');
      } catch (e) { toast('לא הצלחנו ליצור את הקובץ.', true); }
      render();
    }
    if (file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: 'הוצאות' }).then(function () {
        markSent(now); toast('נשלח'); render();
      }, function (e) {
        if (e && e.name === 'AbortError') { toast('השליחה בוטלה. הפעם לא סימנו שנשלח.'); }
        else fallback();
      });
    } else {
      if (!file) { try { download(new Blob([text], { type: 'text/plain' })); markSent(now); toast('הקובץ ירד לטלפון.'); render(); } catch (e) { toast('לא הצלחנו ליצור את הקובץ.', true); } return; }
      fallback();
    }
  }

  function restoreFile(f) {
    if (!f) return;
    var rd = new FileReader();
    rd.onerror = function () { toast('לא הצלחנו לקרוא את הקובץ.', true); };
    rd.onload = function () {
      var obj;
      try { obj = JSON.parse(String(rd.result)); } catch (e) { toast('זה לא קובץ הוצאות תקין.', true); return; }
      refresh();
      var r = P.mergeImport(S, obj);
      if (!r.ok) {
        toast(r.reason === 'version' ? 'הקובץ מגרסה חדשה יותר של האפליקציה, ולכן לא נטען.' : 'זה לא קובץ הוצאות שנשלח מהאפליקציה.', true);
        return;
      }
      if (!persist(r.state)) return;
      askPersistent();
      toast('נטען: ' + r.added + ' חדשות, ' + r.updated + ' עודכנו' + (r.skipped ? ', ' + r.skipped + ' שורות לא תקינות דולגו' : ''), !!r.skipped);
      render();
    };
    rd.readAsText(f);
  }

  /* ---------- events ---------- */
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-act]');
    if (!t) return;
    var act = t.getAttribute('data-act');
    if (act === 'close-sheet') { if (ev.target === t) closeSheet(); return; }
    ev.stopPropagation();
    if (act === 'tab') { if (view === 'add') readDraft(); view = t.getAttribute('data-v'); render(); window.scrollTo(0, 0); }
    else if (act === 'pick') {
      draft.cat = t.getAttribute('data-cat');
      var chips = appEl.querySelectorAll('.chip[role="radio"]');
      for (var i = 0; i < chips.length; i++) chips[i].setAttribute('aria-checked', String(chips[i] === t));
    }
    else if (act === 'save') save();
    else if (act === 'prev') { month = P.shiftMonth(month, -1); render(); }
    else if (act === 'next') { month = P.shiftMonth(month, 1); render(); }
    else if (act === 'goto-add') { view = 'add'; render(); }
    else if (act === 'goto-more') { readDraft(); view = 'more'; render(); window.scrollTo(0, 0); }
    else if (act === 'pair-paste') pairWith(document.getElementById('pair').value, t, false);
    else if (act === 'pair-go') pairWith(pairCode, t, true);
    else if (act === 'pair-copy') copyPair();
    else if (act === 'pair-cancel') closeSheet();
    else if (act === 'unpair-ask') { t.textContent = 'בטוחים? לחצו שוב'; t.setAttribute('data-act', 'unpair-do'); }
    else if (act === 'unpair-do') { cancelPair(); if (sync.disconnect()) { toast('נותק. ההוצאות נשארו בטלפון.'); render(); } else toast('הניתוק לא נשמר. נסו שוב.', true); }
    else if (act === 'resend') {
      toast('שולחים שוב את כל ההוצאות');
      sync.resendAll().then(function (ok) { if (!ok) toast('לא הצלחנו להתחיל שליחה מחדש. ייתכן שהמקום במכשיר אזל.', true); });
    }
    else if (act === 'edit') openEdit(t.getAttribute('data-id'));
    else if (act === 'close-sheet-btn') closeSheet();
    else if (act === 'edit-save') editSave(t.closest('.sheet').getAttribute('data-id'));
    else if (act === 'del-ask') delAsk(t);
    else if (act === 'del-do') delDo(t.closest('.sheet').getAttribute('data-id'));
    else if (act === 'new-cat') { if (view === 'add') readDraft(); newCatSheet(); }
    else if (act === 'cat-save') catSave();
    else if (act === 'send') send();
    else if (act === 'restore') { var fi = document.getElementById('file'); if (fi) fi.click(); }
    else if (act === 'dismiss-notice') { notices.splice(+t.getAttribute('data-i'), 1); render(); }
    else if (act === 'hint-off') { try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* ignore */ } render(); }
    else if (act === 'install') {
      if (installEvent) { installEvent.prompt(); installEvent = null; setTimeout(render, 500); }
    }
  });

  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.id === 'file') { restoreFile(ev.target.files && ev.target.files[0]); ev.target.value = ''; }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && sheetEl.firstChild) closeSheet();
    else if (ev.key === 'Enter' && ev.target && (ev.target.id === 'amt' || ev.target.id === 'note')) { ev.preventDefault(); save(); }
  });

  window.addEventListener('online', function () { if (sync) sync.kick(true); });
  window.addEventListener('hashchange', takePairLink);
  window.addEventListener('storage', function (ev) {
    if (ev.key === KEY) { if (refresh() && view !== 'add' && !sheetEl.firstChild) render(); }
    else if (sync && (ev.key === window.PExpSync.KEY || ev.key === null)) sync.reload();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (refresh() && view !== 'add' && !sheetEl.firstChild) render();
    if (sync) { sync.reload(); sync.kick(true); }
    var today = P.localDateStr(new Date());
    if (draft.dateAuto && draft.date !== today) { draft.date = today; if (view === 'add' && !sheetEl.firstChild) { readDraftNoDate(); render(); } }
  });
  function readDraftNoDate() {
    var a = document.getElementById('amt'), n = document.getElementById('note');
    if (a) draft.amount = a.value;
    if (n) draft.note = n.value;
  }

  window.addEventListener('beforeinstallprompt', function (ev) { ev.preventDefault(); installEvent = ev; render(); });
  window.addEventListener('appinstalled', function () { installEvent = null; render(); });

  /* ---------- start ---------- */
  load();
  if (Core && window.PExpSync && window.crypto && window.crypto.subtle) {
    try {
      sync = window.PExpSync.createSync({
        core: Core, storage: window.localStorage, fetch: function (u, o) { return window.fetch(u, o); },
        getPayload: function () { refresh(); return P.exportPayload(S, new Date()); },
        now: function () { return Date.now(); },
        setTimer: function (f, ms) { return setTimeout(f, ms); }, clearTimer: function (t) { clearTimeout(t); },
        onChange: syncChanged
      });
    } catch (e) { sync = null; }     // the file way still works
  }
  render();
  takePairLink();
  if (sync) sync.kick(true);
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        reg.update().catch(function () { /* offline: checked again next time */ });
      }, function () { /* offline use unavailable; the app still works online */ });
    });
  }
})();
