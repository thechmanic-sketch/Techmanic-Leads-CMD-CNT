/* Techmanic Dialer — screens and logic. Talks to the same Supabase project as the CRM.
   window.Android is the native bridge (MainActivity.java); without it (in a desktop
   browser, for testing) calls fall back to tel: links and durations are unknown. */
'use strict';

const SB_URL = 'https://ppzwjisjjgjyltfbclee.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBwendqaXNqamdqeWx0ZmJjbGVlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3MjI3NjIsImV4cCI6MjA5NjI5ODc2Mn0.92Pp-i1-LksMKrE8U4LIONi6zcuTyAerprdTvP1q3j4';
const NATIVE = typeof window.Android !== 'undefined';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  del: k => localStorage.removeItem(k)
};

/* ================= Supabase (tiny client) ================= */
let session = LS.get('dl_session', null);

async function refreshToken() {
  if (!session || !session.refresh_token) return false;
  try {
    const r = await fetch(SB_URL + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SB_KEY },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    if (!r.ok) return false;
    session = await r.json();
    LS.set('dl_session', session);
    return true;
  } catch (e) { return false; }
}

/* REST call. Throws on network failure; returns {data, error} otherwise. */
async function api(method, path, body, prefer) {
  const go = () => fetch(SB_URL + '/rest/v1/' + path, {
    method,
    headers: Object.assign(
      { 'Content-Type': 'application/json', apikey: SB_KEY, Authorization: 'Bearer ' + (session ? session.access_token : SB_KEY) },
      prefer ? { Prefer: prefer } : {}
    ),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let r = await go();
  if (r.status === 401 && await refreshToken()) r = await go();
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return r.ok ? { data, error: null } : { data: null, error: data || { message: 'HTTP ' + r.status }, status: r.status };
}

async function signIn(email, password) {
  const r = await fetch(SB_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SB_KEY },
    body: JSON.stringify({ email, password })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = d.error_description || d.msg || d.message || 'Sign-in failed';
    if (/invalid login credentials/i.test(m)) throw new Error('Wrong email or password. Use the same login as the CRM website, e.g. admin1@techmaniccmdcnt.com (note the 1). Tap "Show password" to check what you typed.');
    throw new Error(m);
  }
  session = d;
  LS.set('dl_session', session);
}

/* ================= Outbox: saves survive bad signal ================= */
/* Each op: {table, method:'POST'|'PATCH', id?, row, alt?}. alt = fallback row if a column doesn't exist yet. */
let outbox = LS.get('dl_outbox', []);
let flushing = false;
const columnError = e => e && /column|schema cache/i.test(e.message || '');

function queueOp(op) { outbox.push(op); LS.set('dl_outbox', outbox); flush(); }

async function flush() {
  if (flushing || !outbox.length) { renderSync(); return; }
  flushing = true;
  try {
    while (outbox.length) {
      const op = outbox[0];
      const path = op.method === 'PATCH' ? op.table + '?id=eq.' + encodeURIComponent(op.id) : op.table;
      let res = await api(op.method, path, op.row, 'return=minimal');
      if (res.error && columnError(res.error) && op.alt) res = await api(op.method, path, op.alt, 'return=minimal');
      if (res.error) console.warn('dropped save', op, res.error);
      outbox.shift();
      LS.set('dl_outbox', outbox);
    }
  } catch (e) {
    // network down: keep the rest for later
  } finally {
    flushing = false;
    renderSync();
  }
}
setInterval(flush, 30000);
window.addEventListener('online', flush);

function renderSync() {
  const b = $('#sync-banner');
  if (!b) return;
  b.classList.toggle('hidden', !outbox.length);
  b.textContent = outbox.length ? '⏳ ' + outbox.length + ' result(s) waiting for signal — they will sync automatically.' : '';
}

/* ================= Helpers ================= */
function normPhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+27')) d = '0' + d.slice(3);
  else if (d.startsWith('0027')) d = '0' + d.slice(4);
  else if (d.startsWith('27') && d.length === 11) d = '0' + d.slice(2);
  return d.replace(/\D/g, '');
}
const intl = d => (d.startsWith('0') ? '27' + d.slice(1) : d);
const fmtDur = s => (s == null ? '—' : Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0'));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isDnc = l => l.do_not_call === true || /\[DO NOT CALL\]/i.test(l.notes || '');
const me = () => ((session && session.user && session.user.email) || 'agent').split('@')[0];
const todayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const daysAgo = d => d ? Math.floor((Date.now() - new Date(d)) / 86400000) : null;

function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2800);
}

function show(view) {
  $$('.view').forEach(v => v.classList.add('hidden'));
  $('#v-' + view).classList.remove('hidden');
  window.scrollTo(0, 0);
  current = view;
  maybeApplyWebUpdate();
}
let current = 'login';

