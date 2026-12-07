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
async function sendToCrm() {
  if (sending) return;
  sending = true;
  try {
    const s = await getSession();
    if (!s) { await setSend({ running: false, message: 'Sign in first' }); return; }
    await setSend({ running: true, message: 'Checking the CRM for numbers you already have…', sent: 0, dupes: 0, failed: 0 });

    // Numbers already in the CRM
    const have = new Set();
    let from = 0;
    while (true) {
      const r = await sb('/rest/v1/leads?select=phone,whatsapp', { headers: { Range: from + '-' + (from + 999) } });
      if (!r.ok) throw new Error('Could not read CRM leads (' + r.status + ')');
      const rows = await r.json();
      rows.forEach(x => { const a = TM.normPhone(x.phone), b = TM.normPhone(x.whatsapp); if (a) have.add(a); if (b) have.add(b); });
      if (rows.length < 1000) break;
      from += 1000;
    }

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
    await setSend({ running: false, message: 'Done: ' + sent + ' added, ' + dupes + ' already in CRM' + (failed ? ', ' + failed + ' failed' : ''), sent, dupes, failed });
  } catch (e) {
    await setSend({ running: false, message: 'Error: ' + e.message });
  } finally {
    sending = false;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg && msg.cmd) {
      case 'whoami': return { tabId: sender.tab ? sender.tab.id : null };
      case 'signIn': return signIn(msg.email, msg.password);
      case 'signOut': await chrome.storage.local.remove(SESSION_KEY); return { ok: true };
      case 'session': { const s = await getSession(); return { email: s && s.user ? s.user.email : null }; }
      case 'send': sendToCrm(); return { ok: true };
      default: return null;
    }
  })().then(reply, e => reply({ error: e.message }));
  return true; // async reply
});
