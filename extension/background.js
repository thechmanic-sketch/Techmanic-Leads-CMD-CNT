/* Background worker: knows tab ids, talks to Supabase (sign-in, sending leads).
   Sending runs here so it keeps going even if the popup is closed. */
importScripts('shared.js', 'sitecheck.js', 'sitefind.js');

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

/* website address -> 'w:host' (to spot the same business when there is no phone number) */
function siteKey(u) { try { const h = new URL(SiteCheck.normUrl(u)).hostname.replace(/^www./, ''); return h && !SiteCheck.SOCIAL.test(h) && !SiteCheck.isListing(h) ? 'w:' + h : ''; } catch (e) { return ''; } }

/* Send unsent leads to the CRM, skipping numbers the CRM already has. */
let sending = false;
let haveCache = null, haveAt = 0; // CRM numbers, re-read at most every 15 min on long runs
async function sendToCrm() {
  if (sending) return;
  sending = true;
  try {
    const s = await getSession();
    if (!s) { await setSend({ running: false, message: 'Sign in first' }); return; }
    await setSend({ running: true, message: 'Checking the CRM for numbers you already haveâ€¦', sent: 0, dupes: 0, failed: 0 });

    // Numbers already in the CRM
    const fresh15 = haveCache && Date.now() - haveAt < 15 * 60 * 1000;
    const have = fresh15 ? haveCache : new Set();
    let from = 0;
    while (!fresh15) {
      const r = await sb('/rest/v1/leads?select=phone,whatsapp,website', { headers: { Range: from + '-' + (from + 999) } });
      if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')');
      const rows = await r.json();
      rows.forEach(x => { const a = TM.normPhone(x.phone), b = TM.normPhone(x.whatsapp), w = siteKey(x.website); if (a) have.add(a); if (b) have.add(b); if (w) have.add(w); });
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
        const w = p ? '' : siteKey(l.website);
        if ((p && have.has(p)) || (w && have.has(w))) { l.sent = true; l.crm = 'duplicate'; dupes++; }
        else if (fresh.some(f => (p && TM.normPhone(f.phone) === p) || (w && siteKey(f.website) === w))) { l.sent = true; l.crm = 'duplicate'; dupes++; }
        else fresh.push(l);
      });
      if (fresh.length) {
        const r = await sb('/rest/v1/leads', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: JSON.stringify(fresh.map(TM.toCrmRow))
        });
        if (r.ok) {
          const made = await r.json();
          const srcOf = new Map(fresh.map(l => [TM.normPhone(l.phone), l.source || 'Google Maps']));
          fresh.forEach(l => { l.sent = true; l.crm = 'added'; });
          // only now count them as in the CRM: a failed send must not make them look like duplicates later
          fresh.forEach(l => { const p = TM.normPhone(l.phone), w = siteKey(l.website); if (p) have.add(p); if (w) have.add(w); });
          sent += fresh.length;
          // activity log, like leads added by hand
          if (Array.isArray(made)) findEnqueue(made.filter(m => !m.website || m.website_status !== 'Has Website')).catch(() => {});
          if (Array.isArray(made)) reviewEnqueue(made.filter(m => m.website).map(m => ({ id: m.id, name: m.business_name, website: m.website, lead_score: m.lead_score }))).catch(() => {});
          if (Array.isArray(made) && made.length) {
            await sb('/rest/v1/activities', {
              method: 'POST', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(made.map(m => ({ lead_id: m.id, type: 'created', detail: actor + ': Lead added from ' + (srcOf.get(TM.normPhone(m.phone)) || 'Google Maps') + ' (extension)' })))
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
      await setSend({ message: 'Sendingâ€¦ ' + Math.min(i + 50, todo.length) + ' of ' + todo.length, sent, dupes, failed });
    }
    // Keep the extension's own list small on long runs: everything unsent + the 300 newest sent.
    const after = (await chrome.storage.local.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    let keptSent = 0;
    const slim = after.filter(l => !l.sent || keptSent++ < 300);
    if (slim.length < after.length) await chrome.storage.local.set({ [TM.LEADS_KEY]: slim });
    const tot = (await chrome.storage.local.get('tm_send_total')).tm_send_total || 0;
    await chrome.storage.local.set({ tm_send_total: tot + sent });
    await setSend({ running: false, message: 'Done: ' + sent + ' added, ' + dupes + ' already in CRM' + (failed ? ', ' + failed + ' failed' : '') + (tot + sent > sent ? ' Â· ' + (tot + sent) + ' added in total' : ''), sent, dupes, failed });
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
    if (place.closed) lines.push('âš  Google Maps says this business is permanently closed (' + stamp + ')');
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
      body: JSON.stringify({ lead_id: lead.id, type: 'action', detail: actor + ': Profile filled from Google Maps' + (place.rating != null ? ' (â­ ' + place.rating + (place.reviews != null ? ', ' + place.reviews + ' reviews' : '') + ')' : '') + (patch.website ? ' Â· website found: ' + patch.website : '') })
    }).catch(() => {});
  }
  return { ok: true };
}