/* South African direct-marketing calling hours: Mon–Fri 08–20, Sat 09–13, no Sundays. */
function callingHoursProblem() {
  const d = new Date(), day = d.getDay(), h = d.getHours() + d.getMinutes() / 60;
  if (day === 0) return 'It\'s Sunday — sales calls aren\'t allowed today.';
  if (day === 6 && (h < 9 || h >= 13)) return 'Saturday calling hours are 09:00–13:00.';
  if (day >= 1 && day <= 5 && (h < 8 || h >= 20)) return 'Weekday calling hours are 08:00–20:00.';
  return null;
}

/* ================= State ================= */
let LEADS = [];
let queue = [], qi = 0;
let qType = 'new';
let calledThisSession = new Set();
let call = null;          // {lead, number, start, duration}
let stats = { calls: 0, answered: 0, talk: 0, interested: 0 };
let target = LS.get('dl_target', 50);
/* A batch: the leads you started calling, kept on the phone with your place in it, so closing
   and reopening the app carries on where you were until the whole batch is done. */
let batchSize = LS.get('dl_batch_size', 60);
let batch = LS.get('dl_batch', null);   // {leads, pos, label, size, started}
function batchSave() {
  if (!batch) return;
  batch.leads = queue; batch.pos = qi;
  LS.set('dl_batch', batch);
}
function batchClear() { batch = null; LS.del('dl_batch'); }
const batchActive = () => !!(batch && batch.leads && batch.pos < batch.leads.length);
function listLabel() {
  const t = { new: 'New', due: 'Follow-ups due', noanswer: 'No answer before', interested: 'Interested', all: 'All open' }[qType] || qType;
  const p = { mobile: 'cell phones', landline: 'landlines' }[qPhone];
  const f = $('#q-filter').value.trim();
  return [t, p, f].filter(Boolean).join(' · ');
}
let outcome = null, autoTimer = null, cdTimer = null, waitTimer = null;

/* ================= Data =================
   Built for up to 1,000,000 leads: the phone never downloads them all. The database picks the
   leads for the list you chose (New, Due today, …), 300 at a time, and more are fetched as
   you call through them. */
