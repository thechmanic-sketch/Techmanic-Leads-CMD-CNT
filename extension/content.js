/* Runs on Google Maps. Does the batch work: scroll the results list, open each
   business, read its details, save it. Works through a queue of searches,
   surviving the page reloads between searches by keeping its state in storage. */
(function () {
  if (window.__tmLeadGrabber) return;
  window.__tmLeadGrabber = true;

  const S = chrome.storage.local;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const jitter = (a, b) => sleep(a + Math.random() * (b - a));
  const txt = el => (el && el.textContent || '').replace(/\s+/g, ' ').trim();
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  let busy = false;

  async function getState() { return (await S.get(TM.STATE_KEY))[TM.STATE_KEY] || null; }
  async function setState(patch) {
    const cur = (await getState()) || {};
    const next = Object.assign(cur, patch);
    await S.set({ [TM.STATE_KEY]: next });
    return next;
  }
  async function bump(field, n) {
    const st = (await S.get(TM.STATS_KEY))[TM.STATS_KEY] || {};
    st[field] = (st[field] || 0) + (n || 1);
    await S.set({ [TM.STATS_KEY]: st });
  }
  async function shouldStop() {
    const st = await getState();
    return !st || !st.running;
  }
  async function myTabId() {
    try { return (await chrome.runtime.sendMessage({ cmd: 'whoami' })).tabId; } catch (e) { return null; }
  }

  function blocked() {
    if (document.querySelector('iframe[src*="recaptcha"], form[action*="sorry"]')) return true;
    return /unusual traffic|not a robot/i.test((document.body && document.body.innerText || '').slice(0, 4000));
  }
  function feed() { return document.querySelector('div[role="feed"]'); }
  function placeLinks() {
    const f = feed();
    if (!f) return [];
    const seen = new Set();
    return [...f.querySelectorAll('a[href*="/maps/place/"]')].filter(a => {
      if (seen.has(a.href)) return false;
      seen.add(a.href);
      return true;
    });
  }

  async function waitFor(fn, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 10000)) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  }

  /* Scroll the results list until it ends, stops growing, or we have enough. */
  async function scrollResults(max, report) {
    const f = await waitFor(feed, 15000);
    if (!f) return [];
    let last = 0, still = 0;
    while (true) {
      if (await shouldStop()) break;
      if (blocked()) throw new Error('BLOCKED');
      f.scrollTop = f.scrollHeight;
      await jitter(1300, 2400);
      const n = placeLinks().length;
      report('Scrolling results… ' + n + ' found');
      if (n >= max) break;
      if (/reached the end of the list|end of the list/i.test(f.innerText.slice(-600))) break;
      if (n === last) { if (++still >= 5) break; } else { still = 0; last = n; }
    }
    return placeLinks().slice(0, max).map(a => ({ href: a.href, label: a.getAttribute('aria-label') || '' }));
  }

  /* FAST MODE: read a business straight from its card in the results list
     (name, rating, category, address, phone, website link) without opening it. */
  function readCard(a) {
    const card = a.closest('[role="article"]') || a.parentElement;
    if (!card) return null;
    const name = a.getAttribute('aria-label') || '';
    const text = card.innerText || '';
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    let rating = null, reviews = null;
    const img = card.querySelector('[role="img"][aria-label*="star" i]');
    if (img) {
      const m = img.getAttribute('aria-label').match(/(\d+(?:[.,]\d)?)\s*stars?\s*([\d\s,.]*)\s*review/i);
      if (m) { rating = parseFloat(m[1].replace(',', '.')); reviews = parseInt((m[2] || '').replace(/\D/g, ''), 10) || null; }
    }
    const ratingIdx = lines.findIndex(l => /^\d(?:[.,]\d)?\s*\(/.test(l));
    const infoLine = lines[ratingIdx >= 0 ? ratingIdx + 1 : 1] || '';
    const infoParts = infoLine.split(' · ');
    const category = /open|closed|hours/i.test(infoParts[0] || '') ? '' : (infoParts[0] || '');
    const address = infoParts.slice(1).join(', ');
    const pm = text.match(/(\+27[\d\s-]{9,13}\d|\b0\d{2}[\s-]?\d{3}[\s-]?\d{4}\b)/);
    const webA = [...card.querySelectorAll('a[href]')].find(x => /^visit /i.test(x.getAttribute('aria-label') || '') || x.getAttribute('data-value') === 'Website');
    return {
      name, phone: pm ? pm[1] : '', website: webA ? webA.href : '', address, category, rating, reviews,
      closed: /permanently closed|temporarily closed/i.test(text),
      sponsored: /\bSponsored\b/.test(text), maps_url: a.href.split('?')[0]
    };
  }

  /* The open business panel */
  function detailRoot() {
    const mains = [...document.querySelectorAll('div[role="main"]')];
    return mains.reverse().find(m => m.querySelector('h1')) || null;
  }

  function readPlace() {
    const root = detailRoot();
    if (!root) return null;
    const name = txt(root.querySelector('h1'));
    if (!name) return null;

    const phoneEl = root.querySelector('[data-item-id^="phone:tel:"]');
    let phone = phoneEl ? phoneEl.getAttribute('data-item-id').replace('phone:tel:', '') : '';
    if (!phone) {
      const p = [...root.querySelectorAll('[aria-label^="Phone"]')].map(e => e.getAttribute('aria-label'))[0];
      if (p) phone = p.replace(/^Phone:\s*/i, '');
    }

    const webEl = root.querySelector('a[data-item-id="authority"]');
    let website = webEl ? webEl.href : '';
    // Maps sometimes wraps the link in a google redirect
    try { const u = new URL(website); if (u.hostname.includes('google.') && u.searchParams.get('q')) website = u.searchParams.get('q'); } catch (e) {}

    const addrEl = root.querySelector('[data-item-id="address"]');
    const address = ((addrEl && addrEl.getAttribute('aria-label')) || txt(addrEl)).replace(/^Address:\s*/i, '').trim();

    const category = txt(root.querySelector('button[jsaction*="category"]'));

    let rating = null, reviews = null;
    const stars = root.querySelector('[role="img"][aria-label*="star" i]');
    if (stars) {
      const m = stars.getAttribute('aria-label').match(/(\d+(?:[.,]\d)?)/);
      if (m) rating = parseFloat(m[1].replace(',', '.'));
    }
    const revEl = [...root.querySelectorAll('[aria-label]')].find(e => /\d[\d\s,.]*\s*reviews?/i.test(e.getAttribute('aria-label')));
    if (revEl) {
      const m = revEl.getAttribute('aria-label').replace(/[\s,.]/g, '').match(/(\d+)reviews?/i);
      if (m) reviews = parseInt(m[1], 10);
    }
    const closed = /permanently closed/i.test(txt(root).slice(0, 2000));

    return { name, phone, website, address, category, rating, reviews, closed, maps_url: location.href.split('?')[0] };
  }

  /* Save one business, applying the filters. Returns the reason if skipped. */
  async function keep(place, item, st) {
    const data = await S.get([TM.LEADS_KEY, TM.SEEN_KEY]);
    const leads = data[TM.LEADS_KEY] || [];
    const seen = data[TM.SEEN_KEY] || [];
    const key = TM.placeKey(item.href, place.name, place.address);
    // only remember places we are done with for good; ones skipped because of a setting
    // ("only without a website") or missing details are looked at again on the next run
    const remember = async () => { if (!seen.includes(key)) seen.push(key); await S.set({ [TM.SEEN_KEY]: seen.slice(-50000) }); };

    if (place.closed) { await remember(); return 'closed'; }
    const phone = TM.normPhone(place.phone);
    const hasSite = TM.websiteStatus(place.website) === 'Has Website';
    // no phone but a website: still a lead (the website review / their site has the contact details)
    if (!phone && !hasSite) return 'nophone';
    if (st.onlyNoWebsite && hasSite) return 'website';
    const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
    if (phone ? leads.some(l => TM.normPhone(l.phone) === phone) : leads.some(l => l.website && host(l.website) === host(place.website))) { await remember(); return 'duplicate'; }
    await remember();

    const search = st.queue && st.queue[st.idx] || document.title.replace(/ - Google Maps$/, '');
    const inArea = (search.match(/\bin\s+(.+)$/i) || [])[1];
    leads.unshift(Object.assign({}, place, {
      key,
      phone,
      area: inArea ? (typeof SA !== 'undefined' ? SA.cleanArea(inArea) : inArea.trim()) : TM.areaFromAddress(place.address),
      search,
      found_at: new Date().toISOString(),
      sent: false
    }));
    await S.set({ [TM.LEADS_KEY]: leads });
    sendSoon(st);
    return null;
  }

  /* Send to the CRM while the search is still running (every 5 new leads, or after a minute),
     so the CRM numbers go up as leads are found, not only when a whole search ends. */
  let newSinceSend = 0, lastSend = Date.now();
  function sendSoon(st) {
    if (!st.autoSend) return;
    newSinceSend++;
    if (newSinceSend >= 5 || Date.now() - lastSend > 60000) {
      newSinceSend = 0; lastSend = Date.now();
      chrome.runtime.sendMessage({ cmd: "send" }).catch(() => {});
    }
  }

  async function report(msg, extra) {
    await setState(Object.assign({ message: msg, updated: Date.now() }, extra || {}));
  }

  /* Work through the businesses on the current results page. */
  async function runCurrentSearch(st) {
    const max = st.maxPerSearch || 120;
    const seenArr = (await S.get(TM.SEEN_KEY))[TM.SEEN_KEY] || [];
    const seen = new Set(seenArr);

    let items;
    if (!feed() && detailRoot()) {
      // the search went straight to a single business
      items = [{ href: location.href, label: txt(detailRoot().querySelector('h1')) }];
    } else {
      items = await scrollResults(max, m => report(m));
    }
    if (!items.length) { await report('No results on this search'); return; }

    for (let i = 0; i < items.length; i++) {
      if (await shouldStop()) return 'stopped';
      if (blocked()) throw new Error('BLOCKED');
      const it = items[i];
      if (seen.has(TM.placeKey(it.href, it.label, ''))) { await bump('alreadySeen'); continue; }

      await report('Reading ' + (i + 1) + ' of ' + items.length + ': ' + it.label, { current: i + 1, total: items.length });

      let place = null;
      const link = placeLinks().find(a => a.href === it.href);

      // Fast mode: take it from the list card if the card has a phone number
      // (or clearly has a website, when we only want no-website businesses).
      if (link && st.mode !== 'deep') {
        const card = readCard(link);
        if (card && card.name && (card.phone || card.website)) {
          const why = await keep(card, it, await getState());
          await bump(why ? 'skip_' + why : 'kept');
          await bump('checked');
          await jitter(150, 400);
          continue;
        }
      }

      if (link) {
        link.scrollIntoView({ block: 'center' });
        await sleep(300);
        link.click();
        place = await waitFor(() => {
          const p = readPlace();
          return p && (!it.label || norm(p.name) === norm(it.label)) ? p : null;
        }, 12000);
        if (place) { await sleep(800); place = readPlace() || place; } // let phone/website rows render
      } else if (items.length === 1) {
        place = readPlace();
      }

      if (!place) { await bump('failed'); continue; }
      const why = await keep(place, it, await getState());
      await bump(why ? 'skip_' + why : 'kept');
      await bump('checked');

      const speed = st.speed === 'careful' ? [3500, 7000] : [2000, 4200];
      await jitter(speed[0], speed[1]);
      // every ~25 businesses take a longer break, like a person would
      if ((i + 1) % 25 === 0) await jitter(15000, 30000);
    }
    return 'done';
  }

  function searchUrl(q) {
    return 'https://www.google.com/maps/search/' + encodeURIComponent(q);
  }

  /* Main loop: run on load if a job is active for this tab. */
  async function tick() {
    if (busy) return;
    const st = await getState();
    if (!st || !st.running) return;
    const tab = await myTabId();
    if (st.tabId && tab && st.tabId !== tab) return;

    const q = st.queue && st.queue[st.idx];
    // If there's a queued search and we're not on it yet, go there.
    if (q && !st.onPage) {
      await setState({ onPage: true, message: 'Opening search: ' + q });
      location.href = searchUrl(q);
      return;
    }

    busy = true;
    try {
      await sleep(2500);
      const res = await runCurrentSearch(st);
      if (res === 'stopped') return;
      const now = await getState();
      if (!now || !now.running) return;
      // Send what this search found straight to the CRM (runs in the background worker).
      if (now.autoSend) { try { await chrome.runtime.sendMessage({ cmd: 'send' }); } catch (e) {} }
      if (now.retried) await setState({ retried: false });
      const nextIdx = (now.idx || 0) + 1;
      if (now.queue && nextIdx < now.queue.length) {
        await setState({ idx: nextIdx, onPage: false, message: 'Next search…' });
        await jitter(4000, 8000);
        busy = false;
        return tick();
      }
      await setState({ running: false, finished: Date.now(), message: 'Finished ✓ — open the extension to send leads to the CRM' });
    } catch (e) {
      if (String(e.message) === 'BLOCKED') {
        const cur = (await getState()) || {};
        await setState({
          running: false, paused: true, blockedAt: Date.now(),
          message: cur.retried
            ? 'Google asked again to check you are human. Solve it on the Maps page, then press Resume.'
            : 'Google asked to check you are human. Solve it on the page and press Resume — or leave it: it tries again by itself in 30 minutes.'
        });
      } else {
        await setState({ running: false, paused: true, message: 'Stopped by an error: ' + e.message + ' — press Resume to carry on.' });
      }
    } finally {
      busy = false;
    }
  }

  /* ================= FILL IN CRM LEADS =================
     Looks up leads that are already in the CRM (but have no Maps details yet)
     one by one: searches "name area", picks the matching business (same phone
     number, or a very similar name), opens it and sends the details to the
     background, which updates the lead. State lives in storage (tm_enrich). */
  const EKEY = 'tm_enrich';
  let ebusy = false;
  async function eState() { return (await S.get(EKEY))[EKEY] || null; }
  async function eSet(patch) { const cur = (await eState()) || {}; const n = Object.assign(cur, patch, { updated: Date.now() }); await S.set({ [EKEY]: n }); return n; }

  const STOP = new Set(['the', 'and', 'pty', 'ltd', 'cc', 'inc', 'co', 'sa', 'za', 'south', 'africa', 'services', 'service', 'company', 'group', 'enterprises', 'trading']);
  const tokens = s => String(s || '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.has(w));
  function nameSim(a, b) {
    const A = tokens(a), B = new Set(tokens(b));
    if (!A.length || !B.size) return 0;
    const hit = A.filter(w => B.has(w)).length;
    return hit / Math.min(A.length, B.size);
  }
  const tail9 = p => TM.normPhone(p).slice(-9);

  function judge(lead, place) {
    if (!place || !place.name) return null;
    const lp = tail9(lead.phone), lw = tail9(lead.whatsapp);
    const pp = tail9(place.phone);
    if (pp && pp.length === 9 && (pp === lp || pp === lw)) return 'phone';
    const sim = nameSim(lead.name, place.name);
    const areaOk = !lead.location || new RegExp(lead.location.split(/[ ,]/)[0].replace(/[^a-z]/gi, ''), 'i').test(place.address || '');
    if (sim >= 0.99 && areaOk) return 'name';
    if (sim >= 0.75 && areaOk && !pp) return 'name';
    return null;
  }

  async function enrichOne(lead) {
    // 1. the search may land straight on one business
    if (!feed()) {
      const p = await waitFor(() => readPlace(), 6000);
      if (p) { await sleep(900); const q = readPlace() || p; const m = judge(lead, q); return m ? { place: q, match: m } : { reason: 'different business' }; }
    }
    // 2. otherwise pick the best card in the results list
    const f = await waitFor(feed, 12000);
    if (!f) return { reason: 'no results' };
    await sleep(1200);
    const cards = placeLinks().slice(0, 12).map(a => ({ a, card: readCard(a) })).filter(x => x.card && x.card.name);
    if (!cards.length) return { reason: 'no results' };
    const lp = tail9(lead.phone);
    let best = cards.find(x => tail9(x.card.phone) && tail9(x.card.phone) === lp);
    if (!best) {
      const scored = cards.map(x => ({ x, s: nameSim(lead.name, x.card.name) })).sort((p, q) => q.s - p.s);
      if (scored[0] && scored[0].s >= 0.75) best = scored[0].x;
    }
    if (!best) return { reason: 'not found' };
    // 3. open it for the full details (address, website, review count)
    best.a.scrollIntoView({ block: 'center' });
    await sleep(300);
    best.a.click();
    let place = await waitFor(() => { const p = readPlace(); return p && norm(p.name) === norm(best.card.name) ? p : null; }, 12000);
    if (place) { await sleep(900); place = readPlace() || place; }
    else place = best.card;
    place.maps_url = place.maps_url && /\/maps\/place\//.test(place.maps_url) ? place.maps_url : best.card.maps_url;
    if (place.rating == null) place.rating = best.card.rating;
    if (place.reviews == null) place.reviews = best.card.reviews;
    if (!place.category) place.category = best.card.category;
    const m = judge(lead, place);
    return m ? { place, match: m } : { reason: 'different business' };
  }

  async function enrichTick() {
    if (ebusy) return;
    const st = await eState();
    if (!st || !st.running) return;
    const tab = await myTabId();
    if (st.tabId && tab && st.tabId !== tab) return;
    const lead = st.queue && st.queue[st.idx || 0];
    if (!lead) { await eSet({ running: false, finished: Date.now(), message: 'Finished ✓' }); return; }
    if (!st.onPage) {
      await eSet({ onPage: true, message: 'Looking up ' + lead.name });
      location.href = searchUrl([lead.name, lead.location].filter(Boolean).join(' '));
      return;
    }
    ebusy = true;
    try {
      await sleep(2500);
      if (blocked()) throw new Error('BLOCKED');
      await eSet({ message: 'Reading ' + ((st.idx || 0) + 1) + ' of ' + st.queue.length + ': ' + lead.name });
      const res = await enrichOne(lead);
      if (blocked()) throw new Error('BLOCKED');
      const out = await chrome.runtime.sendMessage({ cmd: 'enrichSave', lead, place: res.place || null, match: res.match || null, reason: res.reason || null });
      const now = await eState();
      if (!now || !now.running) return;
      const counts = now.counts || {};
      const k = res.place ? (out && out.ok ? 'filled' : 'failed') : 'notFound';
      counts[k] = (counts[k] || 0) + 1;
      const idx = (now.idx || 0) + 1;
      const done = idx >= now.queue.length;
      await eSet({ idx, counts, onPage: false, last: lead.name + ': ' + (res.place ? (out && out.ok ? 'filled (' + res.match + ' match)' : 'save failed') : res.reason),
        running: !done, finished: done ? Date.now() : null, message: done ? 'Finished ✓' : 'Next lead…' });
      if (done) return;
      const speed = now.speed === 'careful' ? [5000, 9000] : [2500, 5000];
      await jitter(speed[0], speed[1]);
      if (idx % 25 === 0) { await eSet({ message: 'Short break (like a person would)…' }); await jitter(15000, 30000); }
      ebusy = false;
      return enrichTick();
    } catch (e) {
      if (String(e.message) === 'BLOCKED') await eSet({ running: false, paused: true, message: 'Google asked to check you are human. Solve it on the page, then press Resume.' });
      else await eSet({ running: false, paused: true, message: 'Stopped by an error: ' + e.message + '. Press Resume to carry on.' });
    } finally {
      ebusy = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.cmd === 'enrichTick') { enrichTick(); reply({ ok: true }); }
    if (msg && msg.cmd === 'tick') { tick(); reply({ ok: true }); }
    if (msg && msg.cmd === 'readCurrent') { reply(readPlace()); }
    return false;
  });

  tick();
  enrichTick();
})();