/* ================= Review websites =================
   Opens each lead's website (SiteCheck), scores it and saves the result on the lead:
   site_score / site_verdict / site_review / site_checked_at, plus website_status and a
   better lead_score (a broken or poor site = a hot lead for a web designer). */
const RKEY = 'tm_review';
let reviewing = false;
async function rState() { return (await chrome.storage.local.get(RKEY))[RKEY] || {}; }
async function rSet(p) { const s = Object.assign(await rState(), p, { updated: Date.now() }); await chrome.storage.local.set({ [RKEY]: s }); return s; }

async function reviewLoad(opts) {
  const s = await getSession();
  if (!s) return { error: 'Sign in to the CRM first (bottom of this window).' };
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await sb('/rest/v1/leads?select=id,business_name,website,lead_score,site_checked_at&website=not.is.null&order=created_at.asc', { headers: { Range: from + '-' + (from + 999) } });
    if (!r.ok) return { error: 'Could not read CRM leads (' + r.status + ')' };
    const part = await r.json();
    rows.push(...part);
    if (part.length < 1000) break;
  }
  const withSite = rows.filter(l => String(l.website || '').trim());
  const todo = withSite.filter(l => opts && opts.all ? true : !l.site_checked_at);
  return { total: withSite.length, queue: todo.map(l => ({ id: l.id, name: l.business_name, website: l.website, lead_score: l.lead_score })) };
}

const HOT_VERDICTS = ['Broken', 'Poor', 'Listing only', 'Social only'];
async function reviewSave(item, r) {
  const s = await getSession();
  const actor = (s && s.user && s.user.email || 'extension').split('@')[0];
  const patch = { site_score: r.score, site_verdict: r.verdict, site_review: r, site_checked_at: new Date().toISOString() };
  patch.website_status = r.verdict === 'Broken' ? 'Broken' : r.verdict === 'Social only' ? 'Social Only' : r.verdict === 'Listing only' ? 'No Website' : 'Has Website';
  const score = HOT_VERDICTS.includes(r.verdict) ? 'Hot' : r.verdict === 'Needs work' ? 'Warm' : 'Cold';
  if (item.lead_score !== 'Hot' || score === 'Hot') patch.lead_score = score; // never cool down a lead someone marked Hot
  const u = await sb('/rest/v1/leads?id=eq.' + item.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
  if (!u.ok) return false;
  await sb('/rest/v1/activities', { method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ lead_id: item.id, type: 'action', detail: actor + ': ' + SiteCheck.summaryLine(r) }) }).catch(() => {});
  return true;
}