const BATCH = 300;
let QUEUE_TOTAL = 0, QUEUE_OFFSET = 0, QUEUE_DONE = true, LEFT_SINCE = 0, LEADS_NEWEST = '', moreBusy = false;
const qv = v => '"' + String(v).replace(/"/g, '') + '"';
function queueQuery() {
  const c = ['status.not.in.(Won,Lost)', 'or(do_not_call.is.null,do_not_call.is.false)',
    'or(notes.is.null,notes.not.ilike."*[DO NOT CALL]*")', 'or(phone_key.not.is.null,wa_key.not.is.null)'];
  const endToday = new Date(); endToday.setHours(23, 59, 59, 999);
  if (qType === 'new') c.push('status.eq.New');
  if (qType === 'due') c.push('follow_up_date.lte.' + qv(endToday.toISOString()));
  if (qType === 'noanswer') c.push('status.eq.Contacted', 'last_reply.is.null', 'or(last_contacted.is.null,last_contacted.lt.' + qv(new Date(Date.now() - 4 * 3600000).toISOString()) + ')');
  if (qType === 'interested') c.push('status.in.(Interested,"Proposal Sent",Replied)');
  if (qPhone) { const re = qv(PT_RE[qPhone]); c.push('or(phone_key.match.' + re + ',and(phone_key.is.null,wa_key.match.' + re + '))'); }
  const terms = $('#q-filter').value.toLowerCase().split(',').map(s => s.trim().replace(/[*%_,()"\\]/g, ' ').trim()).filter(Boolean);
  if (terms.length) c.push('or(' + terms.map(t => 'search_text.ilike.' + qv('*' + t + '*')).join(',') + ')');
  const order = ($('#q-hot').checked ? 'score_rank.asc,' : '') + (qType === 'due' ? 'follow_up_date.asc' : 'last_contacted.asc.nullsfirst,created_at.asc') + ',id.asc';
  return 'and=(' + encodeURIComponent(c.join(',')) + ')&order=' + order;
}
async function fetchLeads(path, count) {
  const go = () => fetch(SB_URL + '/rest/v1/' + path, { headers: Object.assign({ apikey: SB_KEY, Authorization: 'Bearer ' + session.access_token }, count ? { Prefer: 'count=exact' } : {}) });
  let r = await go();
  if (r.status === 401 && await refreshToken()) r = await go();
  if (!r.ok) throw new Error('Could not load leads (' + r.status + ')');
  const cr = r.headers.get('content-range') || '';
  return { rows: await r.json(), total: +(cr.split('/')[1]) || 0 };
}
async function loadLeads() {
  const [list, newest] = await Promise.all([
    fetchLeads('leads?select=*&' + queueQuery() + '&limit=' + BATCH, true),
    fetchLeads('leads?select=updated_at&order=updated_at.desc&limit=1')
  ]);
  LEADS = list.rows;
  QUEUE_TOTAL = list.total || list.rows.length;
  QUEUE_OFFSET = list.rows.length;
  QUEUE_DONE = list.rows.length < BATCH;
  LEFT_SINCE = 0;
  LEADS_NEWEST = (newest.rows[0] && newest.rows[0].updated_at) || '';
}
/* The next leads of this list, while you call. Leads you saved a result for have left the front
   of the list on the server, so step back by that many: a lead may come twice (it is ignored),
   but none is missed. Skipped leads are still in the list, so they don't count. */
async function moreLeads() {
  if (moreBusy || QUEUE_DONE) return 0;
  moreBusy = true;
  let added = 0;
  try {
    for (let tries = 0; tries < 6 && !added && !QUEUE_DONE; tries++) {
      const offset = Math.max(0, QUEUE_OFFSET - LEFT_SINCE);
      LEFT_SINCE = 0;
      const { rows } = await fetchLeads('leads?select=*&' + queueQuery() + '&limit=' + BATCH + '&offset=' + offset);
      QUEUE_OFFSET = offset + rows.length;
      if (rows.length < BATCH) QUEUE_DONE = true;
      const have = new Set(LEADS.map(l => l.id));
      LEADS.push(...rows.filter(l => !have.has(l.id)));
      const inList = new Set(queue.map(l => l.id));
      const extra = buildQueue().filter(l => !inList.has(l.id));
      queue.push(...extra);
      added = extra.length;
    }
  } catch (e) { /* offline: try again at the next lead */ }
  finally { moreBusy = false; }
  return added;
}
let reloadT = null;
function reloadQueueSoon() {
  clearTimeout(reloadT);
  $('#q-count').textContent = 'Finding leads…';
  reloadT = setTimeout(async () => {
    try { await loadLeads(); } catch (e) { toast(e.message, 'err'); }
    if (current === 'home') renderHome();
  }, 400);
}

async function loadStats() {
  const since = todayStart().toISOString();
  let res = await api('GET', 'call_logs?select=duration_seconds,answered,outcome&logged_by=eq.' + encodeURIComponent(me()) + '&created_at=gte.' + encodeURIComponent(since));
  if (res.error && columnError(res.error)) res = await api('GET', 'call_logs?select=outcome&logged_by=eq.' + encodeURIComponent(me()) + '&created_at=gte.' + encodeURIComponent(since));
  if (res.error) return;
  const rows = res.data || [];
  stats = {
    calls: rows.length,
    answered: rows.filter(r => r.answered || (r.duration_seconds || 0) > 0).length,
    talk: rows.reduce((a, r) => a + (r.duration_seconds || 0), 0),
    interested: rows.filter(r => r.outcome === 'Interested').length
  };
  // include results still waiting in the outbox
  outbox.filter(o => o.table === 'call_logs').forEach(o => {
    stats.calls++; if ((o.row.duration_seconds || 0) > 0) stats.answered++;
    stats.talk += o.row.duration_seconds || 0; if (o.row.outcome === 'Interested') stats.interested++;
  });
}

/* cell phone (personal), landline (office) or other, from the number the app calls */
const PT_RE = { mobile: '^0(6[0-9]|7[1-9]|8[1-4])[0-9]{7}$', landline: '^0[1-5][0-9]{8}$' };
let qPhone = LS.get('dl_ptype', '');
if (!PT_RE[qPhone]) qPhone = '';
function phoneType(l) {
  const n = normPhone(l.phone || l.whatsapp);
  if (!n) return null;
  return new RegExp(PT_RE.mobile).test(n) ? 'mobile' : new RegExp(PT_RE.landline).test(n) ? 'landline' : 'other';
}
function buildQueue() {
  const terms = $('#q-filter').value.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const open = l => !['Won', 'Lost'].includes(l.status) && !isDnc(l) && normPhone(l.phone || l.whatsapp);
  const endToday = new Date(); endToday.setHours(23, 59, 59, 999);
  let list = LEADS.filter(open).filter(l => !calledThisSession.has(l.id));
  if (qType === 'new') list = list.filter(l => l.status === 'New');
  if (qType === 'due') list = list.filter(l => l.follow_up_date && new Date(l.follow_up_date) <= endToday);
  if (qType === 'noanswer') list = list.filter(l => l.status === 'Contacted' && (!l.last_reply) && (!l.last_contacted || Date.now() - new Date(l.last_contacted) > 4 * 3600000));
  if (qType === 'interested') list = list.filter(l => ['Interested', 'Proposal Sent', 'Replied'].includes(l.status));
  if (qPhone) list = list.filter(l => phoneType(l) === qPhone);
  if (terms.length) list = list.filter(l => {
    const hay = [l.business_name, l.industry, l.location, l.notes].join(' ').toLowerCase();
    return terms.some(t => hay.includes(t));
  });
  const rank = { Hot: 0, Warm: 1, Cold: 2 };
  list.sort((a, b) => {
    if ($('#q-hot').checked) { const d = (rank[a.lead_score] ?? 1) - (rank[b.lead_score] ?? 1); if (d) return d; }
    if (qType === 'due') return new Date(a.follow_up_date) - new Date(b.follow_up_date);
    return new Date(a.last_contacted || a.created_at || 0) - new Date(b.last_contacted || b.created_at || 0);
  });
  return list;
}

/* ================= Home ================= */
function renderHome() {
  const name = (LS.get('dl_name', '') || me());
  const h = new Date().getHours();
  $('#h-hello').textContent = (h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening') + ', ' + name.split(' ')[0];
  $('#h-date').textContent = new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#g-calls').textContent = stats.calls;
  $('#g-target').textContent = target;
  $('#d-target').textContent = target;
  $('#g-bar').style.width = Math.min(100, Math.round(100 * stats.calls / target)) + '%';
  $('#g-answered').textContent = stats.answered;
  $('#g-talk').textContent = fmtDur(stats.talk);
  $('#g-int').textContent = stats.interested;
  $('#g-left').textContent = Math.max(0, target - stats.calls);
  const prob = callingHoursProblem();
  $('#hours').classList.toggle('hidden', !prob);
  $('#hours').textContent = prob ? '⏰ ' + prob : '';
  renderPerms();
  renderSync();
  const local = buildQueue().length;
  const n = Math.max(local, QUEUE_TOTAL - calledThisSession.size);
  $('#q-count').textContent = n.toLocaleString('en-ZA') + ' lead' + (n === 1 ? '' : 's') + ' in this list';
  $('#q-start').disabled = !n;
  if (batchActive()) {
    $('#q-start').disabled = false;
    $('#q-start').textContent = '▶ Continue batch: lead ' + (batch.pos + 1) + ' of ' + batch.leads.length;
    $('#q-count').textContent = 'Batch: ' + (batch.label || 'leads') + ' · ' + (batch.leads.length - batch.pos) + ' left. The list above is for your next batch.';
    $('#q-newbatch').classList.remove('hidden');
  } else {
    $('#q-start').textContent = '📞 Start calling (' + Math.min(batchSize, n).toLocaleString('en-ZA') + ' leads)';
    $('#q-newbatch').classList.add('hidden');
  }
}

function renderPerms() {
  if (!NATIVE) return;
  let p = {};
  try { p = JSON.parse(Android.permissions()); } catch (e) {}
  $('#perm-banner').classList.toggle('hidden', !!(p.call && p.callLog && p.phoneState));
}

async function goHome(reload) {
  show('home');
  if (reload) {
    try { await Promise.all([loadLeads(), loadStats()]); }
    catch (e) { toast(e.message, 'err'); }
  }
  renderHome();
}

/* ================= Dialing ================= */
function renderLead() {
  const l = queue[qi];
  if (!l) return finishList();
  // fetch the next leads of this list before you get to the end
  batchSave();
  $('#d-pos').textContent = 'Lead ' + (qi + 1) + ' of ' + queue.length + ' in this batch';
  $('#d-prev').disabled = qi === 0;
  $('#d-today').textContent = stats.calls;
  const sc = l.lead_score || 'Warm';
  $('#d-score').textContent = sc; $('#d-score').className = 'pill ' + sc.toLowerCase();
  $('#d-ws').textContent = l.website_status || '';
  $('#d-name').textContent = l.business_name || '(no name)';
  $('#d-cat').textContent = l.industry ? '🏷 ' + l.industry : '🏷 No category';
  $('#d-cat').classList.toggle('none', !l.industry);
  $('#d-meta').textContent = [l.industry, l.location].filter(Boolean).join(' · ');
  $('#d-phone').textContent = normPhone(l.phone || l.whatsapp);
  const dc = daysAgo(l.last_contacted);
  $('#d-last').textContent = l.last_contacted ? 'Last contacted ' + (dc === 0 ? 'today' : dc + ' day' + (dc === 1 ? '' : 's') + ' ago') + ' · status: ' + l.status : 'Never contacted';
  $('#d-notes').textContent = l.notes || '';
  $('#d-notes-wrap').classList.toggle('hidden', !l.notes);
  $('#d-script').textContent = 'Hi, is this ' + (l.business_name || 'the owner') + '? This is ' + (LS.get('dl_name', '') || me()) +
    ' from Techmanic — quick one: when people find you on Google Maps, where do you send them? A website, or just the pin?';
  if (typeof renderProfile === 'function') renderProfile(l);
  stage('idle');
}

function stage(s) {
  $('#d-idle').classList.toggle('hidden', s !== 'idle');
  $('#d-calling').classList.toggle('hidden', s !== 'calling');
  $('#d-countdown').classList.toggle('hidden', s !== 'countdown');
}

/* get the latest of the batch's leads (someone may have changed one in the CRM) */
async function refreshBatchLeads() {
  try {
    const ids = queue.slice(qi).map(l => l.id);
    for (let i = 0; i < ids.length; i += 100) {
      const { rows } = await fetchLeads('leads?select=*&id=in.(' + ids.slice(i, i + 100).join(',') + ')');
      const byId = new Map(rows.map(r => [r.id, r]));
      queue.forEach(l => { const r = byId.get(l.id); if (r) Object.assign(l, r); });
    }
    batchSave();
  } catch (e) { /* offline: the copy on the phone is fine */ }
}
async function startSession() {
  const prob = callingHoursProblem();
  if (prob && !(await uiConfirm(prob + '\n\nCall anyway?', { ok: 'Call anyway' }))) return;
  if (batchActive()) {
    queue = batch.leads; qi = batch.pos;
    refreshBatchLeads();
  } else {
    // a new batch: the first leads of the list you chose (fetch more if the phone has fewer)
    $('#q-start').disabled = true;
    queue = [];
    let list = buildQueue();
    for (let t = 0; list.length < batchSize && !QUEUE_DONE && t < 10; t++) { if (!(await moreLeads())) break; list = buildQueue(); }
    $('#q-start').disabled = false;
    queue = list.slice(0, batchSize);
    qi = 0;
    if (!queue.length) { renderHome(); return toast('No leads in this list', 'err'); }
    batch = { leads: queue, pos: 0, label: listLabel(), size: queue.length, started: new Date().toISOString() };
    batchSave();
  }
  if (NATIVE) Android.keepAwake(true);
  show('dial');
  renderLead();
  if ($('#q-auto').checked) countdown();
}

function stopSession() {
  clearTimers();
  if (NATIVE) Android.keepAwake(false);
  call = null;
  goHome(true);
}

function clearTimers() { clearInterval(cdTimer); clearInterval(autoTimer); clearInterval(waitTimer); cdTimer = autoTimer = waitTimer = null; }

function dial() {
  clearTimers();
  const l = queue[qi];
  if (!l) return finishList();
  const number = normPhone(l.phone || l.whatsapp);
  call = { lead: l, number, start: Date.now(), duration: null };
  calledThisSession.add(l.id);
  stage('calling');
  $('#d-calling-text').textContent = 'Calling ' + number + '…';
  if (NATIVE) {
    const how = Android.call(number);
    if (how === 'dial') $('#d-calling-text').textContent = 'Press the green call button in the dialer…';
  } else {
    location.href = 'tel:' + number;
  }
}

/* Called by the native shell when the app comes back to the front. */
window.onAppResumed = () => { if (call && current === 'dial' && !$('#d-calling').classList.contains('hidden')) checkCallEnded(); };
window.onPermissionsChanged = () => renderPerms();

async function checkCallEnded(force) {
  if (!call) return;
  if (NATIVE) {
    const st = Android.callState();
    if ((st === 'offhook' || st === 'ringing') && !force) {
      // still on the call (they switched back to the app mid-call): keep watching
      $('#d-calling-text').textContent = 'On the call…';
      clearInterval(waitTimer);
      waitTimer = setInterval(() => { if (Android.callState() === 'idle') { clearInterval(waitTimer); checkCallEnded(); } }, 1500);
      return;
    }
    $('#d-calling-text').textContent = 'Getting call time…';
    // the call log can take a moment to be written
    for (let i = 0; i < 8; i++) {
      let r = {};
      try { r = JSON.parse(Android.lastCall(call.number, call.start)); } catch (e) {}
      if (r.found) { call.duration = r.duration; break; }
      await sleep(700);
    }
  }
  showOutcome();
}

/* ================= Outcome ================= */
function showOutcome() {
  clearTimers();
  outcome = null;
  $$('.o').forEach(b => b.classList.remove('sel'));
  $('#o-note').value = '';
  $('#o-cb-wrap').classList.add('hidden');
  $('#o-save').disabled = true;
  $('#o-auto').textContent = '';
  $('#o-name').textContent = call.lead.business_name;
  $('#o-redial').classList.toggle('hidden', !!call.noCall || !call.number);
  $('#o-redial-num').textContent = call.number || '';
  const d = call.duration;
  $('#o-dur').textContent = d == null ? 'Call time unknown' : d > 0 ? 'Answered · ' + fmtDur(d) : 'Not answered';
  show('outcome');
  if (d === 0) {
    pickOutcome('No answer');
    if ($('#q-auto').checked) {
      let n = 4;
      $('#o-auto').textContent = 'Saving as "No answer" in ' + n + 's — tap anything to change';
      autoTimer = setInterval(() => {
        n--;
        if (n <= 0) { clearInterval(autoTimer); saveOutcome(); }
        else $('#o-auto').textContent = 'Saving as "No answer" in ' + n + 's — tap anything to change';
      }, 1000);
    }
  }
}

function cancelAuto() { if (autoTimer) { clearInterval(autoTimer); autoTimer = null; $('#o-auto').textContent = ''; } }

function pickOutcome(o) {
  outcome = o;
  $$('.o').forEach(b => b.classList.toggle('sel', b.dataset.o === o));
  $('#o-cb-wrap').classList.toggle('hidden', o !== 'Call back');
  if (o === 'Call back' && !$('#o-cb').value) {
    const t = new Date(Date.now() + 86400000); t.setHours(10, 0, 0, 0);
    $('#o-cb').value = new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  $('#o-save').disabled = false;
}

/* Call the same lead again: nothing is saved for the attempt that just ended. */
function redial() {
  if (!call || call.noCall) return;
  cancelAuto();
  const i = queue.indexOf(call.lead);
  if (i >= 0) qi = i; else queue.splice(qi, 0, call.lead);
  outcome = null;
  show('dial');
  dial();
}

function nextWorkingDay10am() {
  const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

function saveOutcome() {
  cancelAuto();
  if (!call || !outcome) return;
  const l = call.lead, dur = call.duration, note = $('#o-note').value.trim();
  const now = new Date().toISOString();
  const stamp = new Date().toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const line = '[' + stamp + '] Call ' + (dur == null ? '' : fmtDur(dur) + ' ') + '— ' + outcome + (note ? ': ' + note : '');

  // 1. call log (not for "Do not call" marked without calling)
  const base = { lead_id: l.id, outcome, notes: note || null, logged_by: me() };
  if (!call.noCall) queueOp({
    table: 'call_logs', method: 'POST',
    row: Object.assign({}, base, { duration_seconds: dur, answered: dur == null ? null : dur > 0, phone: call.number, started_at: new Date(call.start).toISOString() }),
    alt: Object.assign({}, base, { notes: (note ? note + ' ' : '') + '[' + (dur == null ? '?' : dur) + 's]' })
  });

  // 2. lead
  const patch = { last_contacted: now, notes: ((l.notes || '') + '\n' + line).trim() };
  if (outcome === 'Interested') { patch.status = 'Interested'; patch.last_reply = now; }
  if (outcome === 'Call back') { patch.status = l.status === 'New' ? 'Contacted' : l.status; patch.follow_up_date = new Date($('#o-cb').value || nextWorkingDay10am()).toISOString(); patch.last_reply = now; }
  if (outcome === 'No answer' || outcome === 'Voicemail') { if (l.status === 'New') patch.status = 'Contacted'; patch.follow_up_date = nextWorkingDay10am().toISOString(); }
  if (outcome === 'Not interested' || outcome === 'Wrong number') { patch.status = 'Lost'; patch.follow_up_date = null; }
  let alt = null;
  if (outcome === 'Do not call') {
    patch.status = 'Lost'; patch.follow_up_date = null; patch.notes += ' [DO NOT CALL]';
    alt = Object.assign({}, patch);
    patch.do_not_call = true;
  }
  queueOp({ table: 'leads', method: 'PATCH', id: l.id, row: patch, alt });
  Object.assign(l, patch);

  // 3. activity (shows in the CRM timeline)
  queueOp({ table: 'activities', method: 'POST', row: { lead_id: l.id, type: 'action', detail: me() + ': ' + line } });
  if (typeof profileForget === 'function') profileForget(l.id);

  if (!call.noCall) { stats.calls++; if ((dur || 0) > 0) stats.answered++; } if (!call.noCall) { stats.talk += dur || 0; if (outcome === 'Interested') stats.interested++; }
  if (stats.calls === target && !call.noCall) toast('🎯 Target hit: ' + target + ' calls today!');
  else toast('Saved ✓');

  call = null;
  LEFT_SINCE++;   // this lead has now left the front of the list on the server
  qi++;
  show('dial');
  if (!queue[qi]) return finishList();
  renderLead();
  if ($('#q-auto').checked) countdown();
}

function countdown() {
  let n = LS.get('dl_gap', 10);
  stage('countdown');
  $('#d-cd').textContent = n;
  cdTimer = setInterval(() => {
    n--;
    if (n <= 0) { clearInterval(cdTimer); dial(); }
    else $('#d-cd').textContent = n;
  }, 1000);
}

async function finishList() {
  clearTimers();
  if (NATIVE) Android.keepAwake(false);
  const size = queue.length;
  batchClear();
  $('#done-text').textContent = 'Batch done: ' + size + ' lead' + (size === 1 ? '' : 's') + '. Start calling again for the next batch. Today: ' + stats.calls + ' calls, ' + stats.answered + ' answered, ' + fmtDur(stats.talk) + ' talk time.';
  show('done');
}

/* ================= Wiring ================= */
$('#l-go').onclick = async () => {
  const email = $('#l-email').value.trim().toLowerCase(), pass = $('#l-pass').value;
  if (!email || !pass) return ($('#l-err').textContent = 'Enter your email and password');
  $('#l-go').disabled = true; $('#l-err').textContent = '';
  try {
    await signIn(email, pass);
    $('#l-pass').value = '';
    const p = await api('GET', 'profiles?select=name&id=eq.' + session.user.id);
    if (p.data && p.data[0] && p.data[0].name) LS.set('dl_name', p.data[0].name);
    await goHome(true);
    flush();
  } catch (e) { $('#l-err').textContent = e.message; }
  $('#l-go').disabled = false;
};
$('#l-show').onchange = () => { $('#l-pass').type = $('#l-show').checked ? 'text' : 'password'; };
$('#l-pass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#l-go').click(); });

$('#h-menu').onclick = () => $('#menu').classList.toggle('hidden');
$('#m-refresh').onclick = () => { $('#menu').classList.add('hidden'); goHome(true); };
$('#m-perms').onclick = () => { $('#menu').classList.add('hidden'); if (NATIVE) Android.requestPermissions(); };
$('#m-gap').onclick = async () => {
  $('#menu').classList.add('hidden');
  const v = parseInt(await uiPrompt('Seconds to read the profile before each auto-dial (5–60)', LS.get('dl_gap', 10), { type: 'number', ok: 'Save' }), 10);
  if (v >= 3 && v <= 120) { LS.set('dl_gap', v); toast('Next calls wait ' + v + ' seconds'); }
};
$('#m-batch').onclick = async () => {
  $('#menu').classList.add('hidden');
  const v = parseInt(await uiPrompt('Leads per batch (5–300). A batch carries on after you close the app, until it is done.', batchSize, { type: 'number', ok: 'Save' }), 10);
  if (v >= 5 && v <= 300) { batchSize = v; LS.set('dl_batch_size', v); toast('New batches have ' + v + ' leads'); renderHome(); }
};
$('#q-newbatch').onclick = async () => {
  if (!batchActive()) return;
  const left = batch.leads.length - batch.pos;
  if (!(await uiConfirm('Leave this batch (' + left + ' leads not called yet) and start a new one from the list above?', { ok: 'New batch', danger: true }))) return;
  batchClear(); renderHome();
};
$('#m-target').onclick = async () => {
  $('#menu').classList.add('hidden');
  const v = parseInt(await uiPrompt('Daily call target', target, { type: 'number', ok: 'Save' }), 10);
  if (v > 0) { target = v; LS.set('dl_target', v); renderHome(); }
};
$('#m-logout').onclick = async () => {
  if (outbox.length && !(await uiConfirm(outbox.length + ' result(s) haven\'t synced yet. Sign out anyway? (They stay on this phone.)', { ok: 'Sign out', danger: true }))) return;
  session = null; LS.del('dl_session'); $('#menu').classList.add('hidden'); show('login');
};
$('#perm-fix').onclick = () => NATIVE && Android.requestPermissions();

$$('#q-type .chip').forEach(c => c.onclick = () => {
  qType = c.dataset.q;
  $$('#q-type .chip').forEach(x => x.classList.toggle('on', x === c));
  renderHome();
  reloadQueueSoon();
});
$$('#q-ptype .chip').forEach(c => {
  c.classList.toggle('on', c.dataset.p === qPhone);
  c.onclick = () => {
    qPhone = c.dataset.p; LS.set('dl_ptype', qPhone);
    $$('#q-ptype .chip').forEach(x => x.classList.toggle('on', x === c));
    renderHome(); reloadQueueSoon();
  };
});
$('#q-filter').addEventListener('input', () => { renderHome(); reloadQueueSoon(); });
$('#q-hot').onchange = () => { renderHome(); reloadQueueSoon(); };
$('#q-auto').onchange = () => LS.set('dl_auto', $('#q-auto').checked);
$('#q-start').onclick = startSession;

$('#d-call').onclick = dial;
$('#d-prev').onclick = () => { if (qi <= 0) return; clearTimers(); qi--; renderLead(); toast('Back to ' + (queue[qi].business_name || 'the previous lead')); };
$('#d-skip').onclick = () => { clearTimers(); if (queue[qi]) calledThisSession.add(queue[qi].id); qi++; renderLead(); };
$('#d-stop').onclick = async () => { if (await uiConfirm('Stop calling and go back to the home screen?', { ok: 'Stop calling', cancel: 'Keep calling', danger: true })) stopSession(); };
$('#d-ended').onclick = () => checkCallEnded(true);
$('#d-cd-now').onclick = () => { clearTimers(); dial(); };
$('#d-cd-pause').onclick = () => { clearTimers(); stage('idle'); };
$('#d-wa').onclick = () => {
  const l = queue[qi]; if (!l) return;
  const n = normPhone(l.whatsapp || l.phone);
  const text = 'Hi ' + (l.business_name || '') + ' 👋 I just tried to call you — I build websites for local businesses and put together a quick free idea for yours. Can I send it here?';
  const url = 'https://wa.me/' + intl(n) + '?text=' + encodeURIComponent(text);
  if (NATIVE) Android.openUrl(url); else window.open(url);
};
$('#d-dnc').onclick = async () => {
  const l = queue[qi]; if (!l || !(await uiConfirm('Mark ' + l.business_name + ' as Do Not Call?', { ok: 'Do not call', danger: true }))) return;
  call = { lead: l, number: normPhone(l.phone), start: Date.now(), duration: null, noCall: true };
  outcome = 'Do not call';
  saveOutcome();
};

$$('.o').forEach(b => b.onclick = () => { cancelAuto(); pickOutcome(b.dataset.o); });
$('#o-note').addEventListener('focus', cancelAuto);
$('#o-cb').addEventListener('focus', cancelAuto);
$('#o-save').onclick = saveOutcome;
$('#o-redial').onclick = redial;
$('#done-home').onclick = () => goHome(true);

/* Android back button */
window.onBackButton = () => {
  if (window.uiDialogOpen && uiDialogOpen()) { uiDialogClose(); return true; }
  if (!$('#menu').classList.contains('hidden')) { $('#menu').classList.add('hidden'); return true; }
  if (current === 'dial' || current === 'outcome') { $('#d-stop').onclick(); return true; }
  if (current === 'done') { goHome(true); return true; }
  return false;
};

/* ================= Updates =================
   Newer screens are downloaded in the background by the app (MainActivity) and
   switched in at a quiet moment: on the home, sign-in or done screen, never
   during a call. A new APK shows a banner with an Update button. */
const HAS = f => NATIVE && typeof Android[f] === 'function';
let webUpdatePending = false;

function maybeApplyWebUpdate() {
  if (!webUpdatePending || !HAS('applyWebUpdate')) return;
  if (current !== 'home' && current !== 'login' && current !== 'done') return;
  webUpdatePending = false;
  setTimeout(() => Android.applyWebUpdate(), 400);
}
window.onWebUpdateReady = () => { webUpdatePending = true; maybeApplyWebUpdate(); };

function showApkBanner(info) {
  if (!info || !info.available) return;
  $('#upd-text').textContent = 'New app version ' + (info.versionName || info.versionCode) + ' is ready.';
  $('#upd-go').disabled = false;
  $('#upd-banner').classList.remove('hidden');
}
window.onApkUpdate = showApkBanner;
window.onApkProgress = (p, msg) => {
  const t = $('#upd-text'), b = $('#upd-go');
  $('#upd-banner').classList.remove('hidden');
  if (p === -1) { t.textContent = 'Update download failed' + (msg ? ': ' + msg : '') + '. Try again.'; b.disabled = false; }
  else if (p === -2) { t.textContent = 'Turn on "Allow from this source" for Techmanic Dialer, press back, then tap Update again.'; b.disabled = false; }
  else if (p >= 100) { t.textContent = 'Tap Install on the next screen.'; b.disabled = false; }
  else t.textContent = 'Downloading update… ' + (p >= 0 ? p + '%' : '');
};
$('#upd-go').onclick = () => {
  if (!HAS('installApk')) return;
  $('#upd-go').disabled = true;
  $('#upd-text').textContent = 'Downloading update…';
  Android.installApk();
};
$('#m-update').onclick = () => {
  $('#menu').classList.add('hidden');
  if (!HAS('checkUpdates')) return toast("This version can't update itself. Install the latest app from the downloads page.", 'err');
  Android.checkUpdates();
  toast('Checking for updates…');
};

/* Start */
(async () => {
  $('#q-auto').checked = LS.get('dl_auto', true);
  if (NATIVE) $('#m-ver').textContent = 'Version ' + Android.version() + (HAS('webVersion') ? ' · screens v' + Android.webVersion() : '');
  if (HAS('booted')) Android.booted();
  if (HAS('apkUpdate')) { try { showApkBanner(JSON.parse(Android.apkUpdate())); } catch (e) { } }
  if (HAS('webUpdateReady') && Android.webUpdateReady()) webUpdatePending = true;
  if (session) {
    if (!await refreshToken() && navigator.onLine) { session = null; LS.del('dl_session'); show('login'); return; }
    await goHome(true);
    flush();
  } else show('login');
})();
