/* Popup: controls the batch job, shows progress, sends leads to the CRM. */
const $ = s => document.querySelector(s);
const S = chrome.storage.local;
const isMaps = u => /^https:\/\/www\.google\.(com|co\.za)\/maps/.test(u || '');
const isFb = u => /^https:\/\/(www|web|m)\.facebook\.com\//.test(u || '');
const searchUrl = q => 'https://www.google.com/maps/search/' + encodeURIComponent(q);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function msg(el, text, kind) { el.textContent = text || ''; el.className = 'msg' + (kind ? ' ' + kind : ''); }
async function activeTab() { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t; }
async function state() { return (await S.get(TM.STATE_KEY))[TM.STATE_KEY] || {}; }
async function setState(patch) { const s = Object.assign(await state(), patch); await S.set({ [TM.STATE_KEY]: s }); return s; }
async function poke(tabId) { try { await chrome.tabs.sendMessage(tabId, { cmd: 'tick' }); } catch (e) {} }

/* ---------- render ---------- */
async function render() {
  const d = await S.get([TM.LEADS_KEY, TM.STATE_KEY, TM.STATS_KEY, 'tm_send']);
  const leads = d[TM.LEADS_KEY] || [];
  const st = d[TM.STATE_KEY] || {};
  const stats = d[TM.STATS_KEY] || {};
  const send = d.tm_send || {};

  const skipped = ['skip_website', 'skip_nophone', 'skip_duplicate', 'skip_closed', 'alreadySeen', 'failed'].reduce((a, k) => a + (stats[k] || 0), 0);
  $('#st-total').textContent = leads.length;
  $('#st-unsent').textContent = leads.filter(l => !l.sent).length;
  $('#st-checked').textContent = stats.checked || 0;
  $('#st-skipped').textContent = skipped;

  $('#skips').textContent = (stats.checked || stats.alreadySeen)
    ? 'Kept ' + (stats.kept || 0) + ' · has website ' + (stats.skip_website || 0) + ' · no phone ' + (stats.skip_nophone || 0) +
      ' · duplicate ' + (stats.skip_duplicate || 0) + ' · seen before ' + (stats.alreadySeen || 0) + (stats.failed ? ' · couldn\'t read ' + stats.failed : '')
    : '';

  const qn = st.queue && st.queue.length;
  let line = st.message || 'Ready.';
  if ((st.running || st.paused) && qn) line = 'Search ' + ((st.idx || 0) + 1) + ' of ' + qn + (qn > 20 ? ' (' + timeLeft(st) + ' left)' : '') + ' — ' + line;
  msg($('#job'), line, st.paused ? 'err' : (st.finished && !st.running ? 'ok' : ''));
  $('#bar').style.width = st.total ? Math.round(100 * (st.current || 0) / st.total) + '%' : '0';

  $('#start').classList.toggle('hidden', !!st.running || !!st.paused);
  $('#pause').classList.toggle('hidden', !st.running);
  $('#resume').classList.toggle('hidden', !st.paused);
  $('#stop').classList.toggle('hidden', !st.running && !st.paused);

  msg($('#send-msg'), send.message || '', /Error/.test(send.message || '') ? 'err' : (/Done/.test(send.message || '') ? 'ok' : ''));
  $('#send').disabled = !!send.running;

  $('#list').innerHTML = leads.slice(0, 60).map(l => {
    const score = TM.leadScore(l);
    return '<li><div><div class="n">' + esc(l.name) + '</div><div class="m">' + esc(l.phone) + ' · ' + esc(l.category || '') + ' · ' + esc(l.area || '') + '</div></div>' +
      '<span class="pill ' + (l.sent ? 'sent' : (score === 'Hot' ? 'hot' : '')) + '">' + (l.sent ? (l.crm === 'duplicate' ? 'in CRM' : 'sent') : score) + '</span></li>';
  }).join('') + (leads.length > 60 ? '<li class="m">…and ' + (leads.length - 60) + ' more</li>' : '');
}

/* ---------- batch controls ---------- */
/* ---------- whole-SA picker ---------- */
const picked = new Set();
const MIN_PER_SEARCH = 2; // rough average: scroll the list + read up to 120 businesses