async function runReview() {
  if (reviewing) return;
  reviewing = true;
  try {
    while (true) {
      const st = await rState();
      if (!st.running) return;
      const q = st.queue || [];
      let idx = st.idx || 0;
      if (idx >= q.length) { await rSet({ running: false, finished: Date.now(), message: 'Finished âœ“ â€” see the results in the CRM (Website review filter)' }); return; }
      const chunk = q.slice(idx, idx + 3); // three sites at a time
      await rSet({ message: 'Checking ' + chunk.map(c => c.name).join(', ') });
      const results = await Promise.all(chunk.map(c => SiteCheck.check(c.website).catch(e => null)));
      const counts = Object.assign({}, (await rState()).counts);
      let last = '';
      for (let i = 0; i < chunk.length; i++) {
        const r = results[i];
        if (!r) { counts.failed = (counts.failed || 0) + 1; continue; }
        const ok = await reviewSave(chunk[i], r);
        if (!ok) { counts.failed = (counts.failed || 0) + 1; continue; }
        counts[r.verdict] = (counts[r.verdict] || 0) + 1;
        last = chunk[i].name + ': ' + (r.score != null ? r.score + '/100 ' : '') + r.verdict;
      }
      const now = await rState();
      await rSet({ idx: idx + chunk.length, counts, last: last || now.last, message: now.running ? 'Workingâ€¦' : now.message });
    }
  } catch (e) {
    await rSet({ running: false, paused: true, message: 'Stopped by an error: ' + e.message + ' â€” press Resume.' });
  } finally { reviewing = false; }
}

/* New leads from the scraper that have a website join the review queue (if switched on). */
async function reviewEnqueue(items, force) {
  const auto = (await chrome.storage.local.get('tm_auto_review')).tm_auto_review;
  if ((auto === false && !force) || !items.length) return;
  const st = await rState();
  const busy = st.running || st.paused;
  const queue = busy ? (st.queue || []).concat(items) : items;
  await rSet(busy ? { queue } : { running: true, paused: false, finished: null, queue, idx: 0, counts: {}, last: '', message: 'Reviewing websites of new leadsâ€¦' });
  if (!st.paused) runReview();
}

/* ================= Find missing websites =================
   Leads whose Maps / Facebook listing shows no website may still have one.
   1. Automatic finder (SiteFind): their email domain + addresses made from the name, checked
      against their phone number / name + town. Runs in the background, no Google involved.
   2. Website hunt: opens a normal Google search for one lead at a time; you click the right
      result (or "No website") and it moves on. You set the pace, so Google sees a person.
   A found website is saved on the lead and goes straight into the website review. */
const FKEY = 'tm_find', HKEY = 'tm_hunt';
let finding = false;
async function fState() { return (await chrome.storage.local.get(FKEY))[FKEY] || {}; }
async function fSet(p) { const s = Object.assign(await fState(), p, { updated: Date.now() }); await chrome.storage.local.set({ [FKEY]: s }); return s; }
async function hState() { return (await chrome.storage.local.get(HKEY))[HKEY] || {}; }
async function hSet(p) { const s = Object.assign(await hState(), p, { updated: Date.now() }); await chrome.storage.local.set({ [HKEY]: s }); return s; }

const NO_SITE = 'or=(website.is.null,website_status.eq.No%20Website,website_status.eq.Social%20Only)';
const slimLead = l => ({ id: l.id, business_name: l.business_name, phone: l.phone, whatsapp: l.whatsapp, location: l.location, notes: l.notes || '', website: l.website, website_status: l.website_status, lead_score: l.lead_score, site_search: l.site_search || '' });
async function actorName() { const s = await getSession(); return (s && s.user && s.user.email || 'extension').split('@')[0]; }

async function noSiteLeads() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await sb('/rest/v1/leads?select=id,business_name,phone,whatsapp,location,notes,website,website_status,lead_score,site_search&' + NO_SITE + '&order=created_at.asc', { headers: { Range: from + '-' + (from + 999) } });
    if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')' + (r.status === 400 ? '. Run the latest supabase-setup.sql first.' : ''));
    const part = await r.json();
    rows.push(...part);
    if (part.length < 1000) break;
  }
  return rows;
}

