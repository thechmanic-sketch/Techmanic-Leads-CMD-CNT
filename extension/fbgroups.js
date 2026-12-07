/* Facebook group finder.
   While YOU scroll a Facebook group, this reads each post as it appears and logs
   every advert that has contact details: the person who posted, the business,
   what they do (the advert text) and all their numbers / WhatsApp / email / website.
   It never scrolls, opens profiles or sends anything to Facebook. The only thing it
   may do for you is tap "See more" on a post that is on your screen, like a reader would,
   so numbers hidden in long posts are not missed (can be switched off). */
(function () {
  if (window.__tmFb) return;
  window.__tmFb = true;

  const S = chrome.storage.local;
  const K = { on: 'tm_fb_on', send: 'tm_fb_autosend', log: 'tm_fb_autolog', more: 'tm_fb_seemore', book: 'tm_fb_log', skip: 'tm_fb_skip', ocr: 'tm_fb_readpics' };
  const SOCIAL = /facebook\.com|fb\.com|fb\.me|instagram\.com|wa\.me|whatsapp\.com|messenger\.com|m\.me|tiktok\.com|linktr\.ee|youtube\.com|youtu\.be/i;

  /* Industry guess from the words in the advert. First match wins, so specific trades come first. */
  const INDUSTRIES = [
    ['Plumbing', /plumb|geyser|blocked drain|leak detect/i],
    ['Electrical', /electric|coc certificate|wiring|db board|solar install/i],
    ['Solar & Backup Power', /solar|inverter|batter(y|ies)|load.?shedding|backup power/i],
    ['Construction & Building', /build(ing|er)s?\b|construction|renovat|paving|brick|plaster|tiling|tiler|roof|ceiling|waterproof/i],
    ['Painting', /paint(ing|er)/i],
    ['Security', /security|alarm|cctv|electric fenc|armed response|gate motor/i],
    ['Cleaning', /clean(ing|er)|carpet|upholster|domestic/i],
    ['Pest Control', /pest|fumigat|termite/i],
    ['Garden & Landscaping', /garden|landscap|tree fell|lawn|irrigation/i],
    ['Pool Services', /\bpool/i],
    ['Moving & Transport', /removal|movers|moving|transport|courier|delivery|truck hire|bakkie/i],
    ['Auto & Mechanics', /mechanic|panel beat|auto ?repair|tyre|car wash|towing|car service/i],
    ['Car Sales', /cars? for sale|used cars|vehicle sales/i],
    ['Beauty & Hair', /hair|salon|braid|wig|nail|lash|brow|makeup|beauty|spa\b|massage|barber/i],
    ['Health & Wellness', /doctor|dentist|physio|clinic|pharmacy|wellness|fitness|gym|personal trainer/i],
    ['Food & Catering', /cater|bakery|bake|cake|food|meals|restaurant|take ?away|kota|braai/i],
    ['Events & Décor', /event|wedding|decor|dj\b|photograph|videograph|party hire|jumping castle/i],
    ['Clothing & Fashion', /cloth|fashion|boutique|tailor|sewing|uniform|shoes|sneaker/i],
    ['Education & Tutoring', /tutor|lessons|school|creche|daycare|driving school|training course/i],
    ['Legal & Financial', /attorney|lawyer|accountant|bookkeep|tax|sars|insurance|loan|credit/i],
    ['Property', /property|estate agent|rental|to let|for rent|accommodation|guest ?house|b&b/i],
    ['IT & Phones', /laptop|computer|phone repair|cellphone|it support|wifi|internet/i],
    ['Printing & Signage', /print|signage|branding|embroider|t-?shirt/i],
    ['Furniture & Home', /furniture|kitchen|cupboard|blinds|curtain|carpentry|upholstery/i],
    ['Retail', /shop|store|wholesale|stock available|supplier/i]
  ];

  let on = true, autoSend = false, autoLog = true, seeMore = true, readPics = true;
  let saved = new Set();   // phones / emails already in the extension's list
  let skipped = new Set(); // phones / emails you deleted with ✕ (not logged again)
  let found = 0, loggedNow = 0;
  let panel, timer, lastUrl = location.href;

  const isGroup = () => /\/groups\//.test(location.pathname);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function keysOfLead(l) {
    const k = [];
    const p = TM.normPhone(l.phone); if (p) k.push(p);
    (l.other_phones || []).forEach(x => k.push(TM.normPhone(x)));
    (l.emails || []).forEach(e => k.push(String(e).toLowerCase()));
    return k.filter(Boolean);
  }

  async function loadState() {
    const d = await S.get([K.on, K.send, K.log, K.more, K.ocr, TM.LEADS_KEY, K.book, K.skip]);
    skipped = new Set(d[K.skip] || []);
    on = d[K.on] !== false;
    autoSend = d[K.send] !== false;   // on unless you switched it off
    autoLog = d[K.log] !== false;
    seeMore = d[K.more] !== false;
    readPics = d[K.ocr] !== false;
    saved = new Set([...(d[TM.LEADS_KEY] || []), ...(d[K.book] || [])].flatMap(keysOfLead));
  }

  /* ---------- reading a post ---------- */
  function decodeLink(href) {
    try {
      const u = new URL(href, location.href);
      if (/l\.facebook\.com$/.test(u.hostname)) return decodeURIComponent(u.searchParams.get('u') || '');
      return u.href;
    } catch (e) { return ''; }
  }

  function groupName() {
    const h = [...document.querySelectorAll('h1')].map(x => x.innerText.trim()).filter(Boolean);
    return h[h.length - 1] || document.title.replace(/\s*\|\s*Facebook.*$/i, '').trim();
  }

  // place-name patterns, built once, longest names first ("Pretoria North" before "Pretoria")
  let PLACES = null;
  const areaCache = new Map();
  function guessArea(text) {
    if (typeof SA === 'undefined' || !text) return '';
    if (areaCache.has(text)) return areaCache.get(text);
    if (!PLACES) PLACES = SA.all.concat(
        // the big cities themselves ("Durban", "Johannesburg"), plus common short names
        SA.provinces.flatMap(pr => pr.metros.map(m => { const n = m.name.replace(/\s*\(.*\)$/, ''); return { id: n, name: n, kind: 'town' }; })),
        [['Joburg', 'Johannesburg'], ['Jozi', 'Johannesburg'], ['PTA', 'Pretoria'], ['JHB', 'Johannesburg'], ['CPT', 'Cape Town'], ['DBN', 'Durban'], ['PE', 'Gqeberha'], ['East Rand', 'Ekurhuleni'], ['West Rand', 'West Rand']]
          .map(([n, id]) => ({ id, name: n, kind: 'alias' }))
      ).filter(p => p.name.length >= 2).sort((a, b) => b.name.length - a.name.length)
      .map(p => ({ p, re: new RegExp('(^|[^a-zA-Z])' + p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-zA-Z]|$)', p.name.length <= 3 ? '' : 'i') }));
    const hit = PLACES.find(x => x.re.test(text));
    const out = hit ? (hit.p.kind === 'suburb' || hit.p.kind === 'alias' ? hit.p.id : hit.p.name) : '';
    if (areaCache.size > 500) areaCache.clear();
    areaCache.set(text, out);
    return out;
  }

  function guessIndustry(text) {
    for (const [name, re] of INDUSTRIES) if (re.test(text)) return name;
    return '';
  }

  /* A business name written in the advert, e.g. "Sipho's Plumbing" or "ABC Builders (Pty) Ltd". */
  function nameFromText(text) {
    text = plain(text);
    // a short ALL-CAPS first line is usually the business name: "NOMSA'S CAKES 🎂"
    const line = (text.split('\n').map(s => s.trim()).find(Boolean) || '').replace(/[^\p{L}\p{N}'&().\- ]/gu, ' ').replace(/\s+/g, ' ').trim();
    // the run of ALL-CAPS words at the start of the advert
    const caps = [];
    for (const w of line.split(' ')) { if (/\p{L}/u.test(w) && w === w.toUpperCase() && !/^\d/.test(w)) caps.push(w); else break; }
    const first = caps.join(' ').slice(0, 40).trim();
    const notName = /^(HELLO|HI|HEY|GOOD (MORNING|DAY|AFTERNOON|EVENING)|ATTENTION|NOTICE|URGENT|FOR SALE|SPECIALS?|PROMO(TION)?|WANTED|NEW|SALE|HIRING|DM|INBOX|CALL|WHATSAPP|AVAILABLE|OPEN)\b/;
    if (first.length >= 4 && /\p{Lu}{2}/u.test(first) && !notName.test(first))
      return first.toLowerCase().replace(/(^|[\s(&-])\p{L}/gu, c => c.toUpperCase()).replace(/\b(Pty|Ltd|Cc)\b/gi, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
    const m = text.match(/\b([A-Z][\w'&]*(?:[ \t]+[A-Z&][\w'&]*){0,4}[ \t]+(?:\(Pty\)[ \t]*Ltd|Pty[ \t]*Ltd|Holdings|Enterprises?|Trading|Solutions|Services|Construction|Plumbing|Electrical|Projects|Group|Studios?|Salon|Cleaning|Catering|Motors|Logistics|Designs?|Beauty|Hair|Bakery|Kitchens?|Repairs?|Transport|Security|Supplies|Auto|Spares))\b/);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  }

  /* Adverts often write numbers in fancy ways: 𝟎𝟕𝟐 (bold letters), 0️⃣7️⃣2️⃣ (emoji),
     O72 (letter O), 072-345-6789, 072 34 56 789, +27 (0)72 345 6789 … Make them plain first. */
  function plain(t) {
    return String(t || '').normalize('NFKC')
      .replace(/[️⃣​-‍⁠]/g, '')
      .replace(/(?<![A-Za-z])[Oo](?=[\s.\-]?\d{2})/g, '0');
  }
  // 0 + 9 digits, or 27 + 9 digits, with any spaces / dots / dashes / brackets between digits
  const PHONE_RE = /(?<![\d+])(?:\+\s?|00)?(?:27|0)(?:[\s.\-–—()\/]{0,3}\d){9}(?![\s.\-]?\d)/g;
  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

  function phonesIn(text) {
    return (plain(text).match(PHONE_RE) || []).map(TM.normPhone).filter(p => /^0[1-8]\d{8}$/.test(p));
  }

  /* Facebook describes every picture for blind users, and for adverts that description
     usually contains the words printed on the picture:
     May be an image of text that says 'PLUMBER 24/7 CALL 072 345 6789'. */
  function imageText(art) {
    return [...art.querySelectorAll('img[alt]')]
      .filter(i => { const c = i.closest('[role="article"]'); return !c || c === art; })
      .map(i => {
        const a = i.getAttribute('alt') || '';
        const m = a.match(/(?:text that says|text which says|that says)[\s:]*["“'‘]?([\s\S]+?)["”'’]?\s*$/i);
        return m ? m[1].trim() : '';
      })
      .filter(Boolean).concat(art.dataset && art.dataset.tmOcr ? [art.dataset.tmOcr] : []).join('\n');
  }

  /* ---------- reading the pictures ourselves ----------
     Facebook rarely describes advert pictures, so the words on them (often the phone number)
     are read by the extension's own picture reader, on this computer. Only for posts with
     no number in the text, one post at a time. */
  function pictureUrls(art) {
    return [...new Set([...art.querySelectorAll('img')]
      .filter(i => { const c = i.closest('[role="article"]'); return !c || c === art; })
      .filter(i => { const r = i.getBoundingClientRect(); return r.width >= 140 && r.height >= 100; })
      .map(i => i.currentSrc || i.src)
      .filter(u => /^https:\/\/[^/]*(fbcdn\.net|facebook\.com)\//.test(u)))].slice(0, 4);
  }
  const ocrQueue = [];
  let ocrBusy = false;
  function wantOcr(art) {
    if (art.dataset.tmOcrState || !pictureUrls(art).length) return false;
    art.dataset.tmOcrState = 'wait';
    ocrQueue.push(art);
    nextOcr();
    return true;
  }
  async function ocrPost(art) {
    const urls = pictureUrls(art);
    if (!urls.length) { art.dataset.tmOcrState = 'none'; return ''; }
    art.dataset.tmOcrState = 'busy';
    updateChip(art);
    let r;
    try { r = await chrome.runtime.sendMessage({ cmd: 'ocr', urls }); } catch (e) { r = { error: e.message }; }
    const text = r && r.results ? r.results.map(x => x.text).filter(Boolean).join('\n') : '';
    art.dataset.tmOcr = text.slice(0, 2000);
    art.dataset.tmOcrState = r && r.error ? 'fail' : 'done';
    delete art.dataset.tmFb;   // look at this post again with the picture's words
    return text;
  }
  async function nextOcr() {
    if (ocrBusy) return;
    // the post nearest your screen first
    ocrQueue.sort((a, b) => Math.abs(a.getBoundingClientRect().top) - Math.abs(b.getBoundingClientRect().top));
    const art = ocrQueue.shift();
    if (!art) return;
    ocrBusy = true;
    try { if (art.isConnected) await ocrPost(art); } finally { ocrBusy = false; schedule(); nextOcr(); }
  }

  function postText(art, who) {
    // read from the page itself so line breaks survive, then cut out the comments and our bar
    let text = art.innerText || '';
    art.querySelectorAll('[role="article"], .tm-fb-bar, form, [role="textbox"]').forEach(x => {
      const t = x.innerText;
      if (t) text = text.replace(t, '');
    });
    text = text.replace(/\n{2,}/g, '\n').trim();
    if (who && text.startsWith(who)) text = text.slice(who.length).trim();
    return text;
  }

  // Facebook's own words around a post that are not part of the advert
  const CHROME_LINES = /^(like|comment|share|send|reply|follow|join|see more|see less|see translation|write a comment.*|most relevant|all comments|top fan|admin|moderator|author|\d+[smhdw]|\d+\s*(comments?|shares?|reactions?)|just now|yesterday.*|·|…|\.\.\.|edited)$/i;

  function describe(text) {
    return text.split('\n').map(s => s.trim()).filter(s => s && !CHROME_LINES.test(s)).join('\n').slice(0, 1200);
  }

  function readPost(art) {
    // the poster: first name in the post's header
    const head = art.querySelector('h2, h3, h4, strong');
    const who = head ? head.innerText.split('\n')[0].trim() : '';
    let whoUrl = '';
    const whoLink = head && (head.closest('a') || head.querySelector('a'));
    if (whoLink) whoUrl = decodeLink(whoLink.getAttribute('href')).split('?')[0];

    const own = postText(art, who);
    // words Facebook itself read out of the advert's pictures
    const imgText = imageText(art);
    const text = imgText ? own + '\n' + imgText : own;
    const desc = describe(own) + (imgText ? '\n[Text in the picture] ' + imgText.replace(/\n/g, ' ') : '');

    // links in the post itself, not in the comments under it
    const links = [...art.querySelectorAll('a[href]')].filter(a => { const c = a.closest('[role="article"]'); return !c || c === art; })
      .map(a => decodeLink(a.getAttribute('href'))).filter(Boolean);
    const waLinks = links.map(u => (u.match(/wa\.me\/\+?(\d{9,12})|whatsapp\.com\/send\/?\?phone=\+?(\d{9,12})/) || []).slice(1).find(Boolean)).filter(Boolean);
    const telLinks = links.filter(u => /^tel:/i.test(u)).map(u => u.slice(4));
    const phones = [...new Set([...phonesIn(text), ...waLinks.map(TM.normPhone), ...telLinks.map(TM.normPhone)].filter(p => /^0[1-8]\d{8}$/.test(p)))];
    const emails = [...new Set([...(plain(text).match(EMAIL_RE) || []), ...links.filter(u => /^mailto:/i.test(u)).map(u => u.slice(7).split('?')[0])]
      .map(e => e.toLowerCase()))];
    const website = links.find(u => /^https?:/.test(u) && !SOCIAL.test(u)) || '';
    const socials = [...new Set(links.filter(u => /instagram\.com|tiktok\.com|linktr\.ee/i.test(u)).map(u => u.split('?')[0]))];
    const postUrl = (links.find(u => /\/groups\/[^/]+\/(posts|permalink)\/\d+|story_fbid=|\/posts\/\d+/.test(u)) || '').split('?')[0];
    const whatsapp = TM.normPhone(waLinks[0] || '') || phones.find(TM.isMobile) || '';
    const phone = phones.find(TM.isMobile) || phones[0] || '';
    return {
      who, whoUrl, text, desc, imgText, phones, phone, whatsapp, emails, website, socials, postUrl,
      business: nameFromText(own) || (imgText ? nameFromText(imgText) : ''),
      industry: guessIndustry(text),
      area: guessArea(text) || guessArea(groupName()),
      hasContact: !!(phone || emails.length)
    };
  }

  const keysOf = p => [...p.phones, ...p.emails].filter(Boolean);
  const isSaved = p => keysOf(p).some(k => saved.has(k));
  const isSkipped = p => keysOf(p).some(k => skipped.has(k));

  /* Top-level posts only (comments are articles inside articles). */
  function posts() {
    // Newer Facebook marks feed posts with aria-posinset and only comments as articles.
    const feedItems = [...document.querySelectorAll('[role="feed"] [aria-posinset]')].filter(a => !a.parentElement.closest('[aria-posinset]'));
    if (feedItems.length) return feedItems;
    return [...document.querySelectorAll('[role="article"]')].filter(a => !a.parentElement.closest('[role="article"]'));
  }

  /* ---------- "See more" on long posts ---------- */
  function seeMoreButton(art) {
    return [...art.querySelectorAll('[role="button"], span, div')].find(b => {
      if (b.children.length > 1) return false;
      const t = (b.innerText || '').trim();
      if (!/^(…\s*)?(see more|sien meer|bona okwengeziwe)$/i.test(t)) return false;
      const c = b.closest('[role="article"]');
      return !c || c === art;   // not in a comment
    });
  }
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > -100 && r.top < innerHeight + 300; };
  let opening = false;
  function openNextSeeMore(list) {
    if (!seeMore || opening) return;
    const art = list.find(a => !a.dataset.tmMore && inView(a) && seeMoreButton(a));
    if (!art) return;
    opening = true;
    art.dataset.tmMore = '1';
    // a short, uneven pause, like a person reading
    setTimeout(() => {
      try { const b = seeMoreButton(art); if (b) b.click(); } catch (e) {}
      opening = false;
      schedule();
    }, 350 + Math.random() * 650);
  }

  /* ---------- the bar under each advert ---------- */
  function barHtml(p, done) {
    const line = (icon, v) => v ? '<span class="tm-fb-kv">' + icon + ' ' + esc(v) + '</span>' : '';
    return '<div class="tm-fb-row"><span class="tm-fb-logo">TM</span>' +
      line('👤', p.who) + line('🏢', p.business) + line('🏷️', p.industry) + line('📍', p.area) +
      '<span class="tm-fb-acts"><button class="tm-fb-edit" title="Check or fix the details, then log">✍ Edit</button>' +
      (done ? '<span class="tm-fb-done">Logged ✓</span>' : '<button class="tm-fb-save">Save lead</button>') +
      '<button class="tm-fb-del" title="Not a lead: delete this log and never log it again">✕</button></span></div>' +
      '<div class="tm-fb-row">' + line('📞', p.phones.join(', ')) + line('💬', p.whatsapp ? 'WhatsApp ' + p.whatsapp : '') +
      line('✉️', p.emails.join(', ')) + line('🌐', p.website || 'no website') +
      (p.imgText && phonesIn(p.imgText).length ? '<span class="tm-fb-kv">🖼️ number read from the picture</span>' : '') + '</div>';
  }

  /* Posts with no number we could read (often the number is only in a picture):
     a small "log by hand" button, so you can type it in. */
  function addChip(art) {
    if (art.querySelector(':scope > .tm-fb-bar')) { updateChip(art); return; }
    const chip = document.createElement('div');
    chip.className = 'tm-fb-bar tm-fb-chip';
    chip.innerHTML = '<span class="tm-fb-logo">TM</span><span class="tm-fb-muted"></span><button class="tm-fb-pic">🖼️ Read picture</button><button class="tm-fb-edit">✍ Log by hand</button>';
    chip.querySelector('.tm-fb-edit').onclick = e => { e.preventDefault(); e.stopPropagation(); openForm(readPost(art), art); };
    chip.querySelector('.tm-fb-pic').onclick = async e => {
      e.preventDefault(); e.stopPropagation();
      delete art.dataset.tmOcrState;
      const i = ocrQueue.indexOf(art); if (i >= 0) ocrQueue.splice(i, 1);
      await ocrPost(art); schedule();
    };
    art.appendChild(chip);
    updateChip(art);
  }
  function updateChip(art) {
    const chip = art.querySelector(':scope > .tm-fb-chip');
    if (!chip || chip.dataset.sig === 'skip') return;
    const st = art.dataset.tmOcrState || '';
    const pics = st ? st !== 'none' : pictureUrls(art).length > 0;
    const msg = st === 'wait' ? 'No number in the text. 🖼️ Waiting to read the picture…'
      : st === 'busy' ? 'No number in the text. 🖼️ Reading the picture…'
      : st === 'done' ? 'No number in the text or the picture.'
      : st === 'fail' ? 'No number in the text. The picture could not be read.'
      : 'No number found in the text.';
    const m = chip.querySelector('.tm-fb-muted'); if (m && m.textContent !== msg) m.textContent = msg;
    const b = chip.querySelector('.tm-fb-pic');
    if (b) b.style.display = pics && st !== 'wait' && st !== 'busy' && st !== 'done' ? '' : 'none';
  }

  function scan() {
    if (!on || !isGroup()) { clearBars(); return; }
    const list = posts();
    let count = 0;
    const toLog = [];
    for (const art of list) {
      if (art.dataset.tmFb === 'none' && !(seeMore && seeMoreButton(art))) { updateChip(art); continue; }
      const p = readPost(art);
      // wait for "See more" to open before deciding / logging
      const waiting = seeMore && !art.dataset.tmMore && seeMoreButton(art);
      if (!p.hasContact) {
        if (!waiting && (p.text.length > 40 || art.querySelector('img[alt]'))) {
          art.dataset.tmFb = 'none';
          if (readPics && !p.emails.length) wantOcr(art);
          addChip(art);
        }
        continue;
      }
      const chip = art.querySelector(':scope > .tm-fb-chip');
      if (chip) chip.remove();
      let bar = art.querySelector(':scope > .tm-fb-bar');
      // deleted with ✕: show a small "removed" line with undo, never log it
      if (isSkipped(p)) {
        if (!bar) { bar = document.createElement('div'); art.appendChild(bar); }
        if (bar.dataset.sig !== 'skip') {
          bar.className = 'tm-fb-bar tm-fb-chip';
          bar.dataset.sig = 'skip';
          bar.innerHTML = '<span class="tm-fb-logo">TM</span><span class="tm-fb-muted">Removed: not a lead.</span><button class="tm-fb-edit">↩ Undo</button>';
          bar.querySelector('button').onclick = async e => { e.preventDefault(); e.stopPropagation(); await unskip(keysOf(readPost(art))); bar.dataset.sig = ''; schedule(); };
        }
        art.dataset.tmFb = 'ad';
        continue;
      }
      if (bar && bar.dataset.sig === 'skip') { bar.className = 'tm-fb-bar'; bar.dataset.sig = ''; }
      count++;
      const done = isSaved(p);
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'tm-fb-bar';
        art.appendChild(bar);
      }
      const sig = keysOf(p).join(',') + '|' + done + '|' + p.who + '|' + p.business + '|' + p.website;
      if (bar.dataset.sig !== sig) {
        bar.dataset.sig = sig;
        bar.innerHTML = barHtml(p, done);
        const btn = bar.querySelector('.tm-fb-save');
        if (btn) btn.onclick = e => { e.preventDefault(); e.stopPropagation(); saveLeads([readPost(art)]); };
        bar.querySelector('.tm-fb-edit').onclick = e => { e.preventDefault(); e.stopPropagation(); openForm(readPost(art), art); };
        bar.querySelector('.tm-fb-del').onclick = e => { e.preventDefault(); e.stopPropagation(); removeLog(keysOf(readPost(art))); };
      }
      art.dataset.tmFb = 'ad';
      if (autoLog && !done && !waiting) toLog.push(p);
    }
    found = count;
    if (toLog.length) saveLeads(toLog, true);
    openNextSeeMore(list);
    renderPanel();
  }

  function clearBars() {
    document.querySelectorAll('.tm-fb-bar').forEach(b => b.remove());
    document.querySelectorAll('[data-tm-fb]').forEach(a => delete a.dataset.tmFb);
    if (panel) panel.style.display = isGroup() ? '' : 'none';
    if (panel && isGroup()) renderPanel();
  }

  /* ---------- saving (the leads list) + the Facebook log (for CSV export) ---------- */
  let saving = Promise.resolve();
  function saveLeads(list, opts) {
    saving = saving.then(() => doSave(list, opts)).catch(e => console.warn('TM save', e));
    return saving;
  }
  function makeRec(p, g, keys) {
    return {
        key: 'fbg:' + keys[0],
        name: p.business || p.who || 'Facebook advertiser',
        contact_person: p.who,
        contact_url: p.whoUrl,
        phone: p.phone,
        whatsapp: p.whatsapp,
        other_phones: p.phones.filter(x => x !== p.phone),
        emails: p.emails,
        category: p.industry,
        area: p.area,
        website: p.website || '',
        socials: p.socials,
        maps_url: '', address: '',
        group: g,
        post_url: p.postUrl,
        search: 'Facebook group: ' + g + (p.postUrl ? ' · ' + p.postUrl : ''),
        post_text: p.desc,
        // advertising but no proper website = a hot lead for a website
        score: p.website ? 'Warm' : 'Hot',
        found_at: new Date().toISOString(), sent: false, source: 'Facebook',
        manual: !!p.manual
      };
  }

  /* opts.quiet: no "already logged" message. opts.replace: a hand-checked lead replaces
     the one already logged with the same number (if it has not gone to the CRM yet). */
  async function doSave(list, opts) {
    opts = opts === true ? { quiet: true } : (opts || {});
    const d = await S.get([TM.LEADS_KEY, K.book]);
    const all = d[TM.LEADS_KEY] || [];
    const book = d[K.book] || [];
    const g = groupName();
    let added = 0, updated = 0;
    for (const p of list) {
      const keys = keysOf(p);
      if (!keys.length) continue;
      if (keys.some(k => saved.has(k))) {
        if (!opts.replace) continue;
        const hit = l => keysOfLead(l).some(k => keys.includes(k));
        const old = all.find(hit);
        if (old && old.sent) { toast('Already sent to the CRM. Change it there.'); continue; }
        const rec = makeRec(p, g, keys);
        if (old) { rec.found_at = old.found_at; Object.keys(old).forEach(k => delete old[k]); Object.assign(old, rec); }
        else all.unshift(rec);
        const ob = book.find(hit);
        if (ob) { Object.keys(ob).forEach(k => delete ob[k]); Object.assign(ob, rec); } else book.unshift(rec);
        keys.forEach(k => saved.add(k));
        updated++;
        continue;
      }
      keys.forEach(k => saved.add(k));
      const rec = makeRec(p, g, keys);
      all.unshift(rec);
      book.unshift(rec);
      added++;
    }
    if (!added && !updated) { if (!opts.quiet && !opts.replace) toast('Already logged'); return; }
    if (updated && !added) {
      await S.set({ [TM.LEADS_KEY]: all, [K.book]: book });
      toast('Lead updated ✓');
      schedule();
      return;
    }
    if (book.length > 3000) book.length = 3000;
    await S.set({ [TM.LEADS_KEY]: all, [K.book]: book });
    loggedNow += added;
    toast(added + ' advert' + (added > 1 ? 's' : '') + ' logged' + (autoSend ? ', sending to CRM…' : ''));
    if (autoSend) { try { await chrome.runtime.sendMessage({ cmd: 'send' }); } catch (e) {} }
    schedule();
  }

  async function saveAllOnScreen() {
    const list = posts().filter(a => a.dataset.tmFb === 'ad').map(readPost).filter(p => p.hasContact && !isSaved(p));
    if (!list.length) return toast('Nothing new on screen. Scroll down for more posts.');
    saveLeads(list);
  }

  async function exportCsv() {
    const book = (await S.get(K.book))[K.book] || [];
    if (!book.length) return toast('Nothing logged yet');
    const cols = [['Found', r => r.found_at], ['Group', r => r.group], ['Posted by', r => r.contact_person], ['Business', r => r.name],
      ['What they do', r => r.post_text], ['Phone', r => r.phone], ['WhatsApp', r => r.whatsapp], ['Other numbers', r => (r.other_phones || []).join(' ')],
      ['Email', r => (r.emails || []).join(' ')], ['Website', r => r.website], ['Industry', r => r.category], ['Area', r => r.area],
      ['Facebook profile', r => r.contact_url], ['Post link', r => r.post_url], ['Sent to CRM', r => r.sent ? 'yes' : '']];
    const csv = [cols.map(c => c[0]).join(',')].concat(book.map(r => cols.map(c => TM.csvEscape(c[1](r))).join(','))).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = 'facebook-adverts-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.documentElement.appendChild(a); a.click(); a.remove();
  }

  /* ---------- deleting a log (e.g. someone just selling an item) ---------- */
  async function removeLog(keys) {
    keys = keys.filter(Boolean);
    if (!keys.length) return;
    const d = await S.get([TM.LEADS_KEY, K.book, K.skip]);
    const hit = l => keysOfLead(l).some(k => keys.includes(k));
    const all = d[TM.LEADS_KEY] || [];
    const wasSent = all.some(l => hit(l) && l.sent);
    const skip = new Set(d[K.skip] || []);
    keys.forEach(k => { skip.add(k); skipped.add(k); saved.delete(k); });
    await S.set({
      [TM.LEADS_KEY]: all.filter(l => !hit(l) || l.sent),
      [K.book]: (d[K.book] || []).filter(l => !hit(l)),
      [K.skip]: [...skip].slice(-5000)
    });
    loggedNow = Math.max(0, loggedNow - 1);
    toast(wasSent ? 'Removed from the log. It was already sent to the CRM, so delete it there too.' : 'Removed ✕');
    schedule();
  }
  async function unskip(keys) {
    const skip = new Set((await S.get(K.skip))[K.skip] || []);
    keys.forEach(k => { skip.delete(k); skipped.delete(k); });
    await S.set({ [K.skip]: [...skip] });
  }

  /* ---------- logging by hand ---------- */
  function emptyPost() {
    return { who: '', whoUrl: '', text: '', desc: '', imgText: '', phones: [], phone: '', whatsapp: '', emails: [], website: '', socials: [], postUrl: '', business: '', industry: '', area: guessArea(groupName()) };
  }
  // a piece of text you highlighted with the mouse, on top of what the post around it says
  function fromText(sel, base) {
    const p = Object.assign(emptyPost(), base || {});
    const ph = phonesIn(sel);
    const em = (plain(sel).match(EMAIL_RE) || []).map(e => e.toLowerCase());
    if (ph.length) { p.phones = ph; p.phone = ph.find(TM.isMobile) || ph[0]; p.whatsapp = ph.find(TM.isMobile) || p.whatsapp; }
    if (em.length) p.emails = em;
    p.business = nameFromText(sel) || p.business;
    p.industry = guessIndustry(sel) || p.industry;
    p.area = guessArea(sel) || p.area;
    p.desc = sel.slice(0, 1200);
    return p;
  }

  function closeForm() {
    const f = document.getElementById('tm-fb-form');
    if (f) f.remove();
    if (panel) panel.style.visibility = '';
  }

  function openForm(p, art) {
    closeForm();
    p = Object.assign(emptyPost(), p || {});
    const f = document.createElement('div');
    f.id = 'tm-fb-form';
    const field = (name, label, attrs) => '<label>' + label + '<input name="' + name + '" ' + (attrs || '') + '></label>';
    f.innerHTML =
      '<div class="tm-fb-top"><b>✍ Log this lead</b><button data-x title="Close">✕</button></div>' +
      '<div class="tm-fb-fbody">' +
      '<div class="tm-fb-muted">Check the details. If the number is only in the picture, type it in. A phone, WhatsApp or email is needed.</div>' +
      field('who', 'Posted by') + field('business', 'Business name') +
      field('phone', 'Phone', 'inputmode="tel" placeholder="e.g. 072 345 6789"') +
      field('whatsapp', 'WhatsApp (if different)', 'inputmode="tel"') +
      field('other', 'Other numbers') + field('email', 'Email') + field('website', 'Website') +
      '<div class="tm-fb-two">' + field('industry', 'Industry', 'list="tm-fb-inds"') + field('area', 'Area') + '</div>' +
      '<label>What they do<textarea name="desc" rows="5"></textarea></label>' +
      '<datalist id="tm-fb-inds">' + INDUSTRIES.map(i => '<option value="' + esc(i[0]) + '">').join('') + '</datalist>' +
      (art && pictureUrls(art).length ? '<button data-pic class="tm-fb-picbtn">🖼️ Read the words on the picture</button>' : '') +
      '<div class="tm-fb-err"></div>' +
      '<div class="tm-fb-btns"><button data-save class="tm-fb-main">Save lead</button><button data-x>Cancel</button></div>' +
      '</div>';
    const set = (n, v) => { f.querySelector('[name="' + n + '"]').value = v || ''; };
    set('who', p.who); set('business', p.business || p.who); set('phone', p.phone);
    set('whatsapp', p.whatsapp && p.whatsapp !== p.phone ? p.whatsapp : '');
    set('other', p.phones.filter(x => x !== p.phone && x !== p.whatsapp).join(', '));
    set('email', p.emails.join(', ')); set('website', p.website); set('industry', p.industry); set('area', p.area);
    set('desc', p.desc);
    // keep Facebook's keyboard shortcuts away from what you type here
    ['keydown', 'keyup', 'keypress'].forEach(t => f.addEventListener(t, e => { e.stopPropagation(); if (t === 'keydown' && e.key === 'Escape') closeForm(); }));
    f.addEventListener('click', e => {
      if (e.target.closest('[data-x]')) { e.preventDefault(); closeForm(); }
      if (e.target.closest('[data-save]')) { e.preventDefault(); saveForm(f, p); }
      const pb = e.target.closest('[data-pic]');
      if (pb && art) {
        e.preventDefault();
        pb.disabled = true; pb.textContent = '🖼️ Reading the picture…';
        delete art.dataset.tmOcrState;
        ocrPost(art).then(text => {
          if (!f.isConnected) return;
          if (!text) { pb.textContent = 'No words found on the picture'; return; }
          pb.textContent = '✓ Picture read: empty boxes filled in';
          const np = readPost(art);
          const fill = (n, v) => { const el = f.querySelector('[name="' + n + '"]'); if (el && !el.value.trim() && v) el.value = v; };
          fill('phone', np.phone); fill('whatsapp', np.whatsapp !== np.phone ? np.whatsapp : '');
          fill('other', np.phones.filter(x => x !== np.phone && x !== np.whatsapp).join(', '));
          fill('email', np.emails.join(', ')); fill('business', np.business); fill('industry', np.industry); fill('area', np.area);
          const d = f.querySelector('[name="desc"]');
          if (d && !d.value.includes('[Text in the picture]')) d.value = (d.value ? d.value + '\n' : '') + '[Text in the picture] ' + text.replace(/\n/g, ' ');
          schedule();
        });
      }
    });
    document.documentElement.appendChild(f);
    if (panel) panel.style.visibility = 'hidden';
    const first = f.querySelector(p.phone ? '[name="business"]' : '[name="phone"]');
    if (first) first.focus();
  }

  async function saveForm(f, base) {
    const val = n => f.querySelector('[name="' + n + '"]').value.trim();
    const numsFrom = s => { const found = phonesIn(s); const one = TM.normPhone(s); return found.length ? found : (/^0[1-8]\d{8}$/.test(one) ? [one] : []); };
    const main = numsFrom(val('phone'));
    const wa = numsFrom(val('whatsapp'))[0] || '';
    const others = val('other').split(/[,;\/]| or /i).flatMap(numsFrom);
    const phones = [...new Set([...main, ...(wa ? [wa] : []), ...others])];
    const emails = (val('email').match(EMAIL_RE) || []).map(e => e.toLowerCase());
    const err = f.querySelector('.tm-fb-err');
    if (val('phone') && !main.length) { err.textContent = 'That phone number does not look right (10 digits, e.g. 072 345 6789).'; return; }
    if (!phones.length && !emails.length) { err.textContent = 'Type a phone, WhatsApp or email first.'; return; }
    const phone = main.find(TM.isMobile) || main[0] || phones[0] || '';
    const p = {
      who: val('who'), whoUrl: base.whoUrl, business: val('business'), phones, phone,
      whatsapp: wa || (TM.isMobile(phone) ? phone : ''), emails, website: val('website'), socials: base.socials || [],
      postUrl: base.postUrl, desc: val('desc'), industry: val('industry'), area: val('area'), manual: true
    };
    await unskip(keysOf(p));
    closeForm();
    saveLeads([p], { replace: true });
  }

  /* ---------- pick a post with the mouse ---------- */
  let picking = false, hoverEl = null, mouseX = 0, mouseY = 0;
  function targetAt(el) {
    if (!el || !el.closest || el.closest('#tm-fb-panel, #tm-fb-form')) return null;
    const post = posts().find(a => a.contains(el));
    if (post) return post;
    // not inside a post we know: take the nearest block of text around the mouse
    let n = el;
    for (let i = 0; i < 8 && n && n.parentElement && n !== document.body; i++) {
      if (n.getBoundingClientRect().height > 100 && (n.innerText || '').trim().length > 30) return n;
      n = n.parentElement;
    }
    return el;
  }
  function highlight(t) {
    if (hoverEl === t) return;
    if (hoverEl) hoverEl.classList.remove('tm-fb-hl');
    hoverEl = t;
    if (t) t.classList.add('tm-fb-hl');
  }
  function startPick() {
    picking = true;
    document.documentElement.classList.add('tm-fb-picking');
    toast('Point at the advert and click it. Esc to cancel.');
    highlight(targetAt(document.elementFromPoint(mouseX, mouseY)));
  }
  function stopPick() {
    picking = false;
    document.documentElement.classList.remove('tm-fb-picking');
    highlight(null);
  }
  document.addEventListener('mousemove', e => {
    mouseX = e.clientX; mouseY = e.clientY;
    if (picking) highlight(targetAt(e.target));
  }, true);
  ['mousedown', 'mouseup', 'click'].forEach(type => document.addEventListener(type, e => {
    if (!picking || !e.target.closest || e.target.closest('#tm-fb-panel, #tm-fb-form')) return;
    e.preventDefault(); e.stopPropagation();
    if (type !== 'click') return;
    const t = targetAt(e.target);
    stopPick();
    if (t) openForm(readPost(t), t);
  }, true));
  document.addEventListener('keydown', e => {
    if (e.target && e.target.closest && e.target.closest('#tm-fb-form')) return;
    if (e.key === 'Escape' && picking) { stopPick(); return; }
    // Alt+L: log the text you highlighted, or the post under the mouse
    if (e.altKey && !e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
      if (!isGroup()) return;
      e.preventDefault(); e.stopPropagation();
      const s = getSelection();
      const sel = String(s || '').trim();
      const anchor = sel && s.anchorNode ? (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement) : document.elementFromPoint(mouseX, mouseY);
      const t = targetAt(anchor);
      const base = t ? readPost(t) : emptyPost();
      openForm(sel ? fromText(sel, base) : base, t);
    }
  }, true);

  /* ---------- floating panel ---------- */
  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'tm-fb-panel';
    document.documentElement.appendChild(panel);
    panel.addEventListener('click', async e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'all') saveAllOnScreen();
      if (act === 'csv') exportCsv();
      if (act === 'pick') picking ? stopPick() : startPick();
      if (act === 'add') openForm(emptyPost());
      if (act === 'del') {
        const r = ((await S.get(K.book))[K.book] || [])[+b.dataset.i];
        if (r) removeLog(keysOfLead(r));
      }
      if (act === 'send') { try { await chrome.runtime.sendMessage({ cmd: 'send' }); toast('Sending to CRM…'); } catch (er) { toast('Open the extension once, then try again'); } }
      if (act === 'min') { panel.classList.toggle('tm-min'); }
      if (act === 'off') { on = !on; await S.set({ [K.on]: on }); on ? scan() : clearBars(); renderPanel(); }
    });
    panel.addEventListener('change', async e => {
      const t = e.target;
      if (t.id === 'tm-fb-auto') { autoSend = t.checked; await S.set({ [K.send]: autoSend }); }
      if (t.id === 'tm-fb-log') { autoLog = t.checked; await S.set({ [K.log]: autoLog }); schedule(); }
      if (t.id === 'tm-fb-more') { seeMore = t.checked; await S.set({ [K.more]: seeMore }); schedule(); }
      if (t.id === 'tm-fb-pics') { readPics = t.checked; await S.set({ [K.ocr]: readPics }); if (!readPics) ocrQueue.length = 0; schedule(); }
    });
  }

  let panelBusy = false;
  async function renderPanel() {
    if (!panel) buildPanel();
    panel.style.display = isGroup() ? '' : 'none';
    if (!isGroup() || panelBusy) return;
    panelBusy = true;
    try {
      const d = await S.get([TM.LEADS_KEY, K.book]);
      const unsent = (d[TM.LEADS_KEY] || []).filter(l => !l.sent).length;
      const book = d[K.book] || [];
      const last = book.slice(0, 5).map((r, i) => '<li><span><b>' + esc(r.name) + '</b> ' + esc(r.phone || (r.emails || [])[0] || '') + '</span>' +
        '<button data-act="del" data-i="' + i + '" title="Delete this log">✕</button></li>').join('');
      const box = (id, v, label) => '<label><input type="checkbox" id="' + id + '"' + (v ? ' checked' : '') + '> ' + label + '</label>';
      panel.innerHTML =
        '<div class="tm-fb-top"><b>TM Lead Finder</b><span>' +
        '<button data-act="off" title="Pause / start">' + (on ? '⏸' : '▶') + '</button>' +
        '<button data-act="min" title="Make small">–</button></span></div>' +
        (on
          ? '<div class="tm-fb-body">' +
            '<div class="tm-fb-big"><b>' + loggedNow + '</b> logged now · <b>' + book.length + '</b> in log</div>' +
            '<div class="tm-fb-muted">📢 ' + found + ' adverts with contacts on the page · ' + unsent + ' not sent to CRM</div>' +
            (last ? '<ul class="tm-fb-last">' + last + '</ul>' : '') +
            box('tm-fb-log', autoLog, 'Log adverts automatically as I scroll') +
            box('tm-fb-more', seeMore, 'Open “See more” on long posts') +
            box('tm-fb-pics', readPics, 'Read numbers on pictures') +
            box('tm-fb-auto', autoSend, 'Send to CRM as I log') +
            '<div class="tm-fb-btns"><button data-act="pick" class="' + (picking ? 'tm-fb-on' : '') + '">🎯 Pick a post</button><button data-act="add">➕ Add by hand</button></div>' +
            '<div class="tm-fb-muted">Tip: highlight text with the mouse, then press <b>Alt+L</b>.</div>' +
            (autoLog ? '' : '<button data-act="all" class="tm-fb-main">Save all on page</button>') +
            '<div class="tm-fb-btns"><button data-act="send">Send to CRM</button><button data-act="csv">Download log (CSV)</button></div>' +
            '<div class="tm-fb-muted">Just scroll the group at a normal pace.</div></div>'
          : '<div class="tm-fb-body tm-fb-muted">Paused. Press ▶ to start logging again.</div>');
    } finally { panelBusy = false; }
  }

  let toastTimer;
  function toast(t) {
    let el = document.getElementById('tm-fb-toast');
    if (!el) { el = document.createElement('div'); el.id = 'tm-fb-toast'; document.documentElement.appendChild(el); }
    el.textContent = t;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function css() {
    const st = document.createElement('style');
    st.textContent = `
.tm-fb-bar{margin:6px 12px 10px;padding:7px 10px;border-radius:10px;background:#0f2540;color:#e8f0ff;font:13px/1.4 system-ui,sans-serif;border:1px solid #2b6cb0}
.tm-fb-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px}
.tm-fb-row + .tm-fb-row{margin-top:4px;color:#bcd3f0}
.tm-fb-logo{background:#3b82f6;color:#fff;font-weight:700;border-radius:6px;padding:1px 6px;font-size:11px}
.tm-fb-kv{white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.tm-fb-save,#tm-fb-panel button{cursor:pointer;border:0;border-radius:8px;padding:5px 10px;font:600 13px system-ui,sans-serif;background:#22c55e;color:#04210f;margin-left:auto}
.tm-fb-done{color:#86efac;font-weight:600;white-space:nowrap;margin-left:auto}
#tm-fb-panel{position:fixed;right:16px;bottom:16px;z-index:2147483646;width:270px;background:#0b1626;color:#e8f0ff;border:1px solid #2b6cb0;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.4);font:13px/1.4 system-ui,sans-serif}
#tm-fb-panel .tm-fb-top{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #1e3a5f}
#tm-fb-panel .tm-fb-top button{background:#1e3a5f;color:#e8f0ff;padding:2px 8px;margin-left:4px}
#tm-fb-panel .tm-fb-body{display:flex;flex-direction:column;gap:6px;padding:10px}
#tm-fb-panel .tm-fb-big{font-size:14px}
#tm-fb-panel .tm-fb-btns{display:flex;gap:6px}
#tm-fb-panel .tm-fb-btns button{flex:1;background:#1e3a5f;color:#e8f0ff;margin:0;padding:6px 4px;font-size:12px}
#tm-fb-panel .tm-fb-main{margin:0}
#tm-fb-panel .tm-fb-muted{color:#8aa4c4;font-size:12px}
#tm-fb-panel .tm-fb-last{margin:0;padding:6px 8px 6px 22px;background:#0f2540;border-radius:8px;font-size:12px}
#tm-fb-panel label{display:flex;gap:6px;align-items:center;font-size:12.5px;cursor:pointer}
#tm-fb-panel.tm-min .tm-fb-body{display:none}
#tm-fb-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(80px);z-index:2147483647;background:#22c55e;color:#04210f;font:600 14px system-ui,sans-serif;padding:9px 16px;border-radius:10px;transition:transform .25s}
#tm-fb-toast.show{transform:translateX(-50%) translateY(0)}
.tm-fb-acts{display:flex;gap:6px;align-items:center;margin-left:auto}
.tm-fb-acts .tm-fb-save,.tm-fb-acts .tm-fb-done{margin-left:0}
.tm-fb-edit,.tm-fb-del{cursor:pointer;border:0;border-radius:8px;padding:5px 9px;font:600 12.5px system-ui,sans-serif;background:#1e3a5f;color:#e8f0ff}
.tm-fb-del{background:#3f1d24;color:#fca5a5}
.tm-fb-pic{cursor:pointer;border:0;border-radius:8px;padding:5px 9px;font:600 12.5px system-ui,sans-serif;background:#1e3a5f;color:#e8f0ff}
#tm-fb-form .tm-fb-picbtn{cursor:pointer;border:1px dashed #22c55e;border-radius:8px;padding:7px;font:600 12.5px system-ui,sans-serif;background:#0f2540;color:#86efac}
.tm-fb-del:hover{background:#7f1d1d;color:#fff}
.tm-fb-chip{display:flex;align-items:center;gap:8px;padding:5px 10px;opacity:.85}
.tm-fb-chip .tm-fb-muted{color:#8aa4c4;flex:1}
#tm-fb-panel .tm-fb-last li{display:flex;justify-content:space-between;align-items:center;gap:6px}
#tm-fb-panel .tm-fb-last li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#tm-fb-panel .tm-fb-last button{margin:0;padding:0 6px;background:transparent;color:#fca5a5;font-size:12px}
#tm-fb-panel .tm-fb-btns button.tm-fb-on{background:#22c55e;color:#04210f}
.tm-fb-hl{outline:3px solid #22c55e !important;outline-offset:2px;border-radius:8px}
html.tm-fb-picking, html.tm-fb-picking *{cursor:crosshair !important}
#tm-fb-form{position:fixed;right:16px;top:64px;z-index:2147483647;width:330px;max-height:calc(100vh - 80px);overflow:auto;background:#0b1626;color:#e8f0ff;border:1px solid #22c55e;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.5);font:13px/1.4 system-ui,sans-serif}
#tm-fb-form .tm-fb-top{display:flex;justify-content:space-between;align-items:center;padding:9px 12px;border-bottom:1px solid #1e3a5f}
#tm-fb-form .tm-fb-top button{cursor:pointer;border:0;border-radius:8px;background:#1e3a5f;color:#e8f0ff;padding:2px 8px}
#tm-fb-form .tm-fb-fbody{display:flex;flex-direction:column;gap:7px;padding:10px 12px 12px}
#tm-fb-form label{display:flex;flex-direction:column;gap:2px;font-size:12px;color:#8aa4c4}
#tm-fb-form *{box-sizing:border-box}
#tm-fb-form .tm-fb-two label{min-width:0}
#tm-fb-form input,#tm-fb-form textarea{width:100%;min-width:0;background:#0f2540;color:#e8f0ff;border:1px solid #2b6cb0;border-radius:8px;padding:6px 8px;font:13px system-ui,sans-serif;outline:none}
#tm-fb-form input:focus,#tm-fb-form textarea:focus{border-color:#22c55e}
#tm-fb-form .tm-fb-two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#tm-fb-form .tm-fb-muted{color:#8aa4c4;font-size:12px}
#tm-fb-form .tm-fb-err{color:#fca5a5;font-size:12.5px;min-height:0}
#tm-fb-form .tm-fb-btns{display:flex;gap:8px}
#tm-fb-form .tm-fb-btns button{flex:1;cursor:pointer;border:0;border-radius:8px;padding:8px;font:600 13px system-ui,sans-serif;background:#1e3a5f;color:#e8f0ff}
#tm-fb-form .tm-fb-btns .tm-fb-main{background:#22c55e;color:#04210f}`;
    document.documentElement.appendChild(st);
  }

  /* ---------- start ---------- */
  function schedule() { clearTimeout(timer); timer = setTimeout(scan, 700); }

  (async () => {
    await loadState();
    css();
    renderPanel();
    scan();
    new MutationObserver(() => {
      if (location.href !== lastUrl) { lastUrl = location.href; clearBars(); }
      schedule();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    // scrolling alone may not change the page, so look again when you scroll
    addEventListener('scroll', schedule, { passive: true });
    chrome.storage.onChanged.addListener(ch => {
      if (ch[TM.LEADS_KEY] || ch[K.book]) renderPanel();
    });
  })();

  window.__tmFbTest = { readPost, posts, phonesIn, guessArea, guessIndustry, nameFromText, scan, saveLeads, openForm, removeLog, startPick, imageText, pictureUrls, ocrPost };
})();