function industries() {
  return $('#sa-ind').value.split(/[\n,]/).map(s => s.trim()).filter(Boolean)
    .filter((v, i, a) => a.findIndex(x => x.toLowerCase() === v.toLowerCase()) === i);
}
function fmtDuration(min) {
  if (min < 90) return Math.max(1, Math.round(min)) + ' min';
  const h = min / 60;
  if (h < 36) return Math.round(h) + ' hours';
  return (h / 24).toFixed(h / 24 < 10 ? 1 : 0) + ' days';
}
function timeLeft(st) {
  const done = st.idx || 0, left = (st.queue || []).length - done;
  const per = done >= 3 && st.started ? (Date.now() - st.started) / 60000 / done : MIN_PER_SEARCH;
  return fmtDuration(left * Math.min(Math.max(per, 0.3), 10));
}

function buildQueue() {
  const places = SA.all.filter(p => picked.has(p.id));
  const inds = industries();
  if (places.length) {
    if (!inds.length) return { error: 'Type at least one industry (e.g. plumbers).' };
    if ($('#sa-random').checked) for (let i = places.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [places[i], places[j]] = [places[j], places[i]]; }
    const queue = [];
    places.forEach(p => inds.forEach(ind => queue.push(ind + ' in ' + p.id)));
    return { queue };
  }
  return { queue: $('#queue').value.split('\n').map(s => s.trim()).filter(Boolean) };
}

function summary() {
  const n = picked.size, inds = industries().length;
  const el = $('#sa-sum');
  if (!n) { el.textContent = 'No towns ticked.'; return; }
  const searches = n * Math.max(inds, 1);
  el.textContent = n + ' place' + (n === 1 ? '' : 's') + (inds ? ' × ' + inds + ' industr' + (inds === 1 ? 'y' : 'ies') + ' = ' + searches.toLocaleString() + ' searches · about ' + fmtDuration(searches * MIN_PER_SEARCH) : ' — now type an industry');
}

function cb(ids) {
  const on = ids.filter(id => picked.has(id)).length;
  return { checked: on > 0 && on === ids.length, indeterminate: on > 0 && on < ids.length, on };
}
function placeLabel(p) {
  return '<label class="pl' + (p.kind === 'bigtown' ? ' big' : '') + '" data-name="' + esc(p.name.toLowerCase()) + '"><input type="checkbox" data-id="' + esc(p.id) + '"' + (picked.has(p.id) ? ' checked' : '') + '>' + esc(p.name) + '</label>';
}
function renderPlaces() {
  const openNow = new Set([...document.querySelectorAll('#sa-places details[open]')].map(d => d.dataset.key));
  $('#sa-places').innerHTML = SA.provinces.map(pv => {
    const pIds = [].concat(...pv.metros.map(m => m.places.map(p => p.id)), pv.towns.map(t => t.id));
    const s = cb(pIds);
    return '<details data-key="' + esc(pv.name) + '"' + (openNow.has(pv.name) ? ' open' : '') + '><summary><input type="checkbox" data-group="' + esc(pIds.join('|')) + '"' + (s.checked ? ' checked' : '') + (s.indeterminate ? ' data-ind="1"' : '') + '>' + esc(pv.name) + '<span class="cnt">' + s.on + '/' + pIds.length + '</span></summary>' +
      pv.metros.map(m => {
        const ids = m.places.map(p => p.id), ms = cb(ids), key = pv.name + '/' + m.name;
        return '<details class="grp" data-key="' + esc(key) + '"' + (openNow.has(key) ? ' open' : '') + '><summary><input type="checkbox" data-group="' + esc(ids.join('|')) + '"' + (ms.checked ? ' checked' : '') + (ms.indeterminate ? ' data-ind="1"' : '') + '>' + esc(m.name) + ' — suburbs<span class="cnt">' + ms.on + '/' + ids.length + '</span></summary>' +
          '<div class="opts">' + m.places.map(placeLabel).join('') + '</div></details>';
      }).join('') +
      (pv.metros.length ? '<div class="sub">Towns</div>' : '') +
      '<div class="opts">' + pv.towns.map(placeLabel).join('') + '</div></details>';
  }).join('');
  document.querySelectorAll('#sa-places [data-ind]').forEach(i => { i.indeterminate = true; });
  applyFilter();
  summary();
}
function applyFilter() {
  const q = $('#sa-filter').value.trim().toLowerCase();
  document.querySelectorAll('#sa-places label.pl').forEach(l => l.classList.toggle('hidden', !!q && !l.dataset.name.includes(q)));
  if (q) document.querySelectorAll('#sa-places details').forEach(d => {
    const any = d.querySelector('label.pl:not(.hidden)');
    d.classList.toggle('hidden', !any);
    d.open = !!any;
  });
  else document.querySelectorAll('#sa-places details.hidden').forEach(d => d.classList.remove('hidden'));
}
async function saveSettings() {
  await S.set({ tm_settings: {
    queue: $('#queue').value, max: $('#max').value, speed: $('#speed').value, mode: $('#mode').value,
    nows: $('#nows').checked, v27: true, autosend: $('#autosend').checked,
    ind: $('#sa-ind').value, random: $('#sa-random').checked, places: [...picked]
  } });
}