const HOW = { email: 'their email address', phone: 'their phone number is on it', name: 'their name and town are on it', manual: 'picked on Google' };
async function saveFoundSite(item, url, how) {
  const patch = { website: url, website_status: 'Has Website', site_search: 'found:' + how, site_search_at: new Date().toISOString() };
  if (item.website && item.website !== url) patch.notes = ((item.notes || '') + '\nEarlier link: ' + item.website).trim();
  const u = await sb('/rest/v1/leads?id=eq.' + item.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
  if (!u.ok) return false;
  await sb('/rest/v1/activities', { method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ lead_id: item.id, type: 'action', detail: (await actorName()) + ': Website found (' + (HOW[how] || how) + '): ' + url }) }).catch(() => {});
  // check the site straight away, so the call script knows what to fix
  reviewEnqueue([{ id: item.id, name: item.business_name, website: url, lead_score: item.lead_score }], true).catch(() => {});
  return true;
}
async function markNoSite(id, kind, note) {
  await sb('/rest/v1/leads?id=eq.' + id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ site_search: kind, site_search_at: new Date().toISOString() }) });
  if (note) await sb('/rest/v1/activities', { method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ lead_id: id, type: 'action', detail: (await actorName()) + ': ' + note }) }).catch(() => {});
}

async function findLoad(opts) {
  opts = opts || {};
  if (!(await getSession())) return { error: 'Sign in to the CRM first (bottom of this window).' };
  let rows;
  try { rows = await noSiteLeads(); } catch (e) { return { error: e.message }; }
  const todo = rows.filter(l => !l.site_search || (opts.again && l.site_search === 'none-auto'));
  const counts = { total: rows.length, unchecked: rows.filter(l => !l.site_search).length,
    autoNone: rows.filter(l => l.site_search === 'none-auto').length, maybe: rows.filter(l => String(l.site_search || '').startsWith('maybe:')).length, none: rows.filter(l => l.site_search === 'none').length };
  if (opts.start && todo.length) {
    await fSet({ running: true, paused: false, queue: todo.map(slimLead), idx: 0, found: 0, none: 0, last: '', finished: null, message: 'Looking for websitesâ€¦' });
    runFind();
  }
  return Object.assign(counts, { todo: todo.length });
}

async function runFind() {
  if (finding) return;
  finding = true;
  try {
    while (true) {
      const st = await fState();
      if (!st.running) return;
      const q = st.queue || [];
      const idx = st.idx || 0;
      if (idx >= q.length) {
        await fSet({ running: false, finished: Date.now(), message: 'Finished âœ“ ' + (st.found || 0) + ' website(s) found, ' + (st.maybe || 0) + ' maybe (confirm them in Website hunt), ' + (st.none || 0) + ' none found.' });
        return;
      }
      const chunk = q.slice(idx, idx + 6); // six businesses at a time
      await fSet({ message: 'Looking for: ' + chunk.map(c => c.business_name).join(', ') });
      const res = await Promise.all(chunk.map(c => SiteFind.find(c).catch(() => ({ url: '' }))));
      let found = 0, none = 0, maybe = 0, last = '';
      for (let i = 0; i < chunk.length; i++) {
        if (res[i].url) {
          if (await saveFoundSite(chunk[i], res[i].url, res[i].how)) { found++; last = chunk[i].business_name + ' â†’ ' + res[i].url; }
        } else if (res[i].maybe) { await markNoSite(chunk[i].id, 'maybe:' + res[i].maybe); maybe++; }
        else { await markNoSite(chunk[i].id, 'none-auto'); none++; }
      }
      const now = await fState();
      await fSet({ idx: idx + chunk.length, found: (now.found || 0) + found, none: (now.none || 0) + none, maybe: (now.maybe || 0) + maybe, last: last || now.last || '' });
    }
  } catch (e) {
    await fSet({ running: false, paused: true, message: 'Stopped by an error: ' + e.message + '. Press Resume.' });
  } finally { finding = false; }
}

