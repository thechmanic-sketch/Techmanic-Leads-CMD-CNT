/* Background worker: knows tab ids, talks to Supabase (sign-in, sending leads).
   Sending runs here so it keeps going even if the popup is closed. */
importScripts('shared.js');

const SB_URL = 'https://ppzwjisjjgjyltfbclee.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBwendqaXNqamdqeWx0ZmJjbGVlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3MjI3NjIsImV4cCI6MjA5NjI5ODc2Mn0.92Pp-i1-LksMKrE8U4LIONi6zcuTyAerprdTvP1q3j4';
const SESSION_KEY = 'tm_session';
const SEND_KEY = 'tm_send';

async function getSession() { return (await chrome.storage.local.get(SESSION_KEY))[SESSION_KEY] || null; }
async function saveSession(s) { await chrome.storage.local.set({ [SESSION_KEY]: s }); }

async function refresh() {
  const s = await getSession();
  if (!s || !s.refresh_token) return false;
  const r = await fetch(SB_URL + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SB_KEY },
    body: JSON.stringify({ refresh_token: s.refresh_token })
  });
  if (!r.ok) return false;
  await saveSession(await r.json());
  return true;
}

/* Supabase REST call as the signed-in user; refreshes the token once on 401. */
async function sb(path, opts) {
  opts = opts || {};
  const go = async () => {
    const s = await getSession();
    const headers = Object.assign({ 'Content-Type': 'application/json', apikey: SB_KEY, Authorization: 'Bearer ' + (s ? s.access_token : SB_KEY) }, opts.headers || {});
    return fetch(SB_URL + path, Object.assign({}, opts, { headers }));
  };
  let r = await go();
  if (r.status === 401 && await refresh()) r = await go();
  return r;
}

async function signIn(email, password) {
  const r = await fetch(SB_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SB_KEY },
    body: JSON.stringify({ email, password })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return { error: d.error_description || d.msg || 'Sign-in failed' };
  await saveSession(d);
  return { ok: true, email: d.user && d.user.email };
}

async function setSend(patch) {
  const cur = (await chrome.storage.local.get(SEND_KEY))[SEND_KEY] || {};
  await chrome.storage.local.set({ [SEND_KEY]: Object.assign(cur, patch, { updated: Date.now() }) });
}

