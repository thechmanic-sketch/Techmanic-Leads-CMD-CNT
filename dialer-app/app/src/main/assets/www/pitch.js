/* Call script + offer for one lead, built from what we know about them:
   website review, Google rating/reviews, industry, area, mobile vs landline and call history.
   Shared by the phone app and the CRM (the CRM loads this same file). */
var TMPitch = (function () {
  const INDUSTRY = [
    { re: /plumb|electric|handyman|roof|build|construct|paint|til(e|ing)|glass|gate|fenc|borehole|solar|pool|garden|landscap|pest|clean|locksmith|air ?con|refrig|weld|steel|carpent|joiner|kitchen|cabinet|floor|paving|renovat|waterproof|scaffold|fabricat|civil/i,
      who: 'trades and service businesses', need: 'urgent jobs', feature: 'a big tap-to-call button, the areas you cover and photos of past jobs',
      search: 'plumber near me', proof: 'a gallery of finished jobs' },
    { re: /mechanic|auto|car\b|cars|motor|truck|tyre|tire|panel ?beat|towing|diesel|exhaust|battery|vehicle|spares|driving school|rental/i,
      who: 'motor businesses', need: 'people who need help today', feature: 'click-to-call, directions and your services with rough prices',
      search: 'mechanic near me', proof: 'reviews and the brands you work on' },
    { re: /salon|hair|beauty|nail|spa|barber|lash|brow|massage|tattoo|aesthetic|makeup/i,
      who: 'salons', need: 'bookings', feature: 'online booking, your price list and a gallery of your work',
      search: 'hair salon near me', proof: 'before-and-after photos' },
    { re: /restaurant|cafe|coffee|bakery|take ?away|pizza|food|catering|butcher|deli|\bbar\b|pub|grill|chicken|sushi|lounge/i,
      who: 'restaurants and food businesses', need: 'orders and walk-ins', feature: 'your menu, opening hours, directions and a WhatsApp order button',
      search: 'restaurants near me', proof: 'food photos and reviews' },
    { re: /doctor|dentist|dental|clinic|medical|physio|pharmac|optom|vet|psycholog|chiro|health|practice/i,
      who: 'practices', need: 'new patients', feature: 'appointment requests, hours, medical aids accepted and your qualifications',
      search: 'dentist near me', proof: 'qualifications and patient reviews' },
    { re: /law|attorney|legal|account|bookkeep|tax|consult|insurance|financ|estate agent|property|real estate|broker/i,
      who: 'professional firms', need: 'enquiries from serious clients', feature: 'a clean, trustworthy site with your services, credentials and an enquiry form',
      search: 'accountant near me', proof: 'credentials and client reviews' },
    { re: /school|cr[eè]che|daycare|day care|tutor|college|training|academy|preschool|educare/i,
      who: 'schools and training centres', need: 'enrolments', feature: 'fees, photos, an enrolment form and what makes you different',
      search: 'preschool near me', proof: 'photos and parent reviews' },
    { re: /shop|store|supplier|retail|hardware|boutique|wholesale|print|furniture|electronic|phone|computer|pet|liquor|florist|jewel|clothing|plastic|distribut|manufactur/i,
      who: 'shops and suppliers', need: 'customers', feature: 'what you stock, your prices or a catalogue, and WhatsApp ordering',
      search: 'supplier near me', proof: 'products and reviews' },
    { re: /gym|fitness|yoga|pilates|martial|dance|sport|coach/i,
      who: 'gyms and coaches', need: 'new members', feature: 'class times, prices and a free-trial sign-up',
      search: 'gym near me', proof: 'transformations and reviews' },
    { re: /guest ?house|lodge|hotel|b&b|bnb|accommodation|venue|conference|event|wedding/i,
      who: 'venues and accommodation', need: 'direct bookings (without paying booking-site commission)', feature: 'photos, rates, availability and a direct booking form',
      search: 'guest house near me', proof: 'photos and guest reviews' }
  ];
  const DEFAULT_IND = { who: 'local businesses', need: 'new customers', feature: 'who you are, what you do, your reviews and easy ways to contact you', search: 'businesses near me', proof: 'reviews and photos' };

  function rating(notes) {
    const m = String(notes || '').match(/Rating\s+([\d.]+)(?:\s*\((\d+)\s*reviews?\))?/i);
    return m ? { rating: parseFloat(m[1]), reviews: m[2] ? parseInt(m[2], 10) : null } : { rating: null, reviews: null };
  }
  const mobile = p => /^0(6\d|7[1-9]|8[1-4])\d{7}$/.test(String(p || '').replace(/\D/g, '').replace(/^27/, '0'));
  const first = s => String(s || '').split(/[,(]/)[0].trim();
  const lowerFirst = s => s && !/^[A-Z]{2}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
  const poss = n => /s$/i.test(n) ? n + '’' : n + '’s';
  /* Turn checker wording into something you can say out loud */
  function spoken(issue) {
    return lowerFirst(String(issue)
      .replace(/^Not mobile-friendly.*$/i, 'it doesn’t work properly on phones, and most people search on their phone')
      .replace(/^No SSL.*$/i, 'browsers show a “Not secure” warning on it')
      .replace(/^Very slow to load \(([\d.]+)s\)$/i, 'it takes $1 seconds to load, and most people leave after 3')
      .replace(/^Slow to load \(([\d.]+)s\)$/i, 'it takes $1 seconds to load')
      .replace(/^Looks outdated \(© (\d{4})\)$/i, 'it still says © $1, so it looks like nobody’s looked after it')
      .replace(/^Not updated recently \(© (\d{4})\)$/i, 'it hasn’t been updated since $1')
      .replace(/^Old-fashioned code.*$/i, 'it’s built on old technology')
      .replace(/^Free website-builder address \((.+)\).*$/i, 'it’s on a free address ($1), not your own name')
      .replace(/^No tap-to-call button$/i, 'there’s no button to phone you from a mobile')
      .replace(/^No WhatsApp button$/i, 'there’s no WhatsApp button')
      .replace(/^No contact form or email link$/i, 'there’s no contact form')
      .replace(/^No Google description.*$/i, 'Google has no proper description to show for it')
      .replace(/^Missing or generic page title.*$/i, 'the page title doesn’t say what you do, which hurts your Google ranking')
      .replace(/^Very little text on the page$/i, 'there’s very little on it for Google to rank')
      .replace(/^The site is just a picture.*$/i, 'it’s just one picture, with no text or contact details')
      .replace(/^The link on Google goes to a missing page.*$/i, 'the link on your Google listing goes to a page that doesn’t exist')
      .replace(/^No visitor tracking.*$/i, 'there’s no way to see how many people visit it'));
  }

  function build(l, opts) {
    opts = opts || {};
    const me = opts.me || '[your name]';
    const name = l.business_name || 'your business';
    const area = first(l.location) || 'your area';
    const ind = INDUSTRY.find(x => x.re.test((l.industry || '') + ' ' + (l.business_name || ''))) || DEFAULT_IND;
    const indName = (l.industry || '').toLowerCase() || 'business';
    const { rating: rt, reviews: rv } = rating(l.notes);
    const goodRep = rt != null && rt >= 4.3 && (rv || 0) >= 10;
    const fewReviews = rt == null || (rv || 0) < 5;
    const review = l.site_review || null;
    const verdict = l.site_verdict || (l.website_status === 'Broken' ? 'Broken' : l.website_status === 'Social Only' ? 'Social only' : (!l.website || l.website_status === 'No Website') ? 'None' : 'Unknown');
    const issues = (review && review.issues || []).filter(i => !/visitor tracking/i.test(i));
    const said = issues.slice(0, 3).map(spoken);
    const landline = !mobile(l.phone || l.whatsapp);

    /* ---- the offer ---- */
    let offer, hook, why;
    if (verdict === 'Broken') {
      offer = { title: 'Replace their broken website', client: 'a new website that works', tag: 'Broken site', includes: ['New website on their own domain, live within a week', ind.feature, 'Google listing linked to the new site'] };
      hook = 'I was looking at ' + name + ' on Google and your website isn’t opening. ' + (issues[0] && /expired|down|does not open/i.test(issues[0]) ? 'It looks like the domain or hosting has lapsed.' : 'It shows an error instead of your business.') + ' Anyone who clicks it from your Google listing hits a dead end and goes to the next ' + indName + '.';
      why = 'Their site is down, so they’re losing customers right now. This is the easiest call you’ll make.';
    } else if (verdict === 'Poor') {
      offer = { title: 'New mobile-friendly website', client: 'a new mobile-friendly website', tag: 'Poor site (' + l.site_score + '/100)', includes: ['A modern site that works on phones', ind.feature, 'SSL, speed and Google basics sorted'] };
      hook = 'I had a look at your website. A few things are costing you customers: ' + said.join('; ') + '.';
      why = 'Their site scores ' + l.site_score + '/100: ' + issues.slice(0, 3).join(', ') + '.';
    } else if (verdict === 'Needs work') {
      offer = { title: 'Website refresh + more enquiries', client: 'a quick website refresh to bring in more enquiries', tag: 'Needs work (' + l.site_score + '/100)', includes: ['Fix: ' + issues.slice(0, 3).join(', ').toLowerCase(), 'WhatsApp and tap-to-call buttons', 'Google description and speed tune-up'] };
      hook = 'Your website is decent, but I spotted a few quick wins that would bring in more calls: ' + said.join('; ') + '.';
      why = 'Good base, a few fixes. Sell a refresh, not a rebuild.';
    } else if (verdict === 'Good') {
      offer = { title: 'Google visibility & leads (not a new site)', client: 'getting you more customers from Google', tag: 'Good site (' + l.site_score + '/100)', includes: ['Google Business profile clean-up and posts', 'Getting more reviews (review link / QR code)', fewReviews ? 'Review drive: you only have ' + (rv || 0) + ' reviews' : 'Landing pages for each service and area'] };
      hook = 'Your website’s actually good. I’m calling about the next step: getting more of the people who search “' + ind.search.replace('near me', 'in ' + area) + '” to pick you.';
      why = 'Their site is fine. Don’t pitch a rebuild; pitch Google visibility, reviews and leads.';
    } else if (verdict === 'Listing only') {
      const where = issues[0] ? issues[0].replace(/^Only a listing on /, '').replace(/ —.*$/, '') : 'a directory';
      offer = { title: 'A website of their own', client: 'a website of your own', tag: 'Only a listing', includes: ['Your own site and domain', ind.feature, 'Your listing on ' + where + ' then links to their site'] };
      hook = 'I found ' + name + ' on ' + where + ', but you don’t have a website of your own. On a directory you sit next to your competitors, and they can be one tap away.';
      why = 'They rely on someone else’s site (' + where + '). Sell ownership and standing out.';
    } else if (verdict === 'Social only') {
      offer = { title: 'Website that works with their Facebook', client: 'a website that works with your Facebook', tag: 'Social media only', includes: ['A real website that shows up on Google', 'Your Facebook / Instagram feed and reviews on it', ind.feature] };
      hook = 'I see you’re on Facebook' + (l.website && /instagram/i.test(l.website) ? ' and Instagram' : '') + ', but when people Google ' + name + ' there’s no website, and Facebook pages don’t rank well on Google. You also don’t own that page.';
      why = 'Social only: sell owning their space on Google, linked to their socials.';
    } else {
      offer = { title: 'First website' + (goodRep ? ' that shows off their reviews' : ''), client: 'your first website' + (goodRep ? ', showing off your great reviews' : ''), tag: 'No website', includes: ['A one-page site live within a week', ind.feature, goodRep ? 'Your ' + rt + '★ reviews front and centre' : 'Google listing linked to the site'] };
      hook = goodRep
        ? 'I came across ' + name + ' on Google Maps: ' + rt + ' stars from ' + rv + ' reviews, which is excellent. But there’s no website, so people who search for a ' + indName + ' in ' + area + ' only see a pin, and competitors with a site get the click.'
        : 'I came across ' + name + ' on Google Maps but couldn’t find a website. When people in ' + area + ' search for a ' + indName + ', the businesses with a website get most of the calls.';
      why = goodRep ? 'Great reputation, no website: their reviews are hidden. Hot lead.' : 'No website at all.';
    }
    if (goodRep && verdict !== 'None') offer.includes.push('Show off your ' + rt + '★ from ' + rv + ' reviews');
    else if (fewReviews && verdict !== 'Good') offer.includes.push('A simple way to get more Google reviews');

    /* ---- the script ---- */
    const steps = [];
    if (landline) steps.push({ label: 'Reception', text: 'Hi, good ' + partOfDay() + '! Could I speak to the owner or manager, please? It’s ' + me + ' from Techmanic, about ' + poss(name) + ' ' + (verdict === 'Broken' ? 'website, which isn’t working' : 'website and Google listing') + '.' });
    steps.push({ label: 'Opener', text: 'Hi, is that the owner of ' + name + '? Great. My name is ' + me + ' from Techmanic. I help ' + ind.who + ' in ' + area + ' get more ' + ind.need + ' online. Have you got 30 seconds?' });
    steps.push({ label: 'Hook', text: hook });
    steps.push({ label: 'Ask', text: pickAsk(verdict, ind) });
    steps.push({ label: 'Offer', text: 'What I’d do for you: ' + offer.includes.slice(0, 3).map(lowerFirst).join('; ') + '. ' + (verdict === 'Good' ? 'No rebuild needed.' : 'You don’t need to do anything technical; I handle it all.') });
    steps.push({ label: 'Close', text: 'Here’s an idea: let me put together a free sample of what ' + (verdict === 'Good' ? 'that' : 'your new site') + ' could look like, and WhatsApp it to you today. No cost, no obligation. Is this the best number for WhatsApp?' });
    steps.push({ label: 'Book it', text: 'Great. Once you’ve seen it, can we have a quick 10-minute chat: tomorrow morning or tomorrow afternoon, which suits you better?' });

    const objections = [
      { q: 'Not interested', a: 'No problem at all. Can I just ask: is that because you get enough work already, or is now just not a good time? … ' + (verdict === 'Broken' ? 'Either way, you might want to know your website is down. Customers are hitting an error page.' : 'Either way, can I WhatsApp you the free sample? If you don’t like it, just delete it.') },
      { q: 'How much does it cost?', a: 'It depends on what you need. A simple site starts small and pays for itself with a couple of extra jobs. Let me send the free sample first; if you like it, I’ll give you an exact price with no surprises.' },
      { q: verdict === 'Social only' ? 'Facebook is enough' : 'I already have a website', a: verdict === 'Broken' ? 'You do, but it isn’t opening at the moment, so customers get an error instead of your business. I can get you back online quickly, and better than before.' : verdict === 'Social only' ? 'Facebook is great for people who already know you. But when someone new Googles a ' + indName + ' in ' + area + ', Facebook pages hardly show up. A website catches those people and sends them to your Facebook too.' : (said.length ? 'I saw it. The main things holding it back are: ' + said.slice(0, 2).join(', and ') + '. Those are quick to fix, and I can show you what it would look like.' : 'That’s great. Then let’s talk about getting more people to find it. Can I send you a quick idea on WhatsApp?') },
      { q: 'Send me information', a: 'Sure! Better than a brochure, I’ll WhatsApp you a free sample made for ' + name + '. What’s the best number? And when’s a good time to call you back to hear what you think: tomorrow, or Thursday?' },
      { q: 'I’m busy right now', a: 'I understand, I’ll be quick another time. When’s better: later today or tomorrow morning?' },
      { q: 'Word of mouth is enough', a: 'That’s a great sign; it means you do good work. A website just makes sure that when someone you’ve been recommended to Googles you, they find you and not a competitor.' },
      { q: 'Someone already does it for us', a: 'No problem. Out of interest, are you happy with how many enquiries it brings in? I’m happy to send a free second opinion on WhatsApp, no strings attached.' }
    ];

    const whatsapp = 'Hi! It’s ' + me + ' from Techmanic. Thanks for chatting just now. ' +
      (verdict === 'Broken' ? 'As mentioned, your website (' + (l.website || '') + ') isn’t opening for customers. ' : said.length ? 'As mentioned, I noticed ' + said[0] + '. ' : '') +
      'Here’s what I’d suggest for ' + name + ': ' + offer.client + '. I’ll send the free sample shortly. 👍';

    offer.includes = offer.includes.map(i => i.charAt(0).toUpperCase() + i.slice(1));
    return { offer, why, verdict, steps, objections, whatsapp, issuesSpoken: said, rating: rt, reviews: rv };
  }

  function pickAsk(verdict, ind) {
    if (verdict === 'Broken') return 'Did you know it was down? … How do most new customers find you at the moment?';
    if (verdict === 'Good') return 'Roughly how many enquiries does the website bring in a month? Would you like more?';
    return 'Out of interest, how do most of your new customers find you at the moment? … And when someone Googles you, what would you want them to do: call, WhatsApp, or come in?';
  }
  function partOfDay() { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'; }

  return { build, spoken };
})();
if (typeof module !== 'undefined') module.exports = TMPitch;