$('#sa-places').addEventListener('click', e => {
  // ticking the box in a <summary> shouldn't also open/close the group
  if (e.target.matches('summary input[type=checkbox]')) e.stopPropagation();
});
$('#sa-places').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.id) { t.checked ? picked.add(t.dataset.id) : picked.delete(t.dataset.id); }
  else if (t.dataset.group) {
    const q = $('#sa-filter').value.trim().toLowerCase();
    t.dataset.group.split('|').forEach(id => {
      const p = SA.all.find(x => x.id === id);
      if (q && p && !p.name.toLowerCase().includes(q)) return; // with a filter, only the towns you can see
      t.checked ? picked.add(id) : picked.delete(id);
    });
  }
  renderPlaces();
  saveSettings();
});
document.querySelectorAll('[data-quick]').forEach(b => b.onclick = () => {
  const k = b.dataset.quick;
  picked.clear();
  SA.all.forEach(p => {
    if (k === 'all' || (k === 'metros' && p.kind === 'suburb') || (k === 'big' && (p.kind === 'suburb' || p.kind === 'bigtown'))) picked.add(p.id);
  });
  renderPlaces();
  saveSettings();
});
$('#sa-filter').oninput = applyFilter;
$('#sa-ind').oninput = () => { summary(); saveSettings(); };
['#nows', '#autosend', '#sa-random', '#speed', '#mode', '#max'].forEach(id => $(id).addEventListener('change', saveSettings));
$('#bigwin').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?big=1') });

/* The Maps tab to work in: the active one if it's Maps, else any Maps tab (this window first). */
async function mapsTab(requireActive) {
  const act = await activeTab();
  if (act && isMaps(act.url)) return act;
  if (requireActive) return act;
  const pats = ['https://www.google.com/maps/*', 'https://www.google.co.za/maps/*'];
  const [here] = await chrome.tabs.query({ currentWindow: true, url: pats });
  if (here) return here;
  const [any] = await chrome.tabs.query({ url: pats });
  return any || null;
}

$('#start').onclick = async () => {
  if ((await eState()).running) return msg($('#job'), '"Fill in CRM leads" is running. Pause it first.', 'err');
  const built = buildQueue();
  if (built.error) return msg($('#job'), built.error, 'err');
  const queue = built.queue;
  if ($('#autosend').checked) {
    const who = await chrome.runtime.sendMessage({ cmd: 'session' });
    if (!who || !who.email) return msg($('#job'), 'Sign in to the CRM at the bottom first (or untick "Send to the CRM automatically").', 'err');
  }
  let tab = await mapsTab(!queue.length);
  if (!queue.length && (!tab || !isMaps(tab.url))) return msg($('#job'), 'Tick some towns and type an industry, or open a Google Maps search first.', 'err');
  if (!tab) tab = await chrome.tabs.create({ url: searchUrl(queue[0]), active: true });
  await S.set({ [TM.STATS_KEY]: {} });
  await setState({
    running: true, paused: false, finished: null, queue, idx: 0, onPage: true, tabId: tab.id,
    maxPerSearch: Math.max(5, Math.min(200, parseInt($('#max').value, 10) || 120)),
    speed: $('#speed').value, mode: $('#mode').value, onlyNoWebsite: $('#nows').checked, autoSend: $('#autosend').checked,
    blockedAt: null, retried: false,
    started: Date.now(), current: 0, total: 0, message: 'Starting…'
  });
  await saveSettings();
  if (queue.length) await chrome.tabs.update(tab.id, { url: searchUrl(queue[0]), active: true });
  else await poke(tab.id);
  render();
};

