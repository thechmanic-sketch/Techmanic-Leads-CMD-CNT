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
/* Which phone numbers / websites of these leads are already in the CRM? (a few small lookups) */
async function crmHas(list) {
  const have = new Set();
  const keys = [...new Set(list.map(l => TM.normPhone(l.phone)).filter(p => /^\d{9,12}$/.test(p)))];
  if (keys.length) {
    const r = await sb('/rest/v1/leads?select=phone_key,wa_key&or=(phone_key.in.(' + keys.join(',') + '),wa_key.in.(' + keys.join(',') + '))');
    if (!r.ok) throw new Error('Could not check the CRM for duplicates (' + r.status + ')' + (r.status === 400 ? '. Run the latest supabase-setup.sql first.' : ''));
    (await r.json()).forEach(x => { if (x.phone_key) have.add(x.phone_key); if (x.wa_key) have.add(x.wa_key); });
  }
  const hosts = [...new Set(list.filter(l => !TM.normPhone(l.phone)).map(l => siteKey(l.website)).filter(Boolean).map(k => k.slice(2)))];
  for (let i = 0; i < hosts.length; i += 20) {
    const part = hosts.slice(i, i + 20).map(h => 'website.ilike.' + encodeURIComponent('"*' + h.replace(/"/g, '') + '*"')).join(',');
    const r = await sb('/rest/v1/leads?select=website&or=(' + part + ')');
    if (r.ok) (await r.json()).forEach(x => { const k = siteKey(x.website); if (k) have.add(k); });
  }
  return have;
}

/* Count leads matching a filter, without downloading them */
async function countLeads(filter) {
  const r = await sb('/rest/v1/leads?select=id' + (filter ? '&' + filter : '') + '&limit=1', { headers: { Prefer: 'count=exact' } });
  if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')' + (r.status === 400 ? '. Run the latest supabase-setup.sql first.' : ''));
  const cr = r.headers.get('content-range') || '';
  return +(cr.split('/')[1]) || 0;
}
/* Leads matching a filter, oldest first, at most max of them */
const MAX_RUN = 5000;
async function leadsWhere(select, filter, max) {
  const rows = [];
  for (let from = 0; rows.length < max; from += 1000) {
    const n = Math.min(1000, max - rows.length);
    const r = await sb('/rest/v1/leads?select=' + select + (filter ? '&' + filter : '') + '&order=created_at.asc,id.asc&limit=' + n + '&offset=' + from);
    if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')' + (r.status === 400 ? '. Run the latest supabase-setup.sql first.' : ''));
    const part = await r.json();
    rows.push(...part);
    if (part.length < n) break;
  }
  return rows;
}

async function sendToCrm() {
  if (sending) return;
  sending = true;
  try {
    const s = await getSession();
    if (!s) { await setSend({ running: false, message: 'Sign in first' }); return; }
    await setSend({ running: true, message: 'Sending…', sent: 0, dupes: 0, failed: 0 });

    const all = (await chrome.storage.local.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    const todo = all.filter(l => !l.sent);
    let sent = 0, dupes = 0, failed = 0;
    const actor = (s.user && s.user.email || 'extension').split('@')[0];

    for (let i = 0; i < todo.length; i += 50) {
      const chunk = todo.slice(i, i + 50);
      // Ask the database which of these numbers / websites it already has (works the same with 1,000,000 leads)
      const have = await crmHas(chunk);
      const fresh = [];
      chunk.forEach(l => {
        const p = TM.normPhone(l.phone);
        const w = p ? '' : siteKey(l.website);
        if ((p && have.has(p)) || (w && have.has(w))) { l.sent = true; l.crm = 'duplicate'; dupes++; }
        else if (fresh.some(f => (p && TM.normPhone(f.phone) === p) || (w && siteKey(f.website) === w))) { l.sent = true; l.crm = 'duplicate'; dupes++; }
        else fresh.push(l);
      });
      if (fresh.length) {
        // one lead per phone number: a number added by someone else a moment ago is skipped, not an error
        const r = await sb('/rest/v1/leads?on_conflict=phone_key', {
          method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
          body: JSON.stringify(fresh.map(TM.toCrmRow))
        });
        if (r.ok) {
          const made = await r.json();
          const madeKeys = new Set((made || []).map(m => TM.normPhone(m.phone) || siteKey(m.website)));
          const srcOf = new Map(fresh.map(l => [TM.normPhone(l.phone), l.source || 'Google Maps']));
          let added = 0;
          fresh.forEach(l => { l.sent = true; const k = TM.normPhone(l.phone) || siteKey(l.website); if (!k || madeKeys.has(k)) { l.crm = 'added'; added++; } else { l.crm = 'duplicate'; dupes++; } });
          sent += added;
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
  const retry = opts && opts.retryNotFound;
  const tree = 'business_name.not.is.null,or(do_not_call.is.null,do_not_call.is.false),status.neq.Lost,or(notes.is.null,notes.not.ilike."*Maps:*http*")' +
    (retry ? '' : ',or(notes.is.null,notes.not.ilike."*[Maps] not found*")');
  const filter = 'and=(' + encodeURIComponent(tree) + ')';
  let total, todo;
  try { [total, todo] = await Promise.all([countLeads(''), leadsWhere('id,business_name,location,phone,whatsapp', filter, MAX_RUN)]); }
  catch (e) { return { error: e.message }; }
  return {
    total,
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
  const all = opts && opts.all;
  const filter = 'website=neq.' + (all ? '' : '&site_checked_at=is.null');
  let total, todo;
  try { [total, todo] = await Promise.all([countLeads('website=neq.'), leadsWhere('id,business_name,website,lead_score', filter, MAX_RUN)]); }
  catch (e) { return { error: e.message }; }
  todo = todo.filter(l => String(l.website || '').trim());
  return { total, queue: todo.map(l => ({ id: l.id, name: l.business_name, website: l.website, lead_score: l.lead_score })) };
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

const NO_SITE_TREE = 'or(website.is.null,website_status.eq."No Website",website_status.eq."Social Only")';
const noSite = extra => 'and=(' + encodeURIComponent(NO_SITE_TREE + (extra ? ',' + extra : '')) + ')';
const SLIM_COLS = 'id,business_name,phone,whatsapp,location,notes,website,website_status,lead_score,site_search';
const slimLead = l => ({ id: l.id, business_name: l.business_name, phone: l.phone, whatsapp: l.whatsapp, location: l.location, notes: l.notes || '', website: l.website, website_status: l.website_status, lead_score: l.lead_score, site_search: l.site_search || '' });
async function actorName() { const s = await getSession(); return (s && s.user && s.user.email || 'extension').split('@')[0]; }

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
  let counts, todo = [];
  try {
    const [total, unchecked, autoNone, maybe, none] = await Promise.all([
      countLeads(noSite()), countLeads(noSite('site_search.is.null')), countLeads(noSite('site_search.eq.none-auto')),
      countLeads(noSite('site_search.like.maybe:*')), countLeads(noSite('site_search.eq.none'))]);
    counts = { total, unchecked, autoNone, maybe, none };
    const want = opts.again ? 'or(site_search.is.null,site_search.eq.none-auto)' : 'site_search.is.null';
    if (opts.start) todo = await leadsWhere(SLIM_COLS, noSite(want), MAX_RUN);
  } catch (e) { return { error: e.message }; }
  const todoCount = opts.again ? counts.unchecked + counts.autoNone : counts.unchecked;
  if (opts.start && todo.length) {
    await fSet({ running: true, paused: false, queue: todo.map(slimLead), idx: 0, found: 0, none: 0, last: '', finished: null, message: 'Looking for websitesâ€¦' });
    runFind();
  }
  return Object.assign(counts, { todo: todoCount });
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
    // leads the automatic finder already tried come first ("maybe", then "found nothing"), then ones not checked at all
    let q = [];
    try {
      for (const want of ['site_search.like.maybe:*', 'site_search.eq.none-auto', 'site_search.is.null']) {
        if (q.length >= MAX_RUN) break;
        q = q.concat(await leadsWhere(SLIM_COLS, noSite(want), MAX_RUN - q.length));
      }
    } catch (e) { return { error: e.message }; }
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
