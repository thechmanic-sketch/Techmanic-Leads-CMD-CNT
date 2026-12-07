/* Techmanic Dialer — pre-call profile.
   Everything known about the business before you dial: quick facts, one-tap
   lookups (Maps, Google, Facebook, website), talking points for its industry,
   and every earlier call and note from the CRM. Uses api(), normPhone(), esc(),
   fmtDur() and daysAgo() from app.js. */
'use strict';

const PROFILE_GROUPS = [
  { re: /plumb|electric|handyman|roof|build|construct|paint|tiling|tile|glass|gate|fenc|borehole|solar|pool|garden|landscap|pest|clean|locksmith|air ?con|refrig|weld|steel|carpent|joiner|kitchen|cabinet|floor|paving|renovat|waterproof|scaffold/i,
    points: ['People search "{ind} near me" when something breaks. With no website the call goes to whoever shows up first.',
             'A gallery of past jobs plus a big "Call now" button builds trust fast.',
             'Ask: how do most new customers find you right now?'] },
  { re: /mechanic|auto|car\b|cars|motor|truck|tyre|tire|panel ?beat|towing|diesel|exhaust|battery|vehicle|spares/i,
    points: ['Breakdowns are urgent: a site with click-to-call and directions catches the panicked caller.',
             'List services and rough prices (services, brakes, diagnostics) so people choose you before they phone around.',
             'Ask: do you get calls from people who found you on Google Maps?'] },
  { re: /salon|hair|beauty|nail|spa|barber|lash|brow|massage|tattoo|aesthetic/i,
    points: ['Clients want to see your work and book. Online booking cuts the WhatsApp back-and-forth.',
             'Before/after photos and reviews fill the chair.',
             'Ask: how do clients book with you today?'] },
  { re: /restaurant|cafe|coffee|bakery|take ?away|pizza|food|catering|butcher|deli|\bbar\b|pub|grill|chicken|sushi/i,
    points: ['Menu, hours and directions online mean more walk-ins and orders.',
             'A WhatsApp order button is cheap and easy for them.',
             'Ask: where do people see your menu now?'] },
  { re: /doctor|dentist|dental|clinic|medical|physio|pharmac|optom|vet|psycholog|chiro|health|practice/i,
    points: ['Patients check credibility first: qualifications, hours, medical aids accepted.',
             'Online appointment requests take load off reception.',
             'Ask: are you taking new patients? How do they usually find you?'] },
  { re: /law|attorney|legal|account|bookkeep|tax|consult|insurance|financ|estate agent|property|real estate|broker/i,
    points: ['Professional services are judged on trust: a clean site with credentials and reviews.',
             'An enquiry form catches leads after hours.',
             'Ask: how much of your new business is referrals vs people searching online?'] },
  { re: /school|cr[eè]che|daycare|day care|tutor|college|training|academy|driving school|preschool/i,
    points: ['Parents research online first: fees, curriculum, photos.',
             'An online enrolment or enquiry form saves admin.',
             'Ask: when does enrolment open, and how do parents find you?'] },
  { re: /shop|store|supplier|retail|hardware|boutique|wholesale|print|gun|furniture|electronic|phone|computer|pet|liquor|pharmacy|florist|jewel/i,
    points: ['Show what you stock: people check online before driving over.',
             'A product catalogue with a WhatsApp "ask for price" button is low-cost and works.',
             'Ask: do people phone to ask if you have something in stock?'] },
  { re: /church|ngo|non.?profit|charity|ministry/i,
    points: ['Service times, events and a donation link in one place.',
             'Ask: how do new members find you?'] },
  { re: /guest ?house|lodge|b&b|hotel|accommodation|venue|events?\b|wedding/i,
    points: ['Booking sites take 15–20% commission. A direct-booking site keeps that money.',
             'Photos, rates and a booking/enquiry button.',
             'Ask: how many bookings come through Booking.com or Airbnb vs direct?'] }
];

const profileCache = {};

function parseNotes(notes) {
  const n = notes || '';
  const out = {};
  const r = n.match(/Rating\s+([\d.]+)(?:\s*\((\d+)\s*reviews?\))?/i);
  if (r) { out.rating = parseFloat(r[1]); out.reviews = r[2] ? parseInt(r[2], 10) : null; }
  const a = n.match(/Address:\s*(.+)/i); if (a) out.address = a[1].trim();
  const m = n.match(/Maps:\s*(https?:\/\/\S+)/i); if (m) out.maps = m[1];
  const f = n.match(/(https?:\/\/(?:www\.|m\.|web\.)?facebook\.com\/\S+)/i); if (f) out.facebook = f[1];
  const s = n.match(/Found via:\s*(.+)/i); if (s) out.search = s[1].trim();
  // Lines the dialer and CRM append: "[7 Dec, 10:12] Call 1:05 — Call back: ..."
  out.log = n.split('\n').filter(x => /^\[[^\]]+\]/.test(x.trim())).map(x => x.trim());
  // Everything else is a human note
  out.free = n.split('\n').filter(x => x.trim() && !/^\[[^\]]+\]/.test(x.trim()) &&
    !/^(Rating|Address|Maps|Found via):/i.test(x.trim()) && !/^\[DO NOT CALL\]/i.test(x.trim())).join('\n');
  return out;
}

