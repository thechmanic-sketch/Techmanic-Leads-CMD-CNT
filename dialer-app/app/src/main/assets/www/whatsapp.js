/* Techmanic Dialer — WhatsApp follow-up after a call.
   On the outcome screen a ready message for that outcome is shown (editable), with two buttons:
   "Save only" and "Save & WhatsApp" (opens WhatsApp with it; auto-dial waits until you come back).
   The automatic "No answer" save is a plain save.
   The message is logged in the CRM (messages + activity), like the CRM's own
   WhatsApp button. Uses app.js (queueOp, normPhone, intl, me, LS, call, outcome,
   clearTimers, stage, countdown) and profile.js (isMobileZA). */
'use strict';

const WA_DEFAULTS = {
  'Interested': 'Hi, it\'s {me} from Techmanic 👋 Great chatting just now! As promised, I\'ll put together a free demo website for {business_name} and send it here.{example}\n\nAnything you\'d like on it? Services, photos, prices?',
  'Call back': 'Hi, it\'s {me} from Techmanic 👋 Thanks for your time just now. I\'ll call you back {callback} as agreed. If another time suits you better, just reply here.',
  'No answer': 'Hi {business_name} 👋 It\'s {me} from Techmanic. I just tried to call you. I build websites for {industry} businesses in {location} and had a quick idea for yours. OK if I send it here?',
  'Voicemail': 'Hi 👋 {me} from Techmanic here. I just left you a voicemail. Quick one: when people find {business_name} on Google Maps, where do you send them? A website, or just the pin?',
  'Not interested': 'Thanks for your time today 🙏 If you ever want a website for {business_name}, just reply here. All the best!'
};
let waPending = false;

function waName() {
  const n = LS.get('dl_name', '') || me();
  return n.charAt(0).toUpperCase() + n.slice(1);
}

function waNumberFor(l) {
  const n = normPhone(l.whatsapp || l.phone);
  return { n, ok: !!l.whatsapp || isMobileZA(n) };
}

