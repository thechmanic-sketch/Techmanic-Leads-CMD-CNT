/* Call recordings.
   The phone's own Phone app records the call (Samsung: Phone → ⋮ → Settings → Record calls →
   Auto record calls). After each answered call this finds that recording and links it to the lead.
   The recording stays on the phone; it can also be uploaded to the website for safe keeping.
   Needs app version with Android.findRecording (older apps just show "update the app"). */
'use strict';

const REC_UPLOAD_URL = 'https://techmanic.talenttrade.co.za/rec/upload.php';
const recOn = () => LS.get('dl_rec', false);
const recAutoUpload = () => LS.get('dl_rec_upload', false);
const recNative = () => NATIVE && typeof Android.findRecording === 'function';
let recs = LS.get('dl_recs', []);   // [{key, lead_id, lead_name, phone, call_at, uri, name, size, dur, by, uploaded, server, error}]
const recStore = () => { recs = recs.slice(-500); LS.set('dl_recs', recs); };
const recByKey = k => recs.find(r => r.key === k);
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round((b || 0) / 1024)) + ' KB';
let recPlaying = null;

/* ---------- outcome screen: find and show the recording ---------- */
function recRowEl() {
  let el = $('#o-rec');
  if (!el) {
    el = document.createElement('div');
    el.id = 'o-rec';
    el.className = 'rec-row hidden';
    const anchor = $('#o-redial') || $('#o-dur');
    anchor.parentNode.insertBefore(el, anchor);
  }
  return el;
}

function recRowRender(c, state) {
  const el = recRowEl();
  if (!recOn() || !c || c.noCall || !(c.duration > 0)) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  if (!recNative()) { el.innerHTML = '🎙 Update the app (menu → Check for updates) to link recordings.'; return; }
  if (!Android.recPermission()) { el.innerHTML = '🎙 Allow access to recordings <button class="btn small" id="o-rec-perm">Allow</button>'; $('#o-rec-perm').onclick = () => Android.requestRecPermission(); return; }
  if (state === 'looking') { el.innerHTML = '🎙 Looking for the call recording…'; return; }
  if (!c.rec) { el.innerHTML = '🎙 No recording found. Is auto record on in the Phone app? <button class="btn small" id="o-rec-again">Look again</button>'; $('#o-rec-again').onclick = () => recLookup(c); return; }
  el.innerHTML = '🎙 Recording linked · ' + fmtDur(c.rec.duration || c.duration) + ' · ' + fmtSize(c.rec.size) +
    ' <button class="btn small" id="o-rec-play">' + (recPlaying === c.rec.uri ? '■ Stop' : '▶ Play') + '</button>';
  $('#o-rec-play').onclick = () => Android.playRecording(c.rec.uri);
}

async function recLookup(c) {
  if (!c || !recOn() || !recNative() || c.noCall || !(c.duration > 0) || !Android.recPermission()) { recRowRender(c); return; }
  recRowRender(c, 'looking');
  // the Phone app saves the file a moment after you hang up
  for (let i = 0; i < 8 && call === c; i++) {
    let r = {};
    try { r = JSON.parse(Android.findRecording(c.number, c.start, c.duration)); } catch (e) {}
    if (r.found) { c.rec = r; break; }
    await sleep(1500);
  }
  if (call === c) recRowRender(c);
}

const _recShowOutcome = showOutcome;
showOutcome = function () {
  const c = call;
  _recShowOutcome.apply(this, arguments);
  if (c) recLookup(c);
};

/* ---------- saving: link the recording to the lead ---------- */
const _recSaveOutcome = saveOutcome;
saveOutcome = function () {
  const c = call, o = outcome;
  const r = _recSaveOutcome.apply(this, arguments);
  if (c && o && c.rec && !c.noCall && call !== c) {
    const key = 'r' + Date.now();
    const rec = { key, lead_id: c.lead.id, lead_name: c.lead.business_name, phone: c.number, call_at: new Date(c.start).toISOString(),
      uri: c.rec.uri, name: c.rec.name, size: c.rec.size, dur: c.rec.duration || c.duration, by: me(), uploaded: false };
    recs.push(rec);
    recStore();
    queueOp({ table: 'activities', method: 'POST', row: { lead_id: rec.lead_id, type: 'action',
      detail: me() + ': 🎙 Call recording ' + fmtDur(rec.dur) + ' (' + o + ') saved on the phone: ' + rec.name } });
    if (recAutoUpload()) recUpload(key);
  }
  return r;
};