function isMobileZA(p) { return /^0(6\d|7[1-9]|8[1-4])\d{7}$/.test(p); }

function lookupUrls(l, info) {
  const q = [l.business_name, l.location].filter(Boolean).join(' ');
  const site = l.website && !/facebook\.com|instagram\.com/i.test(l.website) ? (/^https?:/i.test(l.website) ? l.website : 'https://' + l.website) : null;
  const fb = info.facebook || (l.website && /facebook\.com/i.test(l.website) ? l.website : null);
  return {
    maps: info.maps || 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q),
    google: 'https://www.google.com/search?q=' + encodeURIComponent('"' + (l.business_name || '') + '" ' + (l.location || '')),
    fb: fb || 'https://www.facebook.com/search/top?q=' + encodeURIComponent(q),
    web: site
  };
}

function talkingPoints(l, info, hist) {
  const pts = [];
  const ws = (l.website_status || '').toLowerCase();
  const name = l.business_name || 'them';
  const rv = l.site_review || null, sv = l.site_verdict || '';
  if (rv && /^(Broken|Poor|Needs work)$/.test(sv)) {
    // From the website review: concrete problems to mention
    const top = (rv.issues || []).slice(0, 3);
    if (sv === 'Broken') pts.push('🌐 Their website is broken: ' + (top[0] || 'it does not open') + '. Customers who search for them hit a dead end. Easy opener: "Did you know your website isn’t working?"');
    else pts.push('🌐 Their website scores ' + l.site_score + '/100 (' + sv + '). Mention: ' + top.join('; ') + '.');
  } else if (rv && sv === 'Listing only') pts.push('🌐 No website of their own, only a listing (' + ((rv.issues || [])[0] || '').replace(/^Only a listing on /, '').replace(/ —.*$/, '') + '). They rent space on someone else’s site; a site of their own ranks for their name.');
  else if (rv && sv === 'Good') pts.push('🌐 Their website is decent (' + l.site_score + '/100). Don’t pitch a rebuild; ask what else they need: more Google visibility, WhatsApp leads, bookings.');
  else if (!ws || /no website|none/.test(ws)) pts.push('No website: anyone who Googles "' + name + '" only finds the map pin. Competitors with a site get the click.');
  else if (/facebook|social|instagram/.test(ws)) pts.push('Only on social media: they don\'t own that page, and it ranks poorly on Google. A site works for them 24/7.');
  else pts.push('They have a website' + (l.website ? ' (' + l.website + ')' : '') + '. Ask if it brings in enquiries, and offer a free speed/mobile check.');

  if (info.rating != null) {
    if (info.rating >= 4.3 && (info.reviews || 0) >= 10) pts.push('⭐ ' + info.rating + ' from ' + info.reviews + ' reviews: a great reputation that\'s hidden on Maps. Offer to put it front and centre.');
    else if ((info.reviews || 0) < 5) pts.push('Only ' + (info.reviews || 0) + ' Google review(s). A site with a "review us" link builds trust.');
    else if (info.rating < 3.8) pts.push('Rating ' + info.rating + '. Careful here: lead with "showcase your best work", not with reviews.');
  }

  const g = PROFILE_GROUPS.find(x => x.re.test((l.industry || '') + ' ' + (l.business_name || '')));
  (g ? g.points : ['Ask how new customers find them today.', 'Offer a quick free mock-up of their site, then send it on WhatsApp.'])
    .forEach(p => pts.push(p.replace('{ind}', (l.industry || 'a business like yours').toLowerCase())));

  const calls = hist.filter(h => h.kind === 'call');
  const lastCall = calls[0];
  if (lastCall && /call back/i.test(lastCall.outcome || '')) pts.unshift('📌 They asked for a call back' + (lastCall.when ? ' (' + lastCall.when + ')' : '') + '. Open with "As promised, I\'m calling you back…"');
  const noAns = calls.filter(c => /no answer|voicemail/i.test(c.outcome || '')).length;
  if (noAns >= 2) pts.unshift('📵 No answer ' + noAns + ' times. Try another time of day, or WhatsApp first.');
  if (l.sample_url) pts.push('A sample site is ready: ' + l.sample_url + '. Offer to WhatsApp it while you\'re on the line.');
  return pts;
}

const fmtWhen = d => new Date(d).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

