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
  if (st.running && qn) line = 'Search ' + ((st.idx || 0) + 1) + ' of ' + qn + ' — ' + line;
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
$('#gen').onclick = () => {
  const inds = $('#gen-ind').value.split(',').map(s => s.trim()).filter(Boolean);
  const areas = $('#gen-area').value.split(',').map(s => s.trim()).filter(Boolean);
  if (!inds.length || !areas.length) return msg($('#job'), 'Type at least one industry and one area', 'err');
  const lines = [];
  inds.forEach(i => areas.forEach(a => lines.push(i + ' in ' + a)));
  const existing = $('#queue').value.trim();
  $('#queue').value = (existing ? existing + '\n' : '') + lines.join('\n');
  msg($('#job'), lines.length + ' searches added');
};

$('#start').onclick = async () => {
  const queue = $('#queue').value.split('\n').map(s => s.trim()).filter(Boolean);
  const tab = await activeTab();
  if (!queue.length && !isMaps(tab.url)) return msg($('#job'), 'Open a Google Maps search first, or type searches above.', 'err');
  await S.set({ [TM.STATS_KEY]: {} });
  await setState({
    running: true, paused: false, finished: null, queue, idx: 0, onPage: true, tabId: tab.id,
    maxPerSearch: Math.max(5, Math.min(200, parseInt($('#max').value, 10) || 120)),
    speed: $('#speed').value, mode: $('#mode').value, onlyNoWebsite: $('#nows').checked,
    started: Date.now(), current: 0, total: 0, message: 'Starting…'
  });
  await S.set({ tm_settings: { queue: $('#queue').value, max: $('#max').value, speed: $('#speed').value, mode: $('#mode').value, nows: $('#nows').checked } });
  if (queue.length) await chrome.tabs.update(tab.id, { url: searchUrl(queue[0]) });
  else await poke(tab.id);
  render();
};

$('#pause').onclick = async () => { await setState({ running: false, paused: true, message: 'Paused' }); render(); };
$('#stop').onclick = async () => { await setState({ running: false, paused: false, message: 'Stopped' }); render(); };
$('#resume').onclick = async () => {
  const st = await state();
  let tab = null;
  try { tab = st.tabId ? await chrome.tabs.get(st.tabId) : null; } catch (e) {}
  if (!tab) tab = await activeTab();
  await setState({ running: true, paused: false, onPage: isMaps(tab.url), tabId: tab.id, message: 'Resuming…' });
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

/* ---------- start-up ---------- */
(async () => {
  const saved = (await S.get('tm_settings')).tm_settings;
  if (saved) { $('#queue').value = saved.queue || ''; $('#max').value = saved.max || 120; $('#speed').value = saved.speed || 'normal'; $('#mode').value = saved.mode || 'fast'; $('#nows').checked = saved.nows !== false; }
  const tab = await activeTab();
  if (tab && isFb(tab.url)) $('#fb').classList.remove('hidden');
  render();
  renderAuth();
})();
chrome.storage.onChanged.addListener(render);