$('#pause').onclick = async () => { await setState({ running: false, paused: true, message: 'Paused' }); render(); };
$('#stop').onclick = async () => { await setState({ running: false, paused: false, message: 'Stopped' }); render(); };
$('#resume').onclick = async () => {
  const st = await state();
  let tab = null;
  try { tab = st.tabId ? await chrome.tabs.get(st.tabId) : null; } catch (e) {}
  if (!tab) tab = await mapsTab(false);
  if (!tab) tab = await chrome.tabs.create({ url: 'https://www.google.com/maps', active: true });
  await setState({ running: true, paused: false, blockedAt: null, retried: false, onPage: isMaps(tab.url), tabId: tab.id, message: 'Resuming…' });
  if (isMaps(tab.url)) await poke(tab.id);
  else if (st.queue && st.queue.length) await chrome.tabs.update(tab.id, { url: searchUrl(st.queue[st.idx || 0]) });
  render();
};

/* ---------- collected leads ---------- */
$('#send').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ cmd: 'session' });
  if (!r || !r.email) return msg($('#send-msg'), 'Sign in to the CRM below first.', 'err');
  await chrome.runtime.sendMessage({ cmd: 'send' });
};

$('#csv').onclick = async () => {
  const leads = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
  if (!leads.length) return;
  const cols = ['business_name', 'phone', 'whatsapp', 'industry', 'location', 'website', 'website_status', 'lead_score', 'notes'];
  const rows = leads.map(TM.toCrmRow);
  const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => TM.csvEscape(r[c])).join(','))).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'techmanic-leads-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
};

$('#json').onclick = async () => {
  const leads = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
  await navigator.clipboard.writeText(JSON.stringify(leads.filter(l => !l.sent).map(TM.toCrmRow), null, 1));
  msg($('#send-msg'), 'Copied — paste it into the CRM: Leads → Import', 'ok');
};

$('#clear-sent').onclick = async () => {
  const leads = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
  await S.set({ [TM.LEADS_KEY]: leads.filter(l => !l.sent) });
  render();
};
$('#clear-all').onclick = async () => {
  if (!confirm('Clear all collected leads AND the list of businesses already checked?')) return;
  await S.remove([TM.LEADS_KEY, TM.SEEN_KEY, TM.STATS_KEY, 'tm_send']);
  render();
};

/* ---------- CRM sign-in ---------- */
async function renderAuth() {
  const r = await chrome.runtime.sendMessage({ cmd: 'session' });
  const email = r && r.email;
  $('#signed-in').classList.toggle('hidden', !email);
  $('#signin-form').classList.toggle('hidden', !!email);
  $('#signed-email').textContent = email ? 'Signed in as ' + email : '';
  $('#who').textContent = email || 'not signed in';
}
$('#signin').onclick = async () => {
  const email = $('#email').value.trim(), password = $('#password').value;
  if (!email || !password) return msg($('#auth-msg'), 'Enter email and password', 'err');
  msg($('#auth-msg'), 'Signing in…');
  const r = await chrome.runtime.sendMessage({ cmd: 'signIn', email, password });
  $('#password').value = '';
  if (r && r.ok) { msg($('#auth-msg'), ''); renderAuth(); } else msg($('#auth-msg'), (r && r.error) || 'Sign-in failed', 'err');
};
$('#signout').onclick = async () => { await chrome.runtime.sendMessage({ cmd: 'signOut' }); renderAuth(); };

/* ---------- Facebook page helper ---------- */
function readFacebookPage() {
  const text = document.body.innerText || '';
  const name = ((document.querySelector('h1') || {}).innerText || document.title.replace(/\s*[|\-]\s*Facebook.*$/i, '')).trim();
  const phones = text.match(/(?:\+27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}/g) || [];
  const external = [...document.querySelectorAll('a[href*="l.facebook.com/l.php"]')]
    .map(a => { try { return decodeURIComponent(new URL(a.href).searchParams.get('u') || ''); } catch (e) { return ''; } })
    .filter(u => u && !/facebook\.com|instagram\.com|wa\.me|whatsapp|messenger/i.test(u));
  const cat = (text.match(/(?:Page|Profile)\s*·\s*([^\n]+)/) || [])[1] || '';
  return { name, phone: phones[0] || '', website: external[0] || '', category: cat.trim(), url: location.href.split('?')[0] };
}