/* Send unsent leads to the CRM, skipping numbers the CRM already has. */
let sending = false;
let haveCache = null, haveAt = 0; // CRM numbers, re-read at most every 15 min on long runs
async function sendToCrm() {
  if (sending) return;
  sending = true;
  try {
    const s = await getSession();
    if (!s) { await setSend({ running: false, message: 'Sign in first' }); return; }
    await setSend({ running: true, message: 'Checking the CRM for numbers you already have…', sent: 0, dupes: 0, failed: 0 });

    // Numbers already in the CRM
    const fresh15 = haveCache && Date.now() - haveAt < 15 * 60 * 1000;
    const have = fresh15 ? haveCache : new Set();
    let from = 0;
    while (!fresh15) {
      const r = await sb('/rest/v1/leads?select=phone,whatsapp', { headers: { Range: from + '-' + (from + 999) } });
      if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')');
      const rows = await r.json();
      rows.forEach(x => { const a = TM.normPhone(x.phone), b = TM.normPhone(x.whatsapp); if (a) have.add(a); if (b) have.add(b); });
      if (rows.length < 1000) break;
      from += 1000;
    }
    if (!fresh15) { haveCache = have; haveAt = Date.now(); }

    const all = (await chrome.storage.local.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    const todo = all.filter(l => !l.sent);
    let sent = 0, dupes = 0, failed = 0;
    const actor = (s.user && s.user.email || 'extension').split('@')[0];

    for (let i = 0; i < todo.length; i += 50) {
      const chunk = todo.slice(i, i + 50);
      const fresh = [];
      chunk.forEach(l => {
        const p = TM.normPhone(l.phone);
        if (p && have.has(p)) { l.sent = true; l.crm = 'duplicate'; dupes++; }
        else { fresh.push(l); if (p) have.add(p); }
      });
      if (fresh.length) {
        const r = await sb('/rest/v1/leads', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: JSON.stringify(fresh.map(TM.toCrmRow))
        });
        if (r.ok) {
          const made = await r.json();
          fresh.forEach(l => { l.sent = true; l.crm = 'added'; });
          sent += fresh.length;
          // activity log, like leads added by hand
          if (Array.isArray(made) && made.length) {
            await sb('/rest/v1/activities', {
              method: 'POST', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(made.map(m => ({ lead_id: m.id, type: 'created', detail: actor + ': Lead added from Google Maps extension' })))
            }).catch(() => {});
          }
        } else {
          failed += fresh.length;
          const e = await r.json().catch(() => ({}));
          await setSend({ lastError: e.message || ('HTTP ' + r.status) });
        }
      }
      // save progress after every chunk so nothing is sent twice
      const byKey = new Map(chunk.map(l => [l.key || l.phone, l]));
      const latest = (await chrome.storage.local.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
      latest.forEach(l => { const c = byKey.get(l.key || l.phone); if (c) { l.sent = c.sent; l.crm = c.crm; } });
      await chrome.storage.local.set({ [TM.LEADS_KEY]: latest });
      await setSend({ message: 'Sending… ' + Math.min(i + 50, todo.length) + ' of ' + todo.length, sent, dupes, failed });
    }
    // Keep the extension's own list small on long runs: everything unsent + the 300 newest sent.
    const after = (await chrome.storage.local.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    let keptSent = 0;
    const slim = after.filter(l => !l.sent || keptSent++ < 300);
    if (slim.length < after.length) await chrome.storage.local.set({ [TM.LEADS_KEY]: slim });
    const tot = (await chrome.storage.local.get('tm_send_total')).tm_send_total || 0;
    await chrome.storage.local.set({ tm_send_total: tot + sent });
    await setSend({ running: false, message: 'Done: ' + sent + ' added, ' + dupes + ' already in CRM' + (failed ? ', ' + failed + ' failed' : '') + (tot + sent > sent ? ' · ' + (tot + sent) + ' added in total' : ''), sent, dupes, failed });
  } catch (e) {
    await setSend({ running: false, message: 'Error: ' + e.message });
  } finally {
    sending = false;
  }
}

/* ================= Fill in CRM leads =================
   Leads already in the CRM that have no Google Maps details yet. */

async function enrichLoad(opts) {
  const s = await getSession();
  if (!s) return { error: 'Sign in to the CRM first (bottom of this window).' };
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await sb('/rest/v1/leads?select=id,business_name,location,phone,whatsapp,notes,status,do_not_call&order=created_at.asc', { headers: { Range: from + '-' + (from + 999) } });
    if (!r.ok) return { error: 'Could not read CRM leads (' + r.status + ')' };
    const part = await r.json();
    rows.push(...part);
    if (part.length < 1000) break;
  }
  const retry = opts && opts.retryNotFound;
  const todo = rows.filter(l => l.business_name && !l.do_not_call && l.status !== 'Lost' &&
    !/Maps:\s*https?:\/\//i.test(l.notes || '') && (retry || !/\[Maps\] not found/i.test(l.notes || '')));
  return {
    total: rows.length,
    queue: todo.map(l => ({ id: l.id, name: l.business_name, location: l.location || '', phone: l.phone || '', whatsapp: l.whatsapp || '' }))
  };
}

async function enrichSave(lead, place, match, reason) {
  const s = await getSession();
  if (!s) return { error: 'not signed in' };
  const actor = (s.user && s.user.email || 'extension').split('@')[0];
  const r = await sb('/rest/v1/leads?id=eq.' + lead.id + '&select=*');
  const cur = r.ok ? (await r.json())[0] : null;
  if (!cur) return { error: 'lead not found' };
  const stamp = new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  let notes = (cur.notes || '').replace(/\n?\[Maps\] not found[^\n]*/gi, '').trim();
  const patch = {};

  if (!place) {
    // Remember the miss so the next run skips it (unless "retry" is ticked).
    patch.notes = (notes + '\n[Maps] not found (' + (reason || 'no match') + ', ' + stamp + ')').trim();
  } else {
    const lines = [];
    if (place.rating != null) lines.push('Rating ' + place.rating + (place.reviews != null ? ' (' + place.reviews + ' reviews)' : ''));
    if (place.address && !/Address:/i.test(notes)) lines.push('Address: ' + place.address);
    if (place.maps_url) lines.push('Maps: ' + place.maps_url);
    if (place.closed) lines.push('⚠ Google Maps says this business is permanently closed (' + stamp + ')');
    // Details go first (the dialer reads them), earlier notes and call history stay below.
    notes = notes.replace(/^Rating [^\n]*\n?/im, '');
    patch.notes = (lines.join('\n') + (notes ? '\n' + notes : '')).trim();
    if (!cur.industry && place.category) patch.industry = place.category;
    if (!cur.location && place.address) patch.location = TM.areaFromAddress(place.address);
    const pw = TM.normPhone(place.phone);
    if (!cur.whatsapp && TM.isMobile(TM.normPhone(cur.phone))) patch.whatsapp = TM.normPhone(cur.phone);
    else if (!cur.whatsapp && pw && TM.isMobile(pw) && match === 'phone') patch.whatsapp = pw;
    if (place.website && !cur.website) {
      patch.website = place.website;
      patch.website_status = TM.websiteStatus(place.website);
    }
    const score = TM.leadScore({ website: place.website || cur.website, rating: place.rating, reviews: place.reviews });
    if (patch.website_status === 'Has Website') patch.lead_score = 'Cold';
    else if (score && (!cur.lead_score || cur.lead_score === 'Warm')) patch.lead_score = score;
  }

  const u = await sb('/rest/v1/leads?id=eq.' + lead.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
  if (!u.ok) { const e = await u.json().catch(() => ({})); return { error: e.message || ('HTTP ' + u.status) }; }
  if (place) {
    await sb('/rest/v1/activities', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ lead_id: lead.id, type: 'action', detail: actor + ': Profile filled from Google Maps' + (place.rating != null ? ' (⭐ ' + place.rating + (place.reviews != null ? ', ' + place.reviews + ' reviews' : '') + ')' : '') + (patch.website ? ' · website found: ' + patch.website : '') })
    }).catch(() => {});
  }
  return { ok: true };
}

