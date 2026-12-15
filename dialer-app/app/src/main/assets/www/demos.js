/* Site demos, call times and reminders.
   - After a call: set when the site demo is due, who it's for, and the best time to call them.
   - Home: "Coming up" lists demos and call-backs for the next 14 days.
   - Reminders: a phone notification 1 hour before each demo and call-back (needs the app
     version with Android.setReminders; older apps just show the list).
   Saved on the lead: demo_at, demo_for, best_call_time, follow_up_date (same as the CRM). */
'use strict';

const REM_BEFORE = 60 * 60000;   // 1 hour
const remOn = () => LS.get('dl_rem', true);
const remNative = () => NATIVE && typeof Android.setReminders === 'function';
let UPCOMING = LS.get('dl_upcoming', []);          // leads with a demo or call-back soon (kept for offline)
let cbIds = LS.get('dl_cb_ids', []);               // call-backs set on this phone always remind
const toInput = d => { if (!d) return ''; const t = new Date(d); if (isNaN(t)) return ''; return new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const fromInput = v => { if (!v) return null; const t = new Date(v); return isNaN(t) ? null : t.toISOString(); };
const whenTxt = d => new Date(d).toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const timeTxt = d => new Date(d).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });

/* A follow-up counts as a call-back (worth a reminder) unless it's the automatic "try again
   tomorrow 10:00" after no answer. */
function isCallback(l) {
  if (!l.follow_up_date) return false;
  return cbIds.includes(l.id) || !!l.best_call_time || !!l.demo_at || ['Interested', 'Replied', 'Proposal Sent'].includes(l.status);
}

/* ---------- outcome screen: demo & call time ---------- */
/* ---------- follow-up quick picks ("call me next month") ---------- */
function fuQuickDate(q) {
  const d = new Date();
  if (q === 'today') { d.setHours(16, 0, 0, 0); return d; }
  const days = { '1d': 1, '3d': 3, '1w': 7, '2w': 14 }[q];
  if (days) d.setDate(d.getDate() + days); else d.setMonth(d.getMonth() + (q === '1m' ? 1 : 3));
  d.setHours(10, 0, 0, 0);
  if (q !== '1d') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}
