/* Facebook group finder.
   While YOU scroll a Facebook group, this reads the posts already on your screen,
   picks out the ones that advertise a business with a phone/WhatsApp number,
   and puts a small "Save" bar under each one. Nothing is clicked, scrolled,
   opened or downloaded for you, and no extra requests go to Facebook,
   so to Facebook it looks exactly like you browsing normally. */
(function () {
  if (window.__tmFb) return;
  window.__tmFb = true;

  const S = chrome.storage.local;
  const ON_KEY = 'tm_fb_on';
  const AUTO_KEY = 'tm_fb_autosend';
  const PHONE_RE = /(?:\+|00)?27[\s.\-()]*\d{2}[\s.\-()]*\d{3}[\s.\-()]*\d{4}|\b0[\s.\-()]*[1-8]\d[\s.\-()]*\d{3}[\s.\-()]*\d{4}\b/g;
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
    ['IT & Phones', /laptop|computer|phone repair|cellphone|it support|cctv|wifi|internet/i],
    ['Printing & Signage', /print|signage|branding|embroider|t-?shirt/i],
    ['Furniture & Home', /furniture|kitchen|cupboard|blinds|curtain|carpentry|upholstery/i],
    ['Retail', /shop|store|wholesale|stock available|supplier/i]
  ];

  let on = true, autoSend = false;
  let saved = new Set();   // phone numbers already in the extension's list
  let found = 0;
  let panel, timer, lastUrl = location.href;

  const isGroup = () => /\/groups\//.test(location.pathname);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function loadState() {
    const d = await S.get([ON_KEY, AUTO_KEY, TM.LEADS_KEY]);
    on = d[ON_KEY] !== false;
    autoSend = d[AUTO_KEY] === true;
    saved = new Set((d[TM.LEADS_KEY] || []).map(l => TM.normPhone(l.phone)).filter(Boolean));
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
    const m = text.match(/\b([A-Z][\w'&]*(?:[ \t]+[A-Z&][\w'&]*){0,4}[ \t]+(?:\(Pty\)[ \t]*Ltd|Pty[ \t]*Ltd|Holdings|Enterprises?|Trading|Solutions|Services|Construction|Plumbing|Electrical|Projects|Group|Studios?|Salon|Cleaning|Catering|Motors|Logistics))\b/);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  }

  function readPost(art) {
    // the poster: first link with a name in the post's header
    const head = art.querySelector('h2, h3, h4, strong');
    const who = head ? head.innerText.split('\n')[0].trim() : '';
    let whoUrl = '';
    const whoLink = head && (head.closest('a') || head.querySelector('a'));
    if (whoLink) whoUrl = decodeLink(whoLink.getAttribute('href')).split('?')[0];

    // the post text, without the comments under it
    // (read from the page itself so line breaks survive, then cut out the comments and our bar)
    let text = art.innerText || '';
    art.querySelectorAll('[role="article"], .tm-fb-bar, form, [role="textbox"]').forEach(x => {
      const t = x.innerText;
      if (t) text = text.replace(t, '');
    });
    text = text.replace(/\n{2,}/g, '\n').trim();
    if (who && text.startsWith(who)) text = text.slice(who.length).trim();

    // links in the post itself, not in the comments under it
    const links = [...art.querySelectorAll('a[href]')].filter(a => { const c = a.closest('[role="article"]'); return !c || c === art; }).map(a => decodeLink(a.getAttribute('href'))).filter(Boolean);
    const wa = links.map(u => (u.match(/wa\.me\/\+?(\d{9,12})|api\.whatsapp\.com\/send\?phone=\+?(\d{9,12})/) || []).slice(1).find(Boolean)).find(Boolean);
    const phones = [...new Set([...(text.match(PHONE_RE) || []), ...(wa ? [wa] : [])].map(TM.normPhone).filter(p => /^0\d{9}$/.test(p)))];
    const website = links.find(u => /^https?:/.test(u) && !SOCIAL.test(u)) || '';
    const postUrl = (links.find(u => /\/groups\/[^/]+\/(posts|permalink)\/\d+|story_fbid=|\/posts\/\d+/.test(u)) || '').split('?')[0];
    const mobile = phones.find(TM.isMobile);
    return {
      who, whoUrl, text, phones, phone: mobile || phones[0] || '', website, postUrl,
      name: nameFromText(text) || who,
      industry: guessIndustry(text),
      area: guessArea(text) || guessArea(groupName())
    };
  }

  /* Top-level posts only (comments are articles inside articles). */
  function posts() {
    // Newer Facebook marks feed posts with aria-posinset and only comments as articles.
    const feedItems = [...document.querySelectorAll('[role="feed"] [aria-posinset]')].filter(a => !a.parentElement.closest('[aria-posinset]'));
    if (feedItems.length) return feedItems;
    return [...document.querySelectorAll('[role="article"]')].filter(a => !a.parentElement.closest('[role="article"]'));
  }

  /* ---------- the bar under each advert ---------- */
  function barHtml(p, done) {
    const bits = [p.phone, p.industry, p.area].filter(Boolean).map(esc).join(' · ');
    return '<span class="tm-fb-logo">TM</span><span class="tm-fb-info"><b>' + esc(p.name || 'Unknown') + '</b> ' + bits +
      (p.website ? ' · 🌐 has site' : ' · no website') + '</span>' +
      (done ? '<span class="tm-fb-done">In your list ✓</span>' : '<button class="tm-fb-save">Save lead</button>');
  }

  function scan() {
    if (!on || !isGroup()) { clearBars(); return; }
    let count = 0;
    for (const art of posts()) {
      if (art.dataset.tmFb === 'none') continue;
      const p = readPost(art);
      if (!p.phone) {
        // short posts may still be loading; only give up once there is real text
        if (p.text.length > 40) art.dataset.tmFb = 'none';
        continue;
      }
      count++;
      const done = saved.has(p.phone);
      let bar = art.querySelector(':scope .tm-fb-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'tm-fb-bar';
        art.appendChild(bar);
      }
      const sig = p.phone + '|' + done + '|' + p.name;
      if (bar.dataset.sig !== sig) {
        bar.dataset.sig = sig;
        bar.innerHTML = barHtml(p, done);
        const btn = bar.querySelector('.tm-fb-save');
        if (btn) btn.onclick = e => { e.preventDefault(); e.stopPropagation(); saveLeads([readPost(art)]); };
      }
      art.dataset.tmFb = 'ad';
    }
    found = count;
    renderPanel();
  }

  function clearBars() {
    document.querySelectorAll('.tm-fb-bar').forEach(b => b.remove());
    document.querySelectorAll('[data-tm-fb]').forEach(a => delete a.dataset.tmFb);
    if (panel) panel.style.display = isGroup() ? '' : 'none';
    if (panel && isGroup()) renderPanel();
  }

  /* ---------- saving ---------- */
  async function saveLeads(list) {
    const all = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    const have = new Set(all.map(l => TM.normPhone(l.phone)).filter(Boolean));
    const g = groupName();
    let added = 0;
    for (const p of list) {
      if (!p.phone || have.has(p.phone)) continue;
      have.add(p.phone);
      all.unshift({
        key: 'fbg:' + p.phone,
        name: p.name || 'Facebook advertiser',
        phone: p.phone,
        category: p.industry,
        area: p.area,
        website: p.website || p.whoUrl || '',
        maps_url: '', address: '',
        search: 'Facebook group: ' + g + (p.postUrl ? ' · ' + p.postUrl : ''),
        post_text: p.text.slice(0, 600),
        other_phones: p.phones.filter(x => x !== p.phone),
        // advertising but no proper website = a hot lead for a website
        score: p.website ? 'Warm' : 'Hot',
        found_at: new Date().toISOString(), sent: false, source: 'Facebook'
      });
      added++;
    }
    await S.set({ [TM.LEADS_KEY]: all });
    saved = have;
    toast(added ? added + ' lead' + (added > 1 ? 's' : '') + ' saved' + (autoSend ? ', sending to CRM…' : '') : 'Already in your list');
    if (added && autoSend) { try { await chrome.runtime.sendMessage({ cmd: 'send' }); } catch (e) {} }
    scan();
  }

  async function saveAllOnScreen() {
    const list = posts().filter(a => a.dataset.tmFb === 'ad').map(readPost).filter(p => p.phone && !saved.has(p.phone));
    if (!list.length) return toast('Nothing new on screen. Scroll down for more posts.');
    saveLeads(list);
  }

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
      if (act === 'send') { try { await chrome.runtime.sendMessage({ cmd: 'send' }); toast('Sending to CRM…'); } catch (er) { toast('Open the extension once, then try again'); } }
      if (act === 'min') { panel.classList.toggle('tm-min'); }
      if (act === 'off') { on = !on; await S.set({ [ON_KEY]: on }); on ? scan() : clearBars(); renderPanel(); }
    });
    panel.addEventListener('change', async e => {
      if (e.target.id === 'tm-fb-auto') { autoSend = e.target.checked; await S.set({ [AUTO_KEY]: autoSend }); }
    });
  }

  async function renderPanel() {
    if (!panel) buildPanel();
    panel.style.display = isGroup() ? '' : 'none';
    if (!isGroup()) return;
    const leads = (await S.get(TM.LEADS_KEY))[TM.LEADS_KEY] || [];
    const unsent = leads.filter(l => !l.sent).length;
    const fromFb = leads.filter(l => String(l.key || '').startsWith('fbg:')).length;
    panel.innerHTML =
      '<div class="tm-fb-top"><b>TM Lead Finder</b><span>' +
      '<button data-act="off" title="Turn on/off">' + (on ? '⏸' : '▶') + '</button>' +
      '<button data-act="min" title="Make small">–</button></span></div>' +
      (on
        ? '<div class="tm-fb-body"><div>📢 <b>' + found + '</b> adverts with a number on screen</div>' +
          '<div class="tm-fb-muted">' + fromFb + ' saved from Facebook · ' + unsent + ' not sent to CRM yet</div>' +
          '<button data-act="all" class="tm-fb-main">Save all on screen</button>' +
          '<button data-act="send">Send to CRM</button>' +
          '<label><input type="checkbox" id="tm-fb-auto"' + (autoSend ? ' checked' : '') + '> Send to CRM as I save</label>' +
          '<div class="tm-fb-muted">Scroll the group yourself. Tap “See more” on long posts if the number is hidden.</div></div>'
        : '<div class="tm-fb-body tm-fb-muted">Paused. Press ▶ to find adverts again.</div>');
  }

  let toastTimer;
  function toast(t) {
    let el = document.getElementById('tm-fb-toast');
    if (!el) { el = document.createElement('div'); el.id = 'tm-fb-toast'; document.documentElement.appendChild(el); }
    el.textContent = t;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
  }

  function css() {
    const st = document.createElement('style');
    st.textContent = `
.tm-fb-bar{display:flex;align-items:center;gap:8px;margin:6px 12px 10px;padding:7px 10px;border-radius:10px;background:#0f2540;color:#e8f0ff;font:13px/1.35 system-ui,sans-serif;border:1px solid #2b6cb0}
.tm-fb-logo{background:#3b82f6;color:#fff;font-weight:700;border-radius:6px;padding:2px 6px;font-size:11px}
.tm-fb-info{flex:1;min-width:0}
.tm-fb-save,#tm-fb-panel button{cursor:pointer;border:0;border-radius:8px;padding:6px 10px;font:600 13px system-ui,sans-serif;background:#22c55e;color:#04210f}
.tm-fb-done{color:#86efac;font-weight:600;white-space:nowrap}
#tm-fb-panel{position:fixed;right:16px;bottom:16px;z-index:2147483646;width:250px;background:#0b1626;color:#e8f0ff;border:1px solid #2b6cb0;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.4);font:13px/1.4 system-ui,sans-serif}
#tm-fb-panel .tm-fb-top{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #1e3a5f}
#tm-fb-panel .tm-fb-top button{background:#1e3a5f;color:#e8f0ff;padding:2px 8px;margin-left:4px}
#tm-fb-panel .tm-fb-body{display:flex;flex-direction:column;gap:7px;padding:10px}
#tm-fb-panel .tm-fb-body button{background:#1e3a5f;color:#e8f0ff}
#tm-fb-panel .tm-fb-body .tm-fb-main{background:#22c55e;color:#04210f}
#tm-fb-panel .tm-fb-muted{color:#8aa4c4;font-size:12px}
#tm-fb-panel.tm-min .tm-fb-body{display:none}
#tm-fb-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(80px);z-index:2147483647;background:#22c55e;color:#04210f;font:600 14px system-ui,sans-serif;padding:9px 16px;border-radius:10px;transition:transform .25s}
#tm-fb-toast.show{transform:translateX(-50%) translateY(0)}`;
    document.documentElement.appendChild(st);
  }

  /* ---------- start ---------- */
  function schedule() { clearTimeout(timer); timer = setTimeout(scan, 900); }

  (async () => {
    await loadState();
    css();
    renderPanel();
    scan();
    new MutationObserver(() => {
      if (location.href !== lastUrl) { lastUrl = location.href; clearBars(); }
      schedule();
    }).observe(document.body, { childList: true, subtree: true });
    chrome.storage.onChanged.addListener(ch => {
      if (ch[TM.LEADS_KEY]) { saved = new Set((ch[TM.LEADS_KEY].newValue || []).map(l => TM.normPhone(l.phone)).filter(Boolean)); renderPanel(); schedule(); }
    });
  })();

  window.__tmFbTest = { readPost, posts, guessArea, guessIndustry, nameFromText, scan, saveLeads };
})();
