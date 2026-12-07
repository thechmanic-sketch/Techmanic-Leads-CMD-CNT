/* Shared helpers for the content script and the popup. */
var TM = (function () {
  const LEADS_KEY = 'tm_leads';   // collected leads, newest first
  const SEEN_KEY = 'tm_seen';     // place keys already looked at (so re-runs skip them)
  const STATE_KEY = 'tm_state';   // batch job: queue, progress, settings
  const STATS_KEY = 'tm_stats';   // counters for the popup

  /* South African phone number -> 0XXXXXXXXX (digits only) */
  function normPhone(p) {
    let d = String(p || '').replace(/[^\d+]/g, '');
    if (d.startsWith('+27')) d = '0' + d.slice(3);
    else if (d.startsWith('0027')) d = '0' + d.slice(4);
    else if (d.startsWith('27') && d.length === 11) d = '0' + d.slice(2);
    return d.replace(/\D/g, '');
  }
  /* SA mobile ranges: 06x, 071-079, 081-084 */
  function isMobile(d) { return /^0(6\d|7[1-9]|8[1-4])\d{7}$/.test(d); }

  /* Stable key for a Maps place: the place id in the URL, else name+address */
  function placeKey(href, name, address) {
    const m = String(href || '').match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i) || String(href || '').match(/!19s([A-Za-z0-9_-]+)/);
    if (m) return m[1];
    return (String(name || '') + '|' + String(address || '')).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function websiteStatus(url) {
    if (!url) return 'No Website';
    if (/facebook\.com|fb\.com|instagram\.com|wa\.me|whatsapp\.com|linktr\.ee|tiktok\.com/i.test(url)) return 'Social Only';
    return 'Has Website';
  }

  /* Hot: no real website but clearly busy (good rating + reviews). */
  function leadScore(lead) {
    const ws = websiteStatus(lead.website);
    if (ws === 'Has Website') return 'Cold';
    if ((lead.rating || 0) >= 4 && (lead.reviews || 0) >= 10) return 'Hot';
    return 'Warm';
  }

  /* Shape a collected lead into a row for the CRM's leads table. */
  function toCrmRow(lead) {
    const phone = normPhone(lead.phone);
    const bits = [];
    if (lead.rating) bits.push('Rating ' + lead.rating + (lead.reviews ? ' (' + lead.reviews + ' reviews)' : ''));
    if (lead.address) bits.push('Address: ' + lead.address);
    if (lead.maps_url) bits.push('Maps: ' + lead.maps_url);
    if (lead.search) bits.push('Found via: ' + lead.search);
    if (lead.contact_person) bits.unshift('Contact person: ' + lead.contact_person);
    if (lead.other_phones && lead.other_phones.length) bits.push('Other numbers: ' + lead.other_phones.join(', '));
    if (lead.emails && lead.emails.length) bits.push('Email: ' + lead.emails.join(', '));
    if (lead.contact_url) bits.push('Facebook profile: ' + lead.contact_url);
    if (lead.socials && lead.socials.length) bits.push('Social: ' + lead.socials.join(' '));
    if (lead.post_text) bits.push('What they do (their advert):\n' + lead.post_text);
    return {
      business_name: lead.name,
      industry: lead.category || null,
      location: lead.area || null,
      phone: phone || null,
      whatsapp: (lead.whatsapp && normPhone(lead.whatsapp)) || (isMobile(phone) ? phone : null),
      website: lead.website || null,
      website_status: websiteStatus(lead.website),
      lead_score: lead.score || leadScore(lead),
      source: lead.source || 'Google Maps',
      status: 'New',
      notes: bits.join('\n') || null
    };
  }

  /* Guess the town/suburb from a Maps address like "12 Main Rd, Westville, Durban, 3629" */
  function areaFromAddress(addr) {
    const parts = String(addr || '').split(',').map(s => s.trim()).filter(Boolean);
    const clean = parts.filter(p => !/^\d{4}$/.test(p) && !/south africa/i.test(p));
    if (clean.length >= 2) return clean.slice(-2).join(', ');
    return clean[0] || '';
  }

  function csvEscape(v) {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  return { LEADS_KEY, SEEN_KEY, STATE_KEY, STATS_KEY, normPhone, isMobile, placeKey, websiteStatus, leadScore, toCrmRow, areaFromAddress, csvEscape };
})();
