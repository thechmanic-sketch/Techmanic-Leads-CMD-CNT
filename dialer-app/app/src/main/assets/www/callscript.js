/* Call screen: the suggested offer, a step-by-step script, answers to objections
   and the website review, all built for this lead by pitch.js. */
(function () {
  const _render = renderProfile;
  renderProfile = function (l) {
    _render(l);
    try { renderPitch(l); } catch (e) { console.error(e); }
  };

  function myName() {
    const n = (LS.get('dl_name', '') || (typeof me === 'function' ? me() : '')).trim();
    return /^admin\d*$/i.test(n) || !n ? '[your name]' : n.split(/\s+/)[0].replace(/^./, c => c.toUpperCase());
  }

  function renderPitch(l) {
    const p = TMPitch.build(l, { me: myName() });
    $('#p-offer').innerHTML =
      '<div class="offer-tag">' + esc(p.offer.tag) + '</div>' +
      '<div class="offer-title">💡 Pitch: ' + esc(p.offer.title) + '</div>' +
      '<div class="offer-why">' + esc(p.why) + '</div>' +
      '<ul class="offer-inc">' + p.offer.includes.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>';
    $('#p-script').innerHTML = p.steps.map(s => '<li><b>' + esc(s.label) + '</b><span>' + esc(s.text) + '</span></li>').join('');
    $('#p-obj').innerHTML = p.objections.map(o => '<details class="obj"><summary>“' + esc(o.q) + '”</summary><p>' + esc(o.a) + '</p></details>').join('');

    const rv = l.site_review;
    const wrap = $('#p-site-wrap');
    if (rv && l.site_verdict) {
      wrap.classList.remove('hidden');
      $('#p-site-sum').textContent = '🌐 Website review: ' + (l.site_score != null ? l.site_score + '/100 · ' : '') + l.site_verdict;
      const meta = [rv.platform, rv.ms ? 'loads in ' + (rv.ms / 1000).toFixed(1) + 's' : '', rv.copyright_year ? '© ' + rv.copyright_year : '', l.site_checked_at ? 'checked ' + new Date(l.site_checked_at).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) : ''].filter(Boolean).join(' · ');
      $('#p-site').innerHTML = (meta ? '<div class="muted small">' + esc(meta) + '</div>' : '') +
        ((rv.issues || []).length ? '<ul class="site-bad">' + rv.issues.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>' : '') +
        ((rv.good || []).length ? '<ul class="site-good">' + rv.good.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>' : '');
      wrap.open = /Broken|Poor/.test(l.site_verdict);
    } else wrap.classList.add('hidden');
    window.__pitchWhatsApp = p.whatsapp;
  }
})();
