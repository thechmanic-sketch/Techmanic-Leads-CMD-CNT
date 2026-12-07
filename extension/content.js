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
    if (!seen.includes(key)) seen.push(key);
    await S.set({ [TM.SEEN_KEY]: seen.slice(-50000) });

    if (place.closed) return 'closed';
    const phone = TM.normPhone(place.phone);
    if (!phone) return 'nophone';
    if (st.onlyNoWebsite && TM.websiteStatus(place.website) === 'Has Website') return 'website';
    if (leads.some(l => TM.normPhone(l.phone) === phone)) return 'duplicate';

    const search = st.queue && st.queue[st.idx] || document.title.replace(/ - Google Maps$/, '');
    const inArea = (search.match(/\bin\s+(.+)$/i) || [])[1];
    leads.unshift(Object.assign({}, place, {
      key,
      phone,
      area: inArea ? inArea.trim() : TM.areaFromAddress(place.address),
      search,
      found_at: new Date().toISOString(),
      sent: false
    }));
    await S.set({ [TM.LEADS_KEY]: leads });
    return null;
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
        if (card && card.name && (card.phone || (st.onlyNoWebsite && card.website))) {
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
        await setState({ running: false, paused: true, message: 'Google asked to check you are human. Solve it on the page, then press Resume.' });
      } else {
        await setState({ running: false, paused: true, message: 'Stopped by an error: ' + e.message + ' — press Resume to carry on.' });
      }
    } finally {
      busy = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.cmd === 'tick') { tick(); reply({ ok: true }); }
    if (msg && msg.cmd === 'readCurrent') { reply(readPlace()); }
    return false;
  });

  tick();
})();