/* ---------- upload to the website ---------- */
let recUploading = null;
async function recUpload(key, quiet) {
  const rec = recByKey(key);
  if (!rec || rec.uploaded || recUploading) return;
  if (!recNative() || typeof Android.uploadRecording !== 'function') return quiet || toast('Update the app to upload recordings', 'err');
  if (!navigator.onLine) return quiet || toast('No signal: it will upload later', 'err');
  if (!Android.recExists(rec.uri)) { rec.error = 'Not on the phone any more'; recStore(); return quiet || toast('That recording was deleted from the phone', 'err'); }
  await refreshToken();
  if (!session) return;
  recUploading = key;
  rec.error = null;
  if (!quiet) toast('Uploading recording…');
  Android.uploadRecording(key, rec.uri, REC_UPLOAD_URL, session.access_token, JSON.stringify({
    lead_id: rec.lead_id, lead_name: rec.lead_name || '', phone: rec.phone || '', call_at: rec.call_at, by: rec.by || me(), filename: rec.name || 'recording.m4a'
  }));
}

window.onRecUpload = (key, ok, res) => {
  recUploading = null;
  const rec = recByKey(key);
  if (!rec) return;
  if (ok && res && res.file) {
    rec.uploaded = true;
    rec.server = res.file;
    recStore();
    queueOp({ table: 'activities', method: 'POST', row: { lead_id: rec.lead_id, type: 'action',
      detail: me() + ': ⬆ Call recording ' + fmtDur(rec.dur) + ' uploaded for safe keeping [rec:' + res.file + ']' } });
    toast('Recording uploaded ✓');
    recMenuLabels();
    if (typeof profileForget === 'function') profileForget(rec.lead_id);
    setTimeout(() => recUploadPending(true), 500);
  } else {
    rec.error = (res && (res.error || res.message)) || 'Upload failed';
    recStore();
    toast('Upload failed: ' + rec.error, 'err');
  }
};

/* the next one still waiting (auto upload, when the app opens or comes back) */
function recUploadPending(quiet) {
  if (!recAutoUpload() && quiet) return;
  const next = recs.find(r => !r.uploaded && !r.error);
  if (next) recUpload(next.key, quiet);
}

window.onRecPlay = (uri, on, err) => {
  recPlaying = on ? uri : null;
  if (err) toast("Can't play it: " + err, 'err');
  if (call && call.rec) recRowRender(call);
  $$('[data-rec-play]').forEach(b => { b.textContent = b.dataset.recPlay === recPlaying ? '■ Stop' : '▶ Play'; });
};

/* ---------- lead profile: this lead's recordings ---------- */
if (typeof renderHistory === 'function') {
  const _recRenderHistory = renderHistory;
  renderHistory = function (l) {
    _recRenderHistory.apply(this, arguments);
    const mine = recs.filter(r => r.lead_id === l.id).reverse();
    if (!mine.length) return;
    const ul = $('#p-hist');
    ul.insertAdjacentHTML('afterbegin', mine.slice(0, 5).map(r =>
      '<li class="rec-li"><b>🎙 Recording</b> <span class="muted">' + esc(fmtWhen(r.call_at)) + ' · ' + fmtDur(r.dur) + ' · ' + (r.uploaded ? 'uploaded ✓' : 'on this phone') + '</span>' +
      '<div class="rec-btns"><button class="btn small" data-rec-play="' + esc(r.uri) + '">' + (recPlaying === r.uri ? '■ Stop' : '▶ Play') + '</button>' +
      (r.uploaded ? '' : '<button class="btn small" data-rec-up="' + esc(r.key) + '">⬆ Upload</button>') + '</div></li>').join(''));
    ul.querySelectorAll('[data-rec-play]').forEach(b => b.onclick = () => recNative() && Android.playRecording(b.dataset.recPlay));
    ul.querySelectorAll('[data-rec-up]').forEach(b => b.onclick = () => { const r = recByKey(b.dataset.recUp); if (r) r.error = null; recUpload(b.dataset.recUp); });
  };
}