(function fuQuickRow() {
  const inp = $('#o-cb');
  if (!inp) return;
  inp.insertAdjacentHTML('afterend', '<div class="fu-quick" id="o-cb-quick">' +
    [['today', 'Today 16:00'], ['1d', 'Tomorrow'], ['3d', 'In 3 days'], ['1w', 'Next week'], ['2w', 'In 2 weeks'], ['1m', 'Next month'], ['3m', 'In 3 months']]
      .map(([q, t]) => '<button type="button" data-q="' + q + '">' + t + '</button>').join('') + '</div>');
  $$('#o-cb-quick [data-q]').forEach(b => b.onclick = e => { e.preventDefault(); if (typeof cancelAuto === 'function') cancelAuto(); inp.value = toInput(fuQuickDate(b.dataset.q)); inp.dispatchEvent(new Event("input", { bubbles: true })); inp.dispatchEvent(new Event("change", { bubbles: true })); });
})();
function cbLabel(text) {
  const w = $('#o-cb-wrap');
  if (!w) return;
  const t = [...w.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
  if (t) t.textContent = text;
}

(function demoPanel() {
  const anchor = $('#o-cb-wrap');
  if (!anchor) return;
  anchor.insertAdjacentHTML('afterend',
    '<details id="o-demo-wrap" class="demo-box"><summary>🖥 Site demo &amp; best time to call</summary>' +
    '<label>Site demo due<input id="o-demo" type="datetime-local"></label>' +
    '<label>Demoing for (who)<input id="o-demofor" placeholder="e.g. Thabo, the owner"></label>' +
    '<label>Best time to call them<input id="o-calltime" placeholder="e.g. Weekdays after 14:00"></label>' +
    '<button id="o-demo-clear" class="link" type="button">Clear demo</button></details>');
  $('#o-demo-clear').onclick = () => { $('#o-demo').value = ''; $('#o-demofor').value = ''; };
  ['#o-demo', '#o-demofor', '#o-calltime'].forEach(s => $(s).addEventListener('focus', () => typeof cancelAuto === 'function' && cancelAuto()));
})();

const _demoShowOutcome = showOutcome;
showOutcome = function () {
  const l = call && call.lead;
  if ($('#o-cb')) $('#o-cb').value = '';
  if (l && $('#o-demo')) {
    $('#o-demo').value = toInput(l.demo_at);
    $('#o-demofor').value = l.demo_for || '';
    $('#o-calltime').value = l.best_call_time || '';
    $('#o-demo-wrap').open = !!(l.demo_at || l.best_call_time);
  }
  return _demoShowOutcome.apply(this, arguments);
};

const _demoPick = pickOutcome;
pickOutcome = function (o) {
  const before = $('#o-cb').value;
  _demoPick.apply(this, arguments);
  if (o === 'Interested' && $('#o-demo-wrap')) $('#o-demo-wrap').open = true;
  // Interested: an optional follow-up date too (left empty unless you pick one)
  if (o === 'Interested') {
    $('#o-cb-wrap').classList.remove('hidden');
    cbLabel('Follow up on (optional)');
    const l = call && call.lead;
    $('#o-cb').value = before || (l && l.follow_up_date && new Date(l.follow_up_date) > Date.now() ? toInput(l.follow_up_date) : '');
  } else cbLabel('Call back on');
};

const _demoSave = saveOutcome;
saveOutcome = function () {
  const l = call && call.lead, o = outcome;
  let patch = null;
  if (l && o && $('#o-demo')) {
    const v = { demo_at: fromInput($('#o-demo').value), demo_for: $('#o-demofor').value.trim() || null, best_call_time: $('#o-calltime').value.trim() || null };
    const same = (a, b) => (a || null) === (b || null) || (a && b && new Date(a).getTime() === new Date(b).getTime());
    if (!same(v.demo_at, l.demo_at) || !same(v.demo_for, l.demo_for) || !same(v.best_call_time, l.best_call_time)) patch = v;
  }
  const fuAt = o === 'Interested' ? fromInput($('#o-cb').value) : null;
  const r = _demoSave.apply(this, arguments);
  if (!l || !o) return r;
  if (fuAt) {
    queueOp({ table: 'leads', method: 'PATCH', id: l.id, row: { follow_up_date: fuAt } });
    l.follow_up_date = fuAt;
    if (!cbIds.includes(l.id)) { cbIds = cbIds.concat(l.id).slice(-300); LS.set('dl_cb_ids', cbIds); }
  }
  if (o === 'Call back' && !cbIds.includes(l.id)) { cbIds = cbIds.concat(l.id).slice(-300); LS.set('dl_cb_ids', cbIds); }
  if (o === 'Not interested' || o === 'Wrong number' || o === 'Do not call') patch = Object.assign(patch || {}, { demo_at: null });
  if (patch) {
    queueOp({ table: 'leads', method: 'PATCH', id: l.id, row: patch });
    Object.assign(l, patch);
    if (patch.demo_at) queueOp({ table: 'activities', method: 'POST', row: { lead_id: l.id, type: 'action', detail: me() + ': 🖥 Site demo set for ' + whenTxt(patch.demo_at) + (l.demo_for ? ' (for ' + l.demo_for + ')' : '') } });
  }
  upcomingMerge(l);
  return r;
};

/* ---------- lead profile: show demo and call time ---------- */
const _demoProfile = renderProfile;
renderProfile = function (l) {
  _demoProfile.apply(this, arguments);
  const f = $('#p-facts');
  if (!f) return;
  const add = (txt, cls) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = txt; f.appendChild(d); };
  if (l.demo_at) add('🖥 Site demo ' + (new Date(l.demo_at) < Date.now() ? 'was due ' : 'due ') + whenTxt(l.demo_at) + (l.demo_for ? ' · for ' + l.demo_for : ''), 'fact-demo');
  else if (l.demo_for) add('🖥 Demo for ' + l.demo_for, 'fact-demo');
  if (l.best_call_time) add('🕑 Best time to call: ' + l.best_call_time, 'fact-demo');
};

/* ---------- home: coming up ---------- */
function upcomingEl() {
  let el = $('#h-upcoming');
  if (!el) {
    const goal = $('#v-home .card.goal');
    if (!goal) return null;
    goal.insertAdjacentHTML('afterend', '<div class="card" id="h-upcoming"><h2>📅 Coming up</h2><div id="h-up-list"></div><div class="muted small" id="h-up-note"></div></div>');
    el = $('#h-upcoming');
  }
  return el;
}

function upcomingEvents() {
  const now = Date.now(), until = now + 14 * 86400000, from = now - 12 * 3600000, ev = [];
  UPCOMING.forEach(l => {
    if (['Won', 'Lost'].includes(l.status)) return;
    if (l.demo_at) { const t = new Date(l.demo_at).getTime(); if (t >= from && t <= until) ev.push({ kind: 'demo', t, l }); }
    if (isCallback(l)) { const t = new Date(l.follow_up_date).getTime(); if (t >= from && t <= until) ev.push({ kind: 'cb', t, l }); }
  });
  return ev.sort((a, b) => a.t - b.t);
}