$('#fb-read').onclick = async () => {
  const tab = await activeTab();
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readFacebookPage });
    const p = res && res.result;
    if (!p || !p.name) return msg($('#fb-msg'), 'Could not read this page.', 'err');
    $('#fb-name').value = p.name; $('#fb-phone').value = p.phone; $('#fb-cat').value = p.category;
    $('#fb-web').value = p.website; $('#fb-form').dataset.url = p.url;
    $('#fb-form').classList.remove('hidden');
    msg($('#fb-msg'), p.phone ? 'Check the details, then save.' : 'No phone found — open the page\'s About tab and read again.', p.phone ? '' : 'err');
  } catch (e) { msg($('#fb-msg'), 'Could not read this page: ' + e.message, 'err'); }
};

$('#fb-save').onclick = async () => {
  const phone = TM.normPhone($('#fb-phone').value);
  const name = $('#fb-name').value.trim();
  if (!name || !phone) return msg($('#fb-msg'), 'Name and phone are needed.', 'err');
  const leads = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
  if (leads.some(l => TM.normPhone(l.phone) === phone)) return msg($('#fb-msg'), 'Already in your list.', 'err');
  const url = $('#fb-form').dataset.url || '';
  leads.unshift({
    key: 'fb:' + url, name, phone, category: $('#fb-cat').value.trim(), area: $('#fb-area').value.trim(),
    website: $('#fb-web').value.trim() || url, maps_url: '', address: '', search: 'Facebook: ' + url,
    found_at: new Date().toISOString(), sent: false, source: 'Facebook'
  });
  await S.set({ [TM.LEADS_KEY]: leads });
  msg($('#fb-msg'), 'Saved ✓', 'ok');
  render();
};

/* ---------- fill in CRM leads ---------- */
async function eState() { return (await S.get('tm_enrich')).tm_enrich || {}; }
async function eSet(patch) { const s = Object.assign(await eState(), patch, { updated: Date.now() }); await S.set({ tm_enrich: s }); return s; }
async function ePoke(tabId) { try { await chrome.tabs.sendMessage(tabId, { cmd: 'enrichTick' }); } catch (e) {} }

async function renderEnrich() {
  const e = await eState();
  const n = (e.queue || []).length, i = e.idx || 0, c = e.counts || {};
  let line = e.message || 'Ready.';
  if ((e.running || e.paused) && n) line = 'Lead ' + Math.min(i + 1, n) + ' of ' + n + ' · ' + line;
  msg($('#en-job'), line, e.paused ? 'err' : (e.finished && !e.running ? 'ok' : ''));
  $('#en-bar').style.width = n ? Math.round(100 * i / n) + '%' : '0';
  $('#en-counts').textContent = (c.filled || c.notFound || c.failed)
    ? 'Filled in ' + (c.filled || 0) + ' · not found ' + (c.notFound || 0) + (c.failed ? ' · save failed ' + c.failed : '') + (e.last ? ' · last: ' + e.last : '')
    : '';
  $('#en-start').classList.toggle('hidden', !!e.running || !!e.paused);
  $('#en-pause').classList.toggle('hidden', !e.running);
  $('#en-resume').classList.toggle('hidden', !e.paused);
  $('#en-stop').classList.toggle('hidden', !e.running && !e.paused);
}

$('#en-start').onclick = async () => {
  const st = await state();
  if (st.running) return msg($('#en-job'), 'A Maps batch is running. Pause it first.', 'err');
  let tab = await activeTab();
  if (!isMaps(tab.url)) {
    // e.g. the popup was opened in its own tab: use a Maps tab in this window
    const [m] = await chrome.tabs.query({ currentWindow: true, url: ['https://www.google.com/maps/*', 'https://www.google.co.za/maps/*'] });
    if (m) tab = m;
  }
  if (!isMaps(tab.url)) return msg($('#en-job'), 'Open a Google Maps tab first (google.com/maps), then press this again.', 'err');
  msg($('#en-job'), 'Reading your CRM leads…');
  const r = await chrome.runtime.sendMessage({ cmd: 'enrichLoad', retryNotFound: $('#en-retry').checked });
  if (!r || r.error) return msg($('#en-job'), (r && r.error) || 'Could not read the CRM', 'err');
  const queue = r.queue.slice(0, parseInt($('#en-max').value, 10));
  if (!queue.length) return msg($('#en-job'), 'All ' + r.total + ' CRM leads already have Maps details ✓', 'ok');
  await eSet({ running: true, paused: false, finished: null, queue, idx: 0, onPage: false, tabId: tab.id, speed: $('#en-speed').value, counts: {}, last: '', message: 'Starting: ' + queue.length + ' of ' + r.total + ' leads need details' });
  await ePoke(tab.id);
  renderEnrich();
};
$('#en-pause').onclick = async () => { await eSet({ running: false, paused: true, message: 'Paused' }); renderEnrich(); };
$('#en-stop').onclick = async () => { await eSet({ running: false, paused: false, message: 'Stopped' }); renderEnrich(); };
$('#en-resume').onclick = async () => {
  const e = await eState();
  let tab = null;
  try { tab = e.tabId ? await chrome.tabs.get(e.tabId) : null; } catch (x) {}
  if (!tab || !isMaps(tab.url)) tab = await activeTab();
  if (!isMaps(tab.url)) return msg($('#en-job'), 'Open a Google Maps tab, then press Resume.', 'err');
  await eSet({ running: true, paused: false, onPage: false, tabId: tab.id, message: 'Resuming…' });
  await ePoke(tab.id);
  renderEnrich();
};