async function loadHistory(l) {
  if (profileCache[l.id]) return profileCache[l.id];
  const hist = [];
  try {
    let c = await api('GET', 'call_logs?select=outcome,notes,duration_seconds,logged_by,created_at&lead_id=eq.' + l.id + '&order=created_at.desc&limit=15');
    if (c.error && typeof columnError === 'function' && columnError(c.error)) c = await api('GET', 'call_logs?select=outcome,notes,logged_by,created_at&lead_id=eq.' + l.id + '&order=created_at.desc&limit=15');
    (c.data || []).forEach(r => hist.push({ kind: 'call', at: r.created_at, when: fmtWhen(r.created_at), outcome: r.outcome, dur: r.duration_seconds, by: r.logged_by, note: r.notes }));
    const a = await api('GET', 'activities?select=type,detail,created_at&lead_id=eq.' + l.id + '&order=created_at.desc&limit=15');
    (a.data || []).forEach(r => {
      // the dialer writes an activity for every call too; skip those duplicates
      if (/^\S+: \[[^\]]+\] Call\b/.test(r.detail || '')) return;
      hist.push({ kind: 'act', at: r.created_at, when: fmtWhen(r.created_at), type: r.type, detail: r.detail });
    });
    hist.sort((x, y) => new Date(y.at) - new Date(x.at));
    profileCache[l.id] = hist;
  } catch (e) { hist.offline = true; }
  return hist;
}

function renderHistory(l, info, hist) {
  const ul = $('#p-hist');
  if (hist.length) {
    ul.innerHTML = hist.slice(0, 8).map(h => h.kind === 'call'
      ? '<li><b>📞 ' + esc(h.outcome || 'Call') + '</b> <span class="muted">' + esc(h.when) + (h.dur != null ? ' · ' + fmtDur(h.dur) : '') + (h.by ? ' · ' + esc(h.by) : '') + '</span>' + (h.note ? '<div>' + esc(h.note) + '</div>' : '') + '</li>'
      : '<li><b>' + esc(h.type || 'Note') + '</b> <span class="muted">' + esc(h.when) + '</span><div>' + esc(h.detail || '') + '</div></li>').join('');
  } else if (info.log.length) {
    ul.innerHTML = info.log.slice(-8).reverse().map(x => '<li>' + esc(x) + '</li>').join('') + (hist.offline ? '<li class="muted">Offline: showing notes saved on the lead.</li>' : '');
  } else {
    ul.innerHTML = '<li class="muted">' + (hist.offline ? 'Offline: no history saved on the lead yet.' : 'First contact. No earlier calls or notes.') + '</li>';
  }
}

function renderProfile(l) {
  const info = parseNotes(l.notes);
  const phone = normPhone(l.phone || l.whatsapp);
  const facts = [];
  if (info.rating != null) facts.push('⭐ ' + info.rating + (info.reviews != null ? ' · ' + info.reviews + ' reviews' : ''));
  facts.push(isMobileZA(phone) ? '📱 Mobile: likely the owner, WhatsApp OK' : '☎️ Landline: expect reception, ask for the owner');
  if (info.address) facts.push('📍 ' + info.address);
  const age = daysAgo(l.created_at);
  facts.push('🗂 ' + (l.source || 'Lead') + (age != null ? ' · added ' + (age === 0 ? 'today' : age + ' day' + (age === 1 ? '' : 's') + ' ago') : '') + ' · ' + (l.status || 'New'));
  if (l.site_verdict) facts.push('🌐 Website: ' + (l.site_score != null ? l.site_score + '/100 · ' : '') + l.site_verdict);
  if (l.follow_up_date) facts.push('⏰ Follow-up was due ' + fmtWhen(l.follow_up_date));
  if (l.assigned_to) facts.push('👤 Assigned to ' + l.assigned_to);
  $('#p-facts').innerHTML = facts.map(f => '<div>' + esc(f) + '</div>').join('');

  const urls = lookupUrls(l, info);
  $$('[data-look]').forEach(b => {
    const u = urls[b.dataset.look];
    b.classList.toggle('hidden', !u);
    b.onclick = () => {
      if (!u) return;
      // Pause auto-dial while you look them up.
      if (typeof clearTimers === 'function') clearTimers();
      if (!$('#d-countdown').classList.contains('hidden')) stage('idle');
      if (NATIVE) Android.openUrl(u); else window.open(u, '_blank');
    };
  });

  // Free-text notes only (the call log lines show under History)
  $('#d-notes').textContent = info.free;
  $('#d-notes-wrap').classList.toggle('hidden', !info.free);
  $('#d-notes-wrap').open = !!info.free;

  const id = l.id;
  $('#p-points').innerHTML = talkingPoints(l, info, []).map(p => '<li>' + esc(p) + '</li>').join('');
  $('#p-hist').innerHTML = '<li class="muted">Loading history…</li>';
  loadHistory(l).then(hist => {
    if (!queue[qi] || queue[qi].id !== id) return; // moved on already
    renderHistory(l, info, hist);
    $('#p-points').innerHTML = talkingPoints(l, info, hist).map(p => '<li>' + esc(p) + '</li>').join('');
  });
}

/* Forget a lead's cached history once a new result is saved for it. */
function profileForget(id) { delete profileCache[id]; }
