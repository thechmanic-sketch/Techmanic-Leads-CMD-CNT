/* Live leads: every 30 seconds (and whenever you come back to the app) fetch the leads
   that changed since last time (new leads from the scraper, website reviews, edits in the
   CRM, calls by colleagues) and merge them in, without reloading the list. */
(function () {
  let lastSync = '';
  let pulling = false;
  const newest = () => LEADS.reduce((m, l) => (l.updated_at && l.updated_at > m ? l.updated_at : m), '');

  const _load = loadLeads;
  loadLeads = async function () {
    await _load();
    // the newest change in the whole database (the list on the phone is only part of it)
    lastSync = (typeof LEADS_NEWEST !== 'undefined' && LEADS_NEWEST) || newest() || new Date().toISOString();
  };

  async function get(url) {
    let r = await fetch(url, { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + session.access_token } });
    if (r.status === 401 && await refreshToken()) r = await fetch(url, { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + session.access_token } });
    return r;
  }

  async function pull() {
    if (pulling || !session || !lastSync || document.hidden) return;
    if (!lastSync) lastSync = newest();
    if (!lastSync) return;
    pulling = true;
    try {
      const r = await get(SB_URL + '/rest/v1/leads?select=*&updated_at=gt.' + encodeURIComponent(lastSync) + '&order=updated_at.asc&limit=1000');
      if (!r.ok) return;
      const rows = await r.json();
      if (!rows.length) return;
      lastSync = rows[rows.length - 1].updated_at || lastSync;
      const byId = new Map(LEADS.map(l => [l.id, l]));
      let added = 0;
      const changedIds = new Set();
      rows.forEach(row => {
        const cur = byId.get(row.id);
        if (cur) { Object.assign(cur, row); changedIds.add(row.id); }   // same object as in the call list, so it updates there too
        else if (LEADS.length < 20000) { LEADS.push(row); byId.set(row.id, row); added++; }
      });

      if ((current === 'dial' || current === 'outcome') && added && typeof buildQueue === 'function') {
        const inList = new Set(queue.map(q => q.id));
        const extra = buildQueue().filter(l => !inList.has(l.id));
        if (extra.length) {
          queue.push(...extra);
          $('#d-pos').textContent = 'Lead ' + (qi + 1) + ' of ' + queue.length;
          toast(extra.length + ' new lead' + (extra.length === 1 ? '' : 's') + ' added to this list', 'ok');
        }
      }
      if (current === 'home') {
        renderHome();
        if (added) toast(added + ' new lead' + (added === 1 ? '' : 's') + ' just came in', 'ok');
      } else if (current === 'dial') {
        // Refresh the lead on screen (e.g. its website review just finished), but never mid-call
        const l = queue[qi];
        if (l && changedIds.has(l.id) && $('#d-calling').classList.contains('hidden')) renderProfile(l);
      }
    } catch (e) { /* offline: try again next time */ }
    finally { pulling = false; }
  }

  setInterval(pull, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  const _resumed = window.onAppResumed;
  window.onAppResumed = function () { if (_resumed) _resumed.apply(this, arguments); pull(); };
  window.livePull = pull;
})();