/* ---------- menu: switch on/off ---------- */
function recMenuLabels() {
  const waiting = recs.filter(r => !r.uploaded).length;
  const a = $('#m-rec'), b = $('#m-rec-up');
  if (a) a.textContent = '🎙 Link call recordings: ' + (recOn() ? 'ON' : 'OFF');
  if (b) { b.textContent = '⬆ Upload recordings to website: ' + (recAutoUpload() ? 'ON' : 'OFF') + (waiting ? ' (' + waiting + ' waiting)' : ''); b.classList.toggle('hidden', !recOn()); }
}

(function recMenu() {
  const before = $('#m-update');
  if (!before) return;
  before.insertAdjacentHTML('beforebegin', '<button id="m-rec"></button><button id="m-rec-up"></button>');
  recMenuLabels();
  $('#h-menu').addEventListener('click', recMenuLabels);

  $('#m-rec').onclick = async () => {
    $('#menu').classList.add('hidden');
    if (recOn()) {
      if (await uiConfirm('Stop linking call recordings to leads?\n\nYour phone keeps recording if auto record is on in the Phone app. Recordings already linked stay linked.', { ok: 'Turn off' })) { LS.set('dl_rec', false); toast('Recording links off'); }
      return recMenuLabels();
    }
    if (!recNative()) return toast('Update the app first: menu → Check for updates', 'err');
    const go = await uiConfirm('Link call recordings to leads?\n\n1. On your Samsung open Phone → ⋮ → Settings → Record calls → turn on Auto record calls (All calls).\n2. Allow this app to read recordings.\n\nRecordings stay on your phone. Tell people at the start of the call that it may be recorded.', { ok: 'Turn on' });
    if (!go) return;
    LS.set('dl_rec', true);
    if (!Android.recPermission()) Android.requestRecPermission();
    toast('Recordings will be linked after each answered call');
    recMenuLabels();
    if (await uiConfirm('Open the Phone settings now to switch on auto record?', { ok: 'Open', cancel: 'Later' })) Android.openCallSettings();
  };

  $('#m-rec-up').onclick = async () => {
    $('#menu').classList.add('hidden');
    const waiting = recs.filter(r => !r.uploaded);
    if (recAutoUpload()) {
      if (await uiConfirm('Stop uploading recordings to the website?\n\nThey stay on the phone. You can still upload one from a lead\'s history.', { ok: 'Turn off' })) LS.set('dl_rec_upload', false);
    } else if (await uiConfirm('Upload each recording to the website (techmanic.talenttrade.co.za) for safe keeping?\n\nThey upload after each call, or later when there is signal. Only signed-in team members can play them in the CRM.' + (waiting.length ? '\n\n' + waiting.length + ' recording(s) waiting will upload now.' : ''), { ok: 'Turn on' })) {
      LS.set('dl_rec_upload', true);
      waiting.forEach(r => { r.error = null; });
      recStore();
      recUploadPending(true);
    }
    recMenuLabels();
  };
})();

/* upload anything waiting when the app opens or comes back */
const _recResumed = window.onAppResumed;
window.onAppResumed = function () { if (_recResumed) _recResumed.apply(this, arguments); setTimeout(() => recUploadPending(true), 3000); };
window.addEventListener('online', () => recUploadPending(true));
setTimeout(() => recUploadPending(true), 8000);

/* permission answer comes back here */
const _recPerms = window.onPermissionsChanged;
window.onPermissionsChanged = function () { if (_recPerms) _recPerms.apply(this, arguments); if (call && call.duration > 0 && !call.rec) recLookup(call); };