function renderUpcoming() {
  const el = upcomingEl();
  if (!el) return;
  const ev = upcomingEvents();
  const today = new Date().toDateString(), tmw = new Date(Date.now() + 86400000).toDateString();
  const day = t => { const d = new Date(t).toDateString(); return d === today ? 'Today' : d === tmw ? 'Tomorrow' : new Date(t).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' }); };
  $('#h-up-list').innerHTML = ev.length ? ev.slice(0, 12).map((e, i) =>
    '<button class="up-row ' + e.kind + (e.t < Date.now() ? ' late' : '') + '" data-i="' + i + '">' +
    '<span class="up-when"><b>' + esc(day(e.t)) + '</b> ' + esc(timeTxt(e.t)) + '</span>' +
    '<span class="up-what">' + (e.kind === 'demo' ? '🖥 Demo' : '📞 Call back') + ' · <b>' + esc(e.l.business_name) + '</b>' +
    (e.kind === 'demo' && e.l.demo_for ? '<br><span class="muted small">for ' + esc(e.l.demo_for) + '</span>' : '') +
    (e.l.best_call_time ? '<br><span class="muted small">best time: ' + esc(e.l.best_call_time) + '</span>' : '') + '</span></button>').join('')
    : '<div class="muted small">No demos or call-backs in the next 14 days.</div>';
  $$('#h-up-list .up-row').forEach(b => b.onclick = () => upcomingOpen(ev[+b.dataset.i]));
  const n = $('#h-up-note');
  if (n) {
    let note = '';
    if (remOn() && remNative()) {
      if (typeof Android.notifPermission === 'function' && !Android.notifPermission()) note = '🔕 Notifications are off: menu → 🔔 Reminders to allow them.';
      else note = '🔔 You get a reminder 1 hour before each one.';
    } else if (remOn() && NATIVE) note = 'Update the app (menu → Check for updates) to get reminders 1 hour before.';
    n.textContent = note;
  }
}

async function upcomingOpen(e) {
  if (!e) return;
  const l = e.l, phone = l.phone || l.whatsapp || '';
  const lines = [l.business_name + (l.location ? ' · ' + l.location : ''),
    e.kind === 'demo' ? '🖥 Site demo: ' + whenTxt(l.demo_at) : '📞 Call back: ' + whenTxt(l.follow_up_date),
    l.demo_for ? '👤 Demoing for: ' + l.demo_for : '', l.best_call_time ? '🕑 Best time to call: ' + l.best_call_time : '',
    l.sample_url ? '🔗 Demo site: ' + l.sample_url : '', phone ? '☎️ ' + phone : ''].filter(Boolean);
  const go = await uiConfirm(lines.join('\n'), { ok: phone ? '📞 Call now' : 'OK', cancel: 'Close' });
  if (go && phone) {
    if (NATIVE && typeof Android.call === 'function') { try { Android.call(phone); return; } catch (err) {} }
    location.href = 'tel:' + phone;
  }
}

/* Keep a lead's new times in the list straight away (the save may still be waiting for signal). */
function upcomingMerge(l) {
  const i = UPCOMING.findIndex(x => x.id === l.id);
  const keep = l.demo_at || l.follow_up_date;
  const slim = { id: l.id, business_name: l.business_name, location: l.location, status: l.status, phone: l.phone, whatsapp: l.whatsapp, sample_url: l.sample_url, follow_up_date: l.follow_up_date, demo_at: l.demo_at, demo_for: l.demo_for, best_call_time: l.best_call_time };
  if (i >= 0) { if (keep) UPCOMING[i] = slim; else UPCOMING.splice(i, 1); } else if (keep) UPCOMING.push(slim);
  LS.set('dl_upcoming', UPCOMING);
  setReminders();
  if (typeof current !== 'undefined' && current === 'home') renderUpcoming();
}

let upBusy = false;
async function loadUpcoming() {
  if (upBusy || !session) return;
  upBusy = true;
  try {
    const from = new Date(Date.now() - 12 * 3600000).toISOString(), to = new Date(Date.now() + 14 * 86400000).toISOString();
    const cols = 'id,business_name,location,status,phone,whatsapp,sample_url,follow_up_date,demo_at,demo_for,best_call_time';
    const q = 'leads?select=' + cols + '&status=not.in.(Won,Lost)&or=(and(demo_at.gte.' + from + ',demo_at.lte.' + to + '),and(follow_up_date.gte.' + from + ',follow_up_date.lte.' + to + '))&order=follow_up_date.asc&limit=1000';
    let r = await api('GET', q);
    // before the database has the demo fields: call-backs only
    if (r.error && columnError(r.error)) r = await api('GET', 'leads?select=id,business_name,location,status,phone,whatsapp,sample_url,follow_up_date&status=not.in.(Won,Lost)&follow_up_date=gte.' + from + '&follow_up_date=lte.' + to + '&order=follow_up_date.asc&limit=1000');
    if (!r.error && Array.isArray(r.data)) {
      // a save still waiting for signal wins over what the server has
      const waiting = {};
      outbox.filter(op => op.table === 'leads' && op.method === 'PATCH').forEach(op => { waiting[op.id] = Object.assign(waiting[op.id] || {}, op.row); });
      UPCOMING = r.data.map(l => Object.assign(l, waiting[l.id] || {}));
      LS.set('dl_upcoming', UPCOMING);
    }
  } catch (e) { /* offline: keep the saved list */ }
  finally { upBusy = false; }
  setReminders();
  if (current === 'home') renderUpcoming();
}

/* ---------- reminders ---------- */
function setReminders() {
  if (!remNative()) return;
  let list = [];
  if (remOn()) {
    const seen = new Set();
    upcomingEvents().forEach(e => {
      const at = e.t - REM_BEFORE, id = e.kind + ':' + e.l.id + ':' + e.t;
      if (at <= Date.now() || seen.has(id)) return;
      seen.add(id);
      const who = e.l.demo_for ? ' for ' + e.l.demo_for : '';
      list.push(e.kind === 'demo'
        ? { id, at, title: '🖥 Site demo at ' + timeTxt(e.t), text: e.l.business_name + who + (e.l.sample_url ? ' · ' + e.l.sample_url : '') + ' · in 1 hour' }
        : { id, at, title: '📞 Call back at ' + timeTxt(e.t), text: e.l.business_name + (e.l.phone ? ' · ' + e.l.phone : '') + (e.l.best_call_time ? ' · best time: ' + e.l.best_call_time : '') + ' · in 1 hour' });
    });
  }
  try { Android.setReminders(JSON.stringify(list)); } catch (e) {}
  // first time there is something to remind about: ask for notifications once
  if (list.length && typeof Android.notifPermission === "function" && !Android.notifPermission() && !LS.get("dl_rem_asked", false)) { LS.set("dl_rem_asked", true); Android.requestNotifPermission(); }
}

/* ---------- menu ---------- */
function remMenuLabel() {
  const b = $('#m-rem');
  if (b) b.textContent = '🔔 Reminders 1 hour before: ' + (remOn() ? 'ON' : 'OFF');
}
(function remMenu() {
  const before = $('#m-update');
  if (!before) return;
  before.insertAdjacentHTML('beforebegin', '<button id="m-rem"></button>');
  remMenuLabel();
  $('#m-rem').onclick = async () => {
    $('#menu').classList.add('hidden');
    if (!remNative()) { await uiConfirm('Reminders need the newest app.\nMenu → ⟳ Check for updates, then install it.', { ok: 'OK', cancel: 'Close' }); return; }
    if (remOn() && Android.notifPermission() && Android.exactAlarms()) {
      if (await uiConfirm('Turn off reminders?\nYou will still see demos and call-backs under "Coming up".', { ok: 'Turn off', cancel: 'Keep on' })) { LS.set('dl_rem', false); setReminders(); }
    } else {
      LS.set('dl_rem', true);
      if (!Android.notifPermission()) Android.requestNotifPermission();
      else if (!Android.exactAlarms() && await uiConfirm('So reminders ring on time, allow "Alarms & reminders" for Techmanic Dialer on the next screen.', { ok: 'Open settings', cancel: 'Later' })) Android.openAlarmSettings();
      setReminders();
      toast('🔔 Reminders on: 1 hour before each demo and call-back');
    }
    remMenuLabel();
    renderUpcoming();
  };
})();

/* ---------- when to refresh ---------- */
const _demoRenderHome = renderHome;
renderHome = function () { _demoRenderHome.apply(this, arguments); renderUpcoming(); remMenuLabel(); };
const _demoGoHome = goHome;
goHome = async function () { const r = await _demoGoHome.apply(this, arguments); loadUpcoming(); return r; };
const _demoResumed = window.onAppResumed;
window.onAppResumed = function () { if (_demoResumed) _demoResumed.apply(this, arguments); loadUpcoming(); };
const _demoPerms = window.onPermissionsChanged;
window.onPermissionsChanged = function () { if (_demoPerms) _demoPerms.apply(this, arguments); setReminders(); if (current === 'home') renderUpcoming(); };
setTimeout(loadUpcoming, 4000);
setInterval(loadUpcoming, 15 * 60000);