/* ---------- review websites ---------- */
async function rvState() { return (await S.get('tm_review')).tm_review || {}; }
async function rvSet(p) { const s = Object.assign(await rvState(), p, { updated: Date.now() }); await S.set({ tm_review: s }); return s; }
async function renderReview() {
  const r = await rvState();
  const n = (r.queue || []).length, i = Math.min(r.idx || 0, n), c = r.counts || {};
  let line = r.message || 'Ready.';
  if ((r.running || r.paused) && n) line = 'Site ' + Math.min(i + 1, n) + ' of ' + n + ' · ' + line;
  msg($('#rv-job'), line, r.paused ? 'err' : (r.finished && !r.running ? 'ok' : ''));
  $('#rv-bar').style.width = n ? Math.round(100 * i / n) + '%' : '0';
  const parts = ['Good', 'Needs work', 'Poor', 'Broken', 'Listing only', 'Social only', 'failed'].filter(k => c[k]).map(k => k + ' ' + c[k]);
  $('#rv-counts').textContent = parts.length ? parts.join(' · ') + (r.last ? ' · last: ' + r.last : '') : '';
  $('#rv-start').classList.toggle('hidden', !!r.running || !!r.paused);
  $('#rv-pause').classList.toggle('hidden', !r.running);
  $('#rv-resume').classList.toggle('hidden', !r.paused);
  $('#rv-stop').classList.toggle('hidden', !r.running && !r.paused);
}
$('#rv-start').onclick = async () => {
  msg($('#rv-job'), 'Reading your CRM leads…');
  const r = await chrome.runtime.sendMessage({ cmd: 'reviewLoad', all: $('#rv-which').value === 'all' });
  if (!r || r.error) return msg($('#rv-job'), (r && r.error) || 'Could not read the CRM', 'err');
  const queue = r.queue.slice(0, parseInt($('#rv-max').value, 10));
  if (!queue.length) return msg($('#rv-job'), 'All ' + r.total + ' websites in the CRM are already reviewed ✓ (choose "All again" to redo them)', 'ok');
  await rvSet({ running: true, paused: false, finished: null, queue, idx: 0, counts: {}, last: '', message: 'Starting: ' + queue.length + ' of ' + r.total + ' websites' });
  await chrome.runtime.sendMessage({ cmd: 'reviewKick' });
  renderReview();
};
$('#rv-pause').onclick = async () => { await rvSet({ running: false, paused: true, message: 'Paused' }); renderReview(); };
$('#rv-stop').onclick = async () => { await rvSet({ running: false, paused: false, message: 'Stopped' }); renderReview(); };
$('#rv-resume').onclick = async () => { await rvSet({ running: true, paused: false, message: 'Resuming…' }); await chrome.runtime.sendMessage({ cmd: 'reviewKick' }); renderReview(); };
$('#rv-auto').onchange = () => S.set({ tm_auto_review: $('#rv-auto').checked });