function waFill(tpl, l) {
  const cb = $('#o-cb').value ? new Date($('#o-cb').value) : null;
  const example = l.sample_url || LS.get('dl_portfolio', '');
  return tpl
    .split('{me}').join(waName())
    .split('{business_name}').join(l.business_name || 'your business')
    .split('{industry}').join((l.industry || 'local').toLowerCase())
    .split('{location}').join(l.location || 'your area')
    .split('{callback}').join(cb ? 'on ' + cb.toLocaleString('en-ZA', { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'soon')
    .split('{example}').join(example ? '\n\nHere\'s ' + (l.sample_url ? 'a quick idea for yours' : 'one I built recently') + ': ' + example : '');
}

function waTemplate(o) { return (LS.get('dl_wa_tpl', {})[o]) || WA_DEFAULTS[o] || ''; }

/* Called when an outcome is picked (and when the call-back date changes). */
function waPrepare() {
  const box = $('#o-wa');
  if (!call || !outcome || !WA_DEFAULTS[outcome] || call.noCall) { box.classList.add('hidden'); waSaveLabel(); return; }
  const l = call.lead, num = waNumberFor(l);
  box.classList.remove('hidden');
  if (!num.ok) {
    $('#o-wa-body').classList.add('hidden');
    $('#o-wa-hint').textContent = '☎️ Landline (' + num.n + '): WhatsApp won\'t reach them.';
    waSaveLabel();
    return;
  }
  $('#o-wa-body').classList.remove('hidden');
  if (box.dataset.for !== l.id + '|' + outcome) {
    box.dataset.for = l.id + '|' + outcome;
    $('#o-wa-text').value = waFill(waTemplate(outcome), l);
    $('#o-wa-text').dataset.edited = '';
  } else if (!$('#o-wa-text').dataset.edited) {
    $('#o-wa-text').value = waFill(waTemplate(outcome), l); // e.g. call-back time changed
  }
  $('#o-wa-hint').textContent = '"Save & WhatsApp" opens WhatsApp to ' + num.n + '. Tap Send there.';
  waSaveLabel();
}

/* Two buttons when a WhatsApp can go out, else one "Save" button. */
function waCan() {
  return !!(call && outcome && !call.noCall && WA_DEFAULTS[outcome] && !$('#o-wa').classList.contains('hidden') && waNumberFor(call.lead).ok);
}
function waSaveLabel() {
  const can = waCan();
  $('#o-save-wa').classList.toggle('hidden', !can);
  $('#o-save-wa').disabled = !outcome;
  $('#o-save').textContent = can ? '💾 Save only' : '💾 Save';
  $('#o-save').classList.toggle('primary', !can);
}

/* Wrap the outcome picker and the save so WhatsApp happens after saving. */
const _waPick = pickOutcome;
pickOutcome = function (o) { _waPick(o); waPrepare(); };

const _waSave = saveOutcome;
saveOutcome = function (withWa) {
  let plan = null;
  if (withWa === true && waCan()) {
    const text = $('#o-wa-text').value.trim();
    const num = waNumberFor(call.lead);
    if (text && num.ok) plan = { lead: call.lead, num: num.n, text, outcome };
  }
  _waSave();
  $('#o-wa').classList.add('hidden'); $('#o-wa').dataset.for = '';
  if (!plan) return;

  queueOp({ table: 'messages', method: 'POST', row: { lead_id: plan.lead.id, template_name: 'Dialer: after ' + plan.outcome, message_text: plan.text, sent: true } });
  queueOp({ table: 'activities', method: 'POST', row: { lead_id: plan.lead.id, type: 'action', detail: me() + ': WhatsApp follow-up opened (' + plan.outcome + ')' } });

  // Hold auto-dial until you're back from WhatsApp.
  clearTimers();
  if (current === 'dial') stage('idle');
  waPending = true;
  const url = 'https://wa.me/' + intl(plan.num) + '?text=' + encodeURIComponent(plan.text);
  if (NATIVE) Android.openUrl(url); else window.open(url, '_blank');
};

const _waResumed = window.onAppResumed;
window.onAppResumed = function () {
  if (_waResumed) _waResumed();
  if (waPending) {
    waPending = false;
    if (current === 'dial' && queue[qi] && $('#q-auto').checked) { toast('Back from WhatsApp'); countdown(); }
  }
};

/* Screen wiring */
$('#o-save').onclick = () => saveOutcome(false);
$('#o-save-wa').onclick = () => saveOutcome(true);
$$('.o').forEach(b => b.onclick = () => { cancelAuto(); pickOutcome(b.dataset.o); });
$('#o-wa-text').addEventListener('focus', cancelAuto);
$('#o-wa-text').addEventListener('input', () => { $('#o-wa-text').dataset.edited = '1'; });
$('#o-cb').addEventListener('change', waPrepare);
$('#o-wa-default').onclick = () => {
  cancelAuto();
  if (!outcome) return;
  // Store the edited text back as a template (swap the business name for the placeholder).
  const l = call && call.lead;
  let t = $('#o-wa-text').value;
  if (l && l.business_name) t = t.split(l.business_name).join('{business_name}');
  const all = LS.get('dl_wa_tpl', {}); all[outcome] = t; LS.set('dl_wa_tpl', all);
  toast('Saved as your "' + outcome + '" message');
};
$('#o-wa-reset').onclick = () => {
  cancelAuto();
  if (!outcome || !call) return;
  const all = LS.get('dl_wa_tpl', {}); delete all[outcome]; LS.set('dl_wa_tpl', all);
  $('#o-wa-text').value = waFill(WA_DEFAULTS[outcome], call.lead); $('#o-wa-text').dataset.edited = '';
};
$('#m-portfolio').onclick = async () => {
  $('#menu').classList.add('hidden');
  const v = await uiPrompt('Link to an example website you built (added to the "Interested" WhatsApp). Leave empty for none.', LS.get('dl_portfolio', ''), { type: 'url', ok: 'Save' });
  if (v === null) return;
  LS.set('dl_portfolio', v.trim());
  toast(v.trim() ? 'Example link saved' : 'Example link removed');
};

const _waShowOutcome = showOutcome;
showOutcome = function () {
  $('#o-wa').classList.add('hidden');
  _waShowOutcome();
  waSaveLabel();
};