/* ================= Watchdog =================
   Once a minute: if the batch is running but its page has gone quiet for 5 minutes
   (stuck, crashed, tab closed, browser restarted) it opens the current search again.
   If Google asked for a human check, it tries once more by itself after 30 minutes. */
const mapsSearch = q => 'https://www.google.com/maps/search/' + encodeURIComponent(q);
async function batchState() { return (await chrome.storage.local.get(TM.STATE_KEY))[TM.STATE_KEY] || null; }
async function patchBatch(p) { const st = (await batchState()) || {}; await chrome.storage.local.set({ [TM.STATE_KEY]: Object.assign(st, p) }); }
async function openSearch(st, note) {
  const q = st.queue && st.queue[st.idx || 0];
  const url = q ? mapsSearch(q) : 'https://www.google.com/maps';
  let tab = null;
  try { tab = st.tabId ? await chrome.tabs.get(st.tabId) : null; } catch (e) { tab = null; }
  if (!tab) {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    tab = wins.length ? await chrome.tabs.create({ url: 'about:blank', active: true }) : (await chrome.windows.create({ url: 'about:blank', focused: true })).tabs[0];
  }
  // Save the tab first, so the page knows the job is its own when it loads.
  await patchBatch({ tabId: tab.id, onPage: true, updated: Date.now(), message: note });
  await chrome.tabs.update(tab.id, { url });
}
async function watchdog() {
  const st = await batchState();
  if (!st) return;
  const now = Date.now();
  if (st.running) {
    let alive = false;
    try { alive = !!(st.tabId && await chrome.tabs.get(st.tabId)); } catch (e) { alive = false; }
    const quiet = now - Math.max(st.updated || 0, st.started || 0);
    if (!alive) await openSearch(st, 'The Maps tab was closed — opened it again.');
    else if (quiet > 5 * 60 * 1000) await openSearch(st, 'The page went quiet — reloading this search.');
  } else if (st.paused && st.blockedAt && !st.retried && now - st.blockedAt > 30 * 60 * 1000) {
    await patchBatch({ running: true, paused: false, retried: true, blockedAt: null });
    await openSearch(await batchState(), 'Trying again after the human check…');
  }
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tm_watch') watchdog().catch(() => {}); });
chrome.alarms.get('tm_watch').then(a => { if (!a) chrome.alarms.create('tm_watch', { periodInMinutes: 1 }); });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg && msg.cmd) {
      case 'whoami': return { tabId: sender.tab ? sender.tab.id : null };
      case 'signIn': return signIn(msg.email, msg.password);
      case 'signOut': await chrome.storage.local.remove(SESSION_KEY); return { ok: true };
      case 'session': { const s = await getSession(); return { email: s && s.user ? s.user.email : null }; }
      case 'send': sendToCrm(); return { ok: true };
      case 'enrichLoad': return enrichLoad(msg);
      case 'enrichSave': return enrichSave(msg.lead, msg.place, msg.match, msg.reason);
      default: return null;
    }
  })().then(reply, e => reply({ error: e.message }));
  return true; // async reply
});