/* New leads from the scraper / Facebook with no website go to the automatic finder (unless switched off). */
async function findEnqueue(rows) {
  if ((await chrome.storage.local.get('tm_auto_find')).tm_auto_find === false || !rows.length) return;
  const items = rows.map(slimLead);
  const st = await fState();
  const busy = st.running || st.paused;
  const queue = busy ? (st.queue || []).concat(items) : items;
  await fSet(busy ? { queue } : { running: true, paused: false, queue, idx: 0, found: 0, none: 0, maybe: 0, last: '', finished: null, message: 'Looking for websites of new leads…' });
  if (!st.paused) runFind();
}

/* ---------- Website hunt (Google, at your pace) ---------- */
const googleSearch = l => 'https://www.google.com/search?q=' + encodeURIComponent([l.business_name, String(l.location || '').split(',')[0]].filter(Boolean).join(' '));

async function huntStart(opts) {
  opts = opts || {};
  if (!(await getSession())) return { error: 'Sign in to the CRM first (bottom of this window).' };
  let st = await hState();
  if (!(opts.resume && st.queue && st.idx < st.queue.length)) {
    let rows;
    try { rows = await noSiteLeads(); } catch (e) { return { error: e.message }; }
    // leads the automatic finder already tried come first, then ones not checked at all
    const rank = l => String(l.site_search || '').startsWith('maybe:') ? 0 : l.site_search === 'none-auto' ? 1 : 2;
    const q = rows.filter(l => rank(l) < 2 || !l.site_search).sort((a, b) => rank(a) - rank(b));
    if (!q.length) return { error: 'Nothing left to check: every lead without a website has been checked.' };
    st = { queue: q.map(slimLead), idx: 0, found: 0, none: 0, skipped: 0 };
  }
  const item = st.queue[st.idx];
  let tab = null;
  try { if (st.tabId) tab = await chrome.tabs.get(st.tabId); } catch (e) { tab = null; }
  if (tab) await chrome.tabs.update(tab.id, { url: googleSearch(item), active: true });
  else tab = await chrome.tabs.create({ url: googleSearch(item) });
  await hSet(Object.assign(st, { active: true, tabId: tab.id, message: 'Huntingâ€¦ ' + (st.idx + 1) + ' of ' + st.queue.length }));
  return { ok: true, idx: st.idx, total: st.queue.length };
}

async function huntCurrent(sender) {
  const st = await hState();
  if (!st.active || !sender.tab || sender.tab.id !== st.tabId) return { active: false };
  return { active: true, item: st.queue[st.idx], idx: st.idx, total: st.queue.length, found: st.found || 0, none: st.none || 0 };
}

