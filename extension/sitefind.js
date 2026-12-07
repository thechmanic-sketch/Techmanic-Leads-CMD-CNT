/* Finding websites the Google Maps / Facebook listing did not show.
   Used by the background worker (automatic finder) and the Google "website hunt" helper.

   Automatic finder, for one lead:
   1. If the lead has an email on its own domain (info@petesplumbing.co.za), try that domain.
   2. Try addresses made from the business name: petesplumbing.co.za, petesplumbing.com, petes-plumbing.co.za…
   A site only counts as theirs if it loads, is not a parked / "for sale" page, and shows
   their phone number, or their name together with their town. */
var SiteFind = (function () {
  // email providers and internet companies: an address there says nothing about a website
  const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|protonmail|proton|gmx|mail|email|zoho|yandex|webmail|mweb|telkomsa|vodamail|iafrica|absamail|lantic|polka|cybersmart|afrihost|rain|vox|xsinet|wol|netactive|ananzi|axxess|cellc|mtn|vodacom|telkom|icon|global|worldonline|imaginet|intekom|saix|sun|tiscali|btinternet|comcast|naver|qq|163)\./i;
  const EMAIL_RE = /[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/gi;
  const PHONE_RE = /(?<![\d+])(?:\+\s?|00)?(?:27|0)(?:[\s.\-–()\/]{0,3}\d){9}(?![\s.\-]?\d)/g;
  const JUNK = new Set(['the', 'pty', 'ltd', 'cc', 'inc', 'co', 'npc', 'and', 'ta']);
  const GENERIC = new Set(['services', 'service', 'solutions', 'trading', 'enterprises', 'enterprise', 'group', 'holdings', 'sa', 'za',
    'south', 'africa', 'african', 'company', 'business', 'projects', 'international', 'investments', 'consulting', 'the', 'and', 'of', 'for']);

  function words(name) {
    return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/\(pty\)\s*ltd|\bpty\.?\s*ltd\.?|\bt\/a\b.*$/g, ' ')
      .replace(/&/g, ' and ').replace(/['’`]/g, '')
      .split(/[^a-z0-9]+/).filter(w => w && !JUNK.has(w));
  }

  function phonesIn(text) {
    return (String(text || '').match(PHONE_RE) || []).map(TM.normPhone).filter(p => /^0[1-8]\d{8}$/.test(p));
  }

  function emailDomains(lead) {
    const txt = [lead.notes, lead.email].filter(Boolean).join(' ');
    const out = [];
    let m;
    EMAIL_RE.lastIndex = 0;
    while ((m = EMAIL_RE.exec(txt))) { const d = m[1].toLowerCase().replace(/^www\./, ''); if (!FREE_MAIL.test(d) && !out.includes(d)) out.push(d); }
    return out;
  }

  // place names people add to a business name ("007 Lounge Dbn", "IDC Architects Johannesburg")
  const PLACE_WORDS = new Set(['durban', 'dbn', 'johannesburg', 'joburg', 'jhb', 'jozi', 'pretoria', 'pta', 'sandton', 'randburg', 'roodepoort',
    'centurion', 'midrand', 'soweto', 'cape', 'town', 'cpt', 'pinetown', 'westville', 'berea', 'umhlanga', 'bluff', 'pietermaritzburg', 'pmb',
    'kzn', 'gauteng', 'natal', 'north', 'south', 'east', 'west', 'central', 'cbd']);

  /* Web addresses worth trying for a business name, most likely first.
     "Plumbing & Construction Roodepoort - Integra Plumbing & Construction" is tried as a whole
     and as its parts; place names are also left out. */
  function guesses(name, location) {
    const parts = [name].concat(String(name || '').split(/\s[-–|:]\s|[()]/).map(s => s.trim()).filter(s => s && s !== name).sort((a, b) => a.length - b.length));
    const locWords = new Set(words(location));
    const v = [];
    const add = s => { if (s && s.length >= 4 && s.length <= 30 && !v.includes(s)) v.push(s); };
    parts.forEach(part => {
      const w = words(part);
      if (!w.length) return;
      const core = w.filter(x => x !== 'and');
      const lean = core.filter(x => !GENERIC.has(x));
      const noPlace = lean.filter(x => !PLACE_WORDS.has(x) && !locWords.has(x));
      add(core.join(''));
      add(lean.join(''));
      add(noPlace.join(''));
      add(core.join('-'));
      if (w.includes('and')) add(w.join(''));
      if (noPlace.length > 2) add(noPlace.slice(0, 2).join(''));
    });
    if (v.length) add(v[0] + 'sa');
    const tlds = /church|school|foundation|ministr|trust|npo|ngo|association|club|academy|college/i.test(name) ? ['.co.za', '.org.za', '.com'] : ['.co.za', '.com'];
    const out = [];
    v.slice(0, 6).forEach(s => tlds.forEach(t => out.push(s + t)));
    return out.slice(0, 12);
  }

  // the words of a name that actually say who they are (not "services", "pty" …)
  function keyWords(name) {
    const w = words(name).filter(x => !GENERIC.has(x) && x.length >= 3);
    return w.length ? w.slice(0, 3) : words(name).filter(x => x.length >= 3).slice(0, 2);
  }

  /* Is this page theirs? Returns 'phone' / 'name' (sure), 'maybe' (their name, but a different
     number and no town: you decide in the website hunt) or '' (no). */
  function matchPage(lead, html, finalUrl) {
    let host = '';
    try { host = new URL(finalUrl).hostname.replace(/^www\./, ''); } catch (e) {}
    if (!host || SiteCheck.isListing(host) || SiteCheck.SOCIAL.test(host)) return '';
    const text = SiteCheck.visibleText(html);
    const title = ((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ');
    if (text.length < 40 && !/<script/i.test(html)) return '';
    if (SiteCheck.isParked(title + ' ' + text.slice(0, 4000)) || /\bis for sale\b|domain for sale|make an offer/i.test(title + ' ' + text.slice(0, 1500))) return '';
    // numbers on the page, also from tel: and wa.me links
    const links = (html.match(/(?:tel:|wa\.me\/|phone=)\+?[\d\s\-().%20]{9,20}/gi) || []).map(s => s.replace(/%20/g, ' ').replace(/^[^\d+]+/, ''));
    const pagePhones = new Set(phonesIn(text + ' ' + links.join(' ')));
    const mine = [lead.phone, lead.whatsapp].map(TM.normPhone).filter(Boolean);
    if (mine.some(p => pagePhones.has(p))) return 'phone';
    const low = (title + ' ' + text).toLowerCase();
    const kw = keyWords(lead.business_name || lead.name);
    const nameHit = kw.length && kw.every(k => new RegExp('(^|[^a-z0-9])' + k.replace(/[^a-z0-9]/g, '') + '', 'i').test(low));
    if (!nameHit) {
      let host2 = host.replace(/[^a-z0-9]/g, '');
      const t2 = title.toLowerCase();
      const hits = kw.filter(k => t2.includes(k)).length;
      return hits >= Math.min(2, kw.length) && kw.some(k => host2.includes(k)) ? 'maybe' : '';
    }
    const town = String(lead.location || '').toLowerCase().split(',').map(s => s.trim()).filter(s => s.length >= 4);
    if (town.some(t => low.includes(t))) return 'name';
    // their name in the page title and in the web address itself: probably theirs, ask a person
    const flatHost = host.replace(/[^a-z0-9]/g, '');
    const lowTitle = title.toLowerCase();
    const inTitle = kw.filter(k => lowTitle.includes(k)).length;
    if (inTitle >= Math.min(2, kw.length) && kw.some(k => flatHost.includes(k))) return 'maybe';
    return '';
  }

  async function tryDomain(lead, domain, trustDomain) {
    for (const url of ['https://' + domain + '/', 'https://www.' + domain + '/', 'http://' + domain + '/']) {
      const g = await SiteCheck.grab(url, 9000);
      if (!g.ok) { if (/timed out/.test(g.error || '')) return null; continue; }
      if (g.status >= 400 || !g.html) continue;
      const how = matchPage(lead, g.html, g.url);
      if (how === 'maybe' && !trustDomain) return { maybe: g.url };
      if (how) return { url: g.url, how: how === 'maybe' ? 'email' : how };
      if (trustDomain) {
        // their own email domain: theirs even without a phone match, unless parked / a listing
        const text = SiteCheck.visibleText(g.html);
        let host = ''; try { host = new URL(g.url).hostname; } catch (e) {}
        if (!SiteCheck.isParked(text.slice(0, 4000)) && !SiteCheck.isListing(host) && text.length > 40) return { url: g.url, how: 'email' };
      }
      return null; // it answered: no need to try www / http
    }
    return null;
  }

  /* Find the website of one lead. Returns { url, how, tried } or { url: '', tried }. */
  async function find(lead) {
    const tried = [];
    let maybe = '';
    for (const d of emailDomains(lead)) {
      tried.push(d);
      const r = await tryDomain(lead, d, true);
      if (r && r.url) return Object.assign(r, { tried });
    }
    for (const d of guesses(lead.business_name || lead.name, lead.location)) {
      if (tried.includes(d)) continue;
      tried.push(d);
      const r = await tryDomain(lead, d, false);
      if (r && r.url) return Object.assign(r, { tried });
      if (r && r.maybe && !maybe) maybe = r.maybe;
    }
    return { url: '', maybe, tried };
  }

  /* For the Google helper: how likely is this search result their own site? */
  function rateResult(lead, href, snippet) {
    let host = '';
    try { host = new URL(href).hostname.replace(/^www\./, ''); } catch (e) { return { kind: 'bad', score: -9 }; }
    if (/(^|\.)google\./.test(host)) return { kind: 'bad', score: -9 };
    if (SiteCheck.isListing(host) || SiteCheck.SOCIAL.test(href) || /yellowpages|yep\.co\.za|sayellow|localpages|gumtree|olx|facebook|instagram|linkedin|twitter|tiktok|pinterest|youtube|hellopeter|wikipedia|cybo|zaubee|townsguide|ezee|mapquest|tuugo|businessdirectory|bestdirectory|showme|kwikmed|infobel|find-open|cybo\.com|hotfrog|brabys|snupit|cylex/i.test(host))
      return { kind: 'directory', score: -5 };
    let score = 0;
    const flat = host.replace(/[^a-z0-9]/g, '');
    const kw = keyWords(lead.business_name || lead.name);
    kw.forEach(k => { if (flat.includes(k)) score += 3; });
    const s = String(snippet || '').toLowerCase();
    if ([lead.phone, lead.whatsapp].map(TM.normPhone).filter(Boolean).some(p => phonesIn(snippet).includes(p))) score += 6;
    kw.forEach(k => { if (s.includes(k)) score += 1; });
    if (/\.co\.za$/.test(host)) score += 1;
    return { kind: score >= 3 ? 'likely' : 'maybe', score };
  }

  return { find, guesses, emailDomains, matchPage, rateResult, keyWords, words };
})();
