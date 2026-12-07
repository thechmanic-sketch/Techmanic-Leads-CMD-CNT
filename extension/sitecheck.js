/* Website review: opens a business's website and scores it 0-100 (higher = better site).
   Used by the background worker. The result is a sales tool: the problems found are what
   you mention on the call ("your site doesn't work on phones and shows 'Not secure'…"). */
var SiteCheck = (function () {
  const SOCIAL = /facebook\.com|fb\.com|instagram\.com|wa\.me|whatsapp\.com|linktr\.ee|tiktok\.com|twitter\.com|x\.com\//i;
  // Pages on someone else's site (directories, marketplaces, search, streams): no own website
  const LISTING = /(^|\.)(google\.[a-z.]+|goo\.gl|cars\.co\.za|autotrader\.co\.za|africanadvice\.com|zeno\.fm|yellosa\.co\.za|snupit\.co\.za|brabys\.com|cylex\.co\.za|cylex-[a-z]+\.[a-z.]+|hotfrog\.co\.za|yelp\.[a-z.]+|tripadvisor\.[a-z.]+|booking\.com|airbnb\.[a-z.]+|linkedin\.com|gumtree\.co\.za|property24\.com|privateproperty\.co\.za|youtube\.com|youtu\.be|takealot\.com|bizcommunity\.com|saprofile\.co\.za|infoisinfo\.co\.za|waze\.com|uber\.com|mrdfood\.com|bolt\.eu|lekkeslaap\.co\.za|safarinow\.com|wikipedia\.org|w\.wiki|myalbum\.com)$/i;
  const FREE_HOSTS = /(wixsite\.com|weebly\.com|webnode\.|jimdosite\.com|jimdo\.com|wordpress\.com|blogspot\.com|business\.site|godaddysites\.com|site123\.me|squarespace\.com|yolasite\.com|webs\.com|strikingly\.com|mystrikingly\.com|carrd\.co|simdif\.com|sites\.google\.com)/i;
  const PARKED = [
    /domain (name )?(is|may be) for sale/i, /buy this domain/i, /this domain (has expired|is parked)/i, /parked (free|domain)/i,
    /domain has expired/i, /website (has )?expired/i, /account (has been )?suspended/i, /this account has been suspended/i,
    /under construction/i, /coming soon/i, /site (is )?(currently )?under maintenance/i, /future home of/i,
    /apache2 (ubuntu|debian) default page/i, /welcome to nginx!?/i, /it works!/i, /index of \//i,
    /default web site page/i, /cpanel.{0,40}(default|parked)/i, /hostgator.{0,40}(default|parked)/i,
    /this site can.?t be reached/i, /no website is configured at this address/i
  ];

  function normUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
    return u;
  }

  async function grab(url, timeoutMs) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const r = await fetch(url, { redirect: 'follow', signal: ctl.signal, cache: 'no-store', credentials: 'omit',
        headers: { 'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' } });
      const firstByte = Date.now() - t0;
      let html = '';
      const ct = r.headers.get('content-type') || '';
      if (/html|text|xml/i.test(ct) || !ct) html = (await r.text()).slice(0, 2500000);
      return { ok: true, status: r.status, url: r.url || url, ms: Date.now() - t0, firstByte, html, ct };
    } catch (e) {
      return { ok: false, error: e.name === 'AbortError' ? 'timed out after ' + Math.round(timeoutMs / 1000) + 's' : (e.message || 'could not connect') };
    } finally { clearTimeout(t); }
  }

  function visibleText(html) {
    return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  }

  function platformOf(html, url) {
    const gen = (html.match(/<meta[^>]+name=["']generator["'][^>]*content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']generator/i) || [])[1] || '';
    if (/wix/i.test(gen) || /static\.wixstatic\.com|wix\.com/i.test(html.slice(0, 200000))) return 'Wix';
    if (/wordpress/i.test(gen) || /wp-content\//i.test(html)) return 'WordPress' + ((gen.match(/WordPress\s*([\d.]+)/i) || [])[1] ? ' ' + gen.match(/WordPress\s*([\d.]+)/i)[1] : '');
    if (/squarespace/i.test(gen + html.slice(0, 100000))) return 'Squarespace';
    if (/weebly/i.test(gen + html.slice(0, 100000))) return 'Weebly';
    if (/joomla/i.test(gen)) return 'Joomla';
    if (/shopify/i.test(html.slice(0, 200000))) return 'Shopify';
    if (/godaddy|starfield|img1\.wsimg\.com/i.test(gen + html.slice(0, 200000))) return 'GoDaddy builder';
    if (/jimdo/i.test(gen + url)) return 'Jimdo';
    if (/webnode/i.test(gen + url)) return 'Webnode';
    if (/site123/i.test(gen + url)) return 'Site123';
    if (/drupal/i.test(gen)) return 'Drupal';
    return gen ? gen.slice(0, 40) : '';
  }

  /* Score the page. Returns { score, verdict, issues[], good[], ... } */
  function analyse(page, startUrl) {
    const html = page.html || '';
    const finalUrl = page.url || startUrl;
    const lower = html.toLowerCase();
    const text = visibleText(html);
    const issues = [], good = [];
    let score = 100;
    const bad = (pts, msg) => { score -= pts; issues.push(msg); };

    // Placeholder / parked / expired pages count as broken
    const head = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const sample = (head + ' ' + text.slice(0, 3000));
    const parked = PARKED.find(re => re.test(sample));
    if (page.status >= 400) return broken('The website gives an error (HTTP ' + page.status + ')', page, finalUrl);
    if (parked && text.length < 4000) return broken('The website is a placeholder / parked or expired page ("' + (sample.match(parked) || [''])[0].trim() + '")', page, finalUrl);
    // Built with JavaScript (React/Vue/Next…): the text only appears in a real browser, so skip text checks
    const jsApp = text.length < 200 && /<script[^>]+src=/i.test(html) && /id=["'](root|app|__next|__nuxt|svelte)["']|__NEXT_DATA__|ng-version/i.test(html);
    const pictureOnly = !jsApp && text.length < 40 && /<img[\s>]/i.test(html);
    if (text.length < 40 && !jsApp && !pictureOnly && !/<iframe|<frameset/i.test(html)) return broken('The website loads an empty page', page, finalUrl);
    if (pictureOnly) bad(30, 'The site is just a picture — no text, menu or contact details');

    // Security
    if (!/^https:/i.test(finalUrl)) bad(15, 'No SSL — browsers show "Not secure"');
    else good.push('Has SSL (https)');

    // Phones
    if (!/<meta[^>]+name=["']?viewport/i.test(html)) bad(25, 'Not mobile-friendly (no mobile layout)');
    else good.push('Has a mobile layout');

    // Speed (time to download the page itself, from here)
    const secs = (page.ms / 1000).toFixed(1);
    if (page.ms > 6000) bad(20, 'Very slow to load (' + secs + 's)');
    else if (page.ms > 3000) bad(10, 'Slow to load (' + secs + 's)');
    else good.push('Loads quickly (' + secs + 's)');
    if (html.length > 1500000) bad(5, 'Very heavy page (' + Math.round(html.length / 1024) + ' KB of HTML)');

    // Outdated
    const year = new Date().getFullYear();
    const years = [];
    const yre = /(?:©|&copy;|&#169;|copyright)\s*(?:\d{4}\s*(?:-|–|&ndash;|to)\s*)?((?:19|20)\d{2})/gi;
    let m; while ((m = yre.exec(html))) { const y = parseInt(m[1], 10); if (y <= year) years.push(y); }
    const lastYear = years.length ? Math.max(...years) : null;
    if (lastYear && lastYear <= year - 3) bad(15, 'Looks outdated (© ' + lastYear + ')');
    else if (lastYear && lastYear <= year - 2) bad(5, 'Not updated recently (© ' + lastYear + ')');
    const old = [];
    if (/\.swf\b|application\/x-shockwave-flash/i.test(html)) old.push('Flash');
    const jq = html.match(/jquery[-.\/]?(?:min[-.])?(1\.\d+(?:\.\d+)?)/i) || html.match(/jquery(?:\.min)?\.js\?ver=(1\.\d+(?:\.\d+)?)/i);
    if (jq) old.push('jQuery ' + jq[1]);
    if (/<font[\s>]|<marquee|<center>|<frameset/i.test(html)) old.push('1990s-style HTML');
    if (/<table[^>]*(?:width=["']?\d{3}|cellpadding)/i.test(html) && !/display:\s*(flex|grid)/i.test(html)) old.push('table layout');
    if (old.length) bad(10, 'Old-fashioned code (' + old.join(', ') + ')');

    // Free builder address
    const host = (() => { try { return new URL(finalUrl).hostname; } catch (e) { return ''; } })();
    if (FREE_HOSTS.test(host)) bad(15, 'Free website-builder address (' + host + ') — not their own domain');

    // Getting found on Google
    const title = head.replace(/\s+/g, ' ').trim();
    if (!title || /^(home|index|untitled|welcome|my site|new page)$/i.test(title)) bad(5, 'Missing or generic page title (hurts Google ranking)');
    if (!/<meta[^>]+name=["']description["'][^>]*content=["'][^"']{20,}/i.test(html) && !/<meta[^>]+content=["'][^"']{20,}["'][^>]*name=["']description/i.test(html)) bad(5, 'No Google description (meta description)');
    if (text.length < 400 && !jsApp) bad(10, 'Very little text on the page');

    // Turning visitors into customers
    if (!/href=["']tel:/i.test(html)) bad(5, 'No tap-to-call button');
    else good.push('Tap-to-call button');
    if (!/wa\.me\/|api\.whatsapp\.com|whatsapp:\/\/|web\.whatsapp\.com/i.test(lower)) bad(3, 'No WhatsApp button');
    else good.push('WhatsApp button');
    if (!/<form[\s>]/i.test(html) && !/href=["']mailto:/i.test(html)) bad(5, 'No contact form or email link');
    if (!/googletagmanager\.com|google-analytics\.com|gtag\(|fbq\(|connect\.facebook\.net\/[^"']*fbevents/i.test(html)) bad(3, 'No visitor tracking (Google Analytics / Facebook Pixel)');

    score = Math.max(0, Math.min(100, score));
    const verdict = score >= 75 ? 'Good' : score >= 50 ? 'Needs work' : 'Poor';
    return {
      score, verdict, issues, good,
      final_url: finalUrl, https: /^https:/i.test(finalUrl), status: page.status, ms: page.ms,
      platform: platformOf(html, finalUrl), copyright_year: lastYear, title: title.slice(0, 120),
      checked: new Date().toISOString()
    };
  }

  function broken(reason, page, finalUrl) {
    return { score: 0, verdict: 'Broken', issues: [reason], good: [], final_url: finalUrl || '', https: /^https:/i.test(finalUrl || ''),
      status: page && page.status || null, ms: page && page.ms || null, platform: '', copyright_year: null, title: '', checked: new Date().toISOString() };
  }

  /* Check one website. Tries https first, then plain http. */
  async function check(rawUrl) {
    const url = normUrl(rawUrl);
    if (!url) return null;
    const h0 = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
    if (LISTING.test(h0)) return { score: null, verdict: 'Listing only', issues: ['Only a listing on ' + h0 + ' — no website of their own'], good: [], final_url: url, checked: new Date().toISOString() };
    if (SOCIAL.test(url)) return { score: null, verdict: 'Social only', issues: ['Only a social media page — no real website'], good: [], final_url: url, checked: new Date().toISOString() };
    const httpsUrl = url.replace(/^http:/i, 'https:');
    let page = await grab(httpsUrl, 20000);
    if (!page.ok) {
      const httpUrl = url.replace(/^https:/i, 'http:');
      const p2 = await grab(httpUrl, 20000);
      if (p2.ok) page = p2;
    }
    if (!page.ok) return broken('The website does not open (' + page.error + ') — the domain may have expired or the server is down', null, url);
    // A dead link to an inner page: review the homepage instead, and say the link is dead.
    let deadLink = null;
    try {
      const u = new URL(page.url || url);
      if (page.status >= 400 && u.pathname.length > 1) {
        const home = await grab(u.origin + '/', 20000);
        if (home.ok && home.status < 400) { deadLink = page.status; page = home; }
      }
    } catch (e) {}
    const r = analyse(page, url);
    if (deadLink && r.verdict !== 'Broken') {
      r.score = Math.max(0, r.score - 10);
      r.issues.unshift('The link on Google goes to a missing page (HTTP ' + deadLink + ')');
      r.verdict = r.score >= 75 ? 'Good' : r.score >= 50 ? 'Needs work' : 'Poor';
    }
    return r;
  }

  /* One line for notes / activity log */
  function summaryLine(r) {
    if (!r) return '';
    if (r.verdict === 'Social only') return 'Website review: social media page only';
    if (r.verdict === 'Listing only') return 'Website review: ' + r.issues[0];
    return 'Website review: ' + r.score + '/100 ' + r.verdict + (r.issues.length ? ' — ' + r.issues.slice(0, 4).join('; ') : '');
  }

  const isListing = host => LISTING.test(String(host || '').replace(/^www\./, ''));
  const isParked = text => PARKED.some(re => re.test(text || ''));
  return { check, analyse, summaryLine, normUrl, SOCIAL, grab, visibleText, isListing, isParked };
})();
if (typeof module !== 'undefined') module.exports = SiteCheck;