async function huntAnswer(msg, sender) {
  const st = await hState();
  if (!st.active) return { error: 'The hunt is not running.' };
  const item = st.queue[st.idx];
  if (!item || item.id !== msg.id) return { error: 'Out of step. Reload this page.' };
  if (msg.verdict === 'found') {
    if (!(await saveFoundSite(item, SiteCheck.normUrl(msg.url), 'manual'))) return { error: 'Could not save to the CRM.' };
    st.found = (st.found || 0) + 1;
  } else if (msg.verdict === 'none') {
    await markNoSite(item.id, 'none', 'Checked on Google: no website');
    st.none = (st.none || 0) + 1;
  } else if (msg.verdict === 'back') {
    st.idx = Math.max(-1, st.idx - 2);
  } else st.skipped = (st.skipped || 0) + 1;
  st.idx++;
  if (st.idx >= st.queue.length) {
    await hSet(Object.assign(st, { active: false, message: 'All done âœ“ ' + st.found + ' websites found, ' + st.none + ' have none.' }));
    return { done: true, found: st.found, none: st.none };
  }
  st.message = 'Huntingâ€¦ ' + (st.idx + 1) + ' of ' + st.queue.length;
  await hSet(st);
  const next = st.queue[st.idx];
  setTimeout(() => chrome.tabs.update(sender.tab.id, { url: googleSearch(next) }).catch(() => {}), 300);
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
  const rv = await rState();
  if (rv.running && !reviewing) runReview();
  const fd = await fState();
  if (fd.running && !finding) runFind();
  const st = await batchState();
  if (!st) return;
  const now = Date.now();
  if (st.running) {
    let alive = false;
    try { alive = !!(st.tabId && await chrome.tabs.get(st.tabId)); } catch (e) { alive = false; }
    const quiet = now - Math.max(st.updated || 0, st.started || 0);
    if (!alive) await openSearch(st, 'The Maps tab was closed â€” opened it again.');
    else if (quiet > 5 * 60 * 1000) await openSearch(st, 'The page went quiet â€” reloading this search.');
  } else if (st.paused && st.blockedAt && !st.retried && now - st.blockedAt > 30 * 60 * 1000) {
    await patchBatch({ running: true, paused: false, retried: true, blockedAt: null });
    await openSearch(await batchState(), 'Trying again after the human checkâ€¦');
  }
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tm_watch') watchdog().catch(() => {}); });
chrome.alarms.get('tm_watch').then(a => { if (!a) chrome.alarms.create('tm_watch', { periodInMinutes: 1 }); });


/* ---------- reading the words on advert pictures (Facebook) ----------
   Done in a hidden extension page (ocr/ocr.html) with Tesseract.js, on this computer.
   One picture set at a time, so the computer is not slowed down. */
let ocrChain = Promise.resolve();
let ocrIdle = null;
async function ensureOcrPage() {
  const has = chrome.runtime.getContexts ? (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0 : false;
  if (!has) {
    try {
      await chrome.offscreen.createDocument({ url: "ocr/ocr.html", reasons: ["WORKERS"], justification: "Read the words printed on advert pictures" });
    } catch (e) { if (!/single offscreen|already/i.test(e.message)) throw e; }
  }
}
function readPictures(urls) {
  const job = ocrChain.then(async () => {
    clearTimeout(ocrIdle);
    await ensureOcrPage();
    const r = await chrome.runtime.sendMessage({ target: "tm-ocr", urls });
    // close the reader after a few quiet minutes to give the memory back
    ocrIdle = setTimeout(() => chrome.offscreen.closeDocument().catch(() => {}), 5 * 60 * 1000);
    return r || { error: "the picture reader did not answer" };
  });
  ocrChain = job.catch(() => {});
  return job;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.target === "tm-ocr") return false; // meant for the picture reader page
  (async () => {
    switch (msg && msg.cmd) {
      case 'whoami': return { tabId: sender.tab ? sender.tab.id : null };
      case 'signIn': return signIn(msg.email, msg.password);
      case 'signOut': await chrome.storage.local.remove(SESSION_KEY); return { ok: true };
      case 'session': { const s = await getSession(); return { email: s && s.user ? s.user.email : null }; }
      case 'send': sendToCrm(); return { ok: true };
      case 'ocr': return readPictures((msg.urls || []).filter(u => String(u).startsWith('https://')));
      case 'enrichLoad': return enrichLoad(msg);
      case 'enrichSave': return enrichSave(msg.lead, msg.place, msg.match, msg.reason);
      case 'reviewLoad': return reviewLoad(msg);
      case 'reviewKick': runReview(); return { ok: true };
      case 'findLoad': return findLoad(msg);
      case 'findKick': runFind(); return { ok: true };
      case 'huntStart': return huntStart(msg);
      case 'huntCurrent': return huntCurrent(sender);
      case 'huntAnswer': return huntAnswer(msg, sender);
      case 'huntStop': await hSet({ active: false, message: 'Stopped. Press Website hunt to carry on.' }); return { ok: true };
      default: return null;
    }
  })().then(reply, e => reply({ error: e.message }));
  return true; // async reply
});