/* ---------- Find missing websites ---------- */
async function fdCounts() {
  const r = await chrome.runtime.sendMessage({ cmd: 'findLoad' });
  if (!r || r.error) return msg($('#fd-counts'), (r && r.error) || 'Could not read the CRM', 'err');
  $('#fd-counts').textContent = r.total + ' leads show no website · ' + r.unchecked + ' not searched yet · ' + (r.maybe || 0) + ' maybe (confirm in hunt) · ' + r.autoNone + ' auto-search found nothing · ' + r.none + ' checked on Google: none';
}
async function renderFind() {
  const d = await S.get(['tm_find', 'tm_hunt']);
  const f = d.tm_find || {}, h = d.tm_hunt || {};
  const n = (f.queue || []).length, i = Math.min(f.idx || 0, n);
  let line = f.message || 'Ready.';
  if ((f.running || f.paused) && n) line = 'Lead ' + Math.min(i + 1, n) + ' of ' + n + ' · found ' + (f.found || 0) + ' · ' + line;
  else if (f.finished && f.last) line += ' Last: ' + f.last;
  msg($('#fd-job'), line, f.paused ? 'err' : (f.finished && !f.running ? 'ok' : ''));
  $('#fd-bar').style.width = n ? Math.round(100 * i / n) + '%' : '0';
  $('#fd-start').classList.toggle('hidden', !!f.running || !!f.paused);
  $('#fd-pause').classList.toggle('hidden', !f.running);
  $('#fd-resume').classList.toggle('hidden', !f.paused);
  const canResume = !h.active && h.queue && h.idx < h.queue.length;
  $('#hn-resume').classList.toggle('hidden', !canResume);
  msg($('#hn-job'), h.message ? h.message + (h.queue ? ' · found ' + (h.found || 0) + ', none ' + (h.none || 0) : '') : '');
}
$('#fd-start').onclick = async () => {
  msg($('#fd-job'), 'Reading your CRM leads…');
  const r = await chrome.runtime.sendMessage({ cmd: 'findLoad', start: true, again: $('#fd-again').checked });
  if (!r || r.error) return msg($('#fd-job'), (r && r.error) || 'Could not read the CRM', 'err');
  if (!r.todo) return msg($('#fd-job'), 'Nothing left to search automatically ✓ Use Website hunt for the rest.', 'ok');
  renderFind();
};
$('#fd-pause').onclick = async () => { const f = (await S.get('tm_find')).tm_find || {}; await S.set({ tm_find: Object.assign(f, { running: false, paused: true, message: 'Paused' }) }); renderFind(); };
$('#fd-resume').onclick = async () => { const f = (await S.get('tm_find')).tm_find || {}; await S.set({ tm_find: Object.assign(f, { running: true, paused: false, message: 'Resuming…' }) }); await chrome.runtime.sendMessage({ cmd: 'findKick' }); renderFind(); };
async function hunt(resume) {
  msg($('#hn-job'), 'Opening Google…');
  const r = await chrome.runtime.sendMessage({ cmd: 'huntStart', resume });
  if (!r || r.error) return msg($('#hn-job'), (r && r.error) || 'Could not start', 'err');
  msg($('#hn-job'), 'Lead ' + (r.idx + 1) + ' of ' + r.total + ': look at the Google tab.', 'ok');
}
$('#fd-auto').onchange = () => S.set({ tm_auto_find: $('#fd-auto').checked });
S.get('tm_auto_find').then(d => { $('#fd-auto').checked = d.tm_auto_find !== false; });
$('#hn-start').onclick = () => hunt(false);
$('#hn-resume').onclick = () => hunt(true);

/* ---------- start-up ---------- */
(async () => {
  const saved = (await S.get('tm_settings')).tm_settings;
  if (saved) {
    $('#queue').value = saved.queue || ''; $('#max').value = saved.max || 120; $('#speed').value = saved.speed || 'normal'; $('#mode').value = saved.mode || 'fast';
    // 2.7: everyone is collected now (websites get reviewed), so untick "only without a website" once
    if (saved.nows === true && !saved.v27) { saved.nows = false; saved.v27 = true; await S.set({ tm_settings: saved }); await setState({ onlyNoWebsite: false }); }
    $('#nows').checked = saved.nows === true; $('#autosend').checked = saved.autosend !== false;
    $('#sa-ind').value = saved.ind || ''; $('#sa-random').checked = !!saved.random;
    (saved.places || []).forEach(id => picked.add(id));
  }
  if (new URLSearchParams(location.search).get('big')) document.body.classList.add('big');
  renderPlaces();
  const tab = await activeTab();
  if (tab && isFb(tab.url)) $('#fb').classList.remove('hidden');
  $('#rv-auto').checked = (await S.get('tm_auto_review')).tm_auto_review !== false;
  render();
  renderEnrich();
  renderReview();
  renderFind();
  fdCounts().catch(() => {});
  renderAuth();
})();
chrome.storage.onChanged.addListener(() => { render(); renderEnrich(); renderReview(); renderFind(); });
