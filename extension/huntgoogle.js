/* Website hunt helper on Google search pages.
   Only does anything in the tab the hunt opened. Shows which lead you are looking for,
   marks the results that look like their own website (directories are greyed out), and
   gives each result a "✓ This is them" button. Keys: 1-9 pick a result, N = no website,
   S = skip, B = back. You click; nothing is clicked or searched for you. */
(function () {
  if (window.__tmHunt) return;
  window.__tmHunt = true;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let cur = null, results = [], busy = false;

  function resultBlock(a) {
    let n = a;
    for (let i = 0; i < 7 && n.parentElement; i++) {
      n = n.parentElement;
      if (n.id === 'rso' || n.id === 'search') break;
      if ((n.innerText || '').length > 120) return n;
    }
    return a.parentElement;
  }

  function findResults() {
    const seen = new Set();
    const out = [];
    // the website button on Google's business profile (right-hand panel or top of the page)
    document.querySelectorAll('#rhs a[href^="http"], [data-attrid] a[href^="http"], .kp-wholepage a[href^="http"]').forEach(a => {
      if (!/^\s*website\s*$/i.test(a.innerText || a.getAttribute('aria-label') || '')) return;
      const href = a.href;
      if (seen.has(href)) return;
      seen.add(href);
      out.push({ href, title: 'Website button on their Google business profile', snippet: '', block: a.closest('[data-attrid]') || a.parentElement, profile: true });
    });
    document.querySelectorAll('#rso a[href^="http"], #search a[href^="http"]').forEach(a => {
      const h3 = a.querySelector('h3');
      if (!h3) return;
      const href = a.href;
      try { if (/(^|\.)google\./.test(new URL(href).hostname)) return; } catch (e) { return; }
      if (seen.has(href)) return;
      seen.add(href);
      const block = resultBlock(a);
      out.push({ href, title: h3.innerText, snippet: block ? block.innerText.slice(0, 600) : '', block });
    });
    return out;
  }

  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }
  function homeOf(u) { try { const x = new URL(u); return x.origin + '/'; } catch (e) { return u; } }

  function render() {
    document.querySelectorAll('.tm-h-mark').forEach(x => x.remove());
    document.querySelectorAll('.tm-h-likely,.tm-h-dir,.tm-h-best').forEach(x => x.classList.remove('tm-h-likely', 'tm-h-dir', 'tm-h-best'));
    results = findResults().map(r => Object.assign(r, SiteFind.rateResult(cur, r.href, r.title + ' ' + r.snippet)));
    results.forEach(r => { if (r.profile) { r.kind = 'likely'; r.score += 8; } });
    const best = results.filter(r => r.kind === 'likely').sort((a, b) => b.score - a.score)[0];
    results.forEach((r, i) => {
      if (!r.block) return;
      const tag = document.createElement('div');
      tag.className = 'tm-h-mark';
      const label = r === best ? '⭐ Best match' : r.kind === 'likely' ? 'Could be them' : r.kind === 'directory' ? 'Directory / social (not their own site)' : '';
      tag.innerHTML = '<span class="tm-h-key">' + (i < 9 ? i + 1 : '') + '</span>' +
        '<button class="tm-h-yes">✓ This is them</button>' +
        '<span class="tm-h-host">' + esc(hostOf(r.href)) + '</span>' + (label ? '<span class="tm-h-lab">' + esc(label) + '</span>' : '');
      tag.querySelector('button').onclick = e => { e.preventDefault(); e.stopPropagation(); answer('found', homeOf(r.href)); };
      r.block.prepend(tag);
      r.block.classList.add(r === best ? 'tm-h-best' : r.kind === 'directory' ? 'tm-h-dir' : r.kind === 'likely' ? 'tm-h-likely' : 'tm-h-plain');
    });
  }

  function panel(st) {
    let p = document.getElementById('tm-h-panel');
    if (!p) { p = document.createElement('div'); p.id = 'tm-h-panel'; document.documentElement.appendChild(p); }
    const l = st.item;
    p.innerHTML =
      '<div class="tm-h-top"><b>🕵️ Website hunt</b><span>' + (st.idx + 1) + ' of ' + st.total + '</span></div>' +
      '<div class="tm-h-body">' +
      '<div class="tm-h-name">' + esc(l.business_name) + '</div>' +
      '<div class="tm-h-muted">' + esc([l.phone, l.location].filter(Boolean).join(' · ')) + '</div>' +
      (l.website ? '<div class="tm-h-muted">Listing shows: ' + esc(hostOf(l.website)) + '</div>' : '') +
      (String(l.site_search || '').startsWith('maybe:')
        ? '<div class="tm-h-maybe">The automatic search found <b>' + esc(hostOf(l.site_search.slice(6))) + '</b> with their name on it, but a different number. ' +
          '<a href="' + esc(l.site_search.slice(6)) + '" target="_blank" rel="noopener">Open it</a><button id="tm-h-maybe">✓ Yes, that\'s theirs (Y)</button></div>'
        : '') +
      '<div class="tm-h-muted">Find their own website in the results and press <b>✓ This is them</b> (or key 1-9).</div>' +
      '<div class="tm-h-row"><input id="tm-h-url" placeholder="or paste their website"><button id="tm-h-save">Save</button></div>' +
      '<div class="tm-h-row"><button id="tm-h-none" class="tm-h-red">✕ No website (N)</button><button id="tm-h-skip">Skip (S)</button></div>' +
      '<div class="tm-h-row"><button id="tm-h-back">← Back (B)</button><button id="tm-h-stop">Stop</button></div>' +
      '<div class="tm-h-muted">Found ' + st.found + ' · no website ' + st.none + '</div>' +
      '<div id="tm-h-msg" class="tm-h-muted"></div></div>';
    const my = p.querySelector('#tm-h-maybe');
    if (my) my.onclick = () => answer('found', l.site_search.slice(6));
    p.querySelector('#tm-h-none').onclick = () => answer('none');
    p.querySelector('#tm-h-skip').onclick = () => answer('skip');
    p.querySelector('#tm-h-back').onclick = () => answer('back');
    p.querySelector('#tm-h-stop').onclick = async () => { await chrome.runtime.sendMessage({ cmd: 'huntStop' }); p.remove(); document.querySelectorAll('.tm-h-mark').forEach(x => x.remove()); };
    p.querySelector('#tm-h-save').onclick = () => {
      const v = p.querySelector('#tm-h-url').value.trim();
      if (!/\.[a-z]{2,}/i.test(v)) { p.querySelector('#tm-h-msg').textContent = 'That does not look like a web address.'; return; }
      answer('found', v);
    };
    const inp = p.querySelector('#tm-h-url');
    ['keydown', 'keyup', 'keypress'].forEach(t => inp.addEventListener(t, e => { e.stopPropagation(); if (t === 'keydown' && e.key === 'Enter') p.querySelector('#tm-h-save').click(); }));
  }

  async function answer(verdict, url) {
    if (busy || !cur) return;
    busy = true;
    const m = document.getElementById('tm-h-msg');
    if (m) m.textContent = verdict === 'found' ? 'Saving ' + hostOf(url) + '…' : 'Next…';
    const r = await chrome.runtime.sendMessage({ cmd: 'huntAnswer', id: cur.id, verdict, url }).catch(e => ({ error: e.message }));
    if (r && r.error) { if (m) m.textContent = r.error; busy = false; return; }
    if (r && r.done) {
      const p = document.getElementById('tm-h-panel');
      if (p) p.querySelector('.tm-h-body').innerHTML = '<div class="tm-h-name">All done ✓</div><div class="tm-h-muted">' + r.found + ' websites found, ' + r.none + ' have none. The found sites are being reviewed now.</div>';
    }
    // the background opens the next search in this tab
  }

  document.addEventListener('keydown', e => {
    if (!cur || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key.toLowerCase();
    if (/^[1-9]$/.test(k) && results[+k - 1]) { e.preventDefault(); answer('found', homeOf(results[+k - 1].href)); }
    else if (k === 'y' && String(cur.site_search || '').startsWith('maybe:')) { e.preventDefault(); answer('found', cur.site_search.slice(6)); }
    else if (k === 'n') { e.preventDefault(); answer('none'); }
    else if (k === 's') { e.preventDefault(); answer('skip'); }
    else if (k === 'b') { e.preventDefault(); answer('back'); }
  }, true);

  function css() {
    const st = document.createElement('style');
    st.textContent = `
#tm-h-panel{position:fixed;right:16px;top:90px;z-index:2147483646;width:290px;background:#0b1626;color:#e8f0ff;border:1px solid #2b6cb0;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.35);font:13px/1.4 system-ui,sans-serif}
#tm-h-panel *{box-sizing:border-box}
#tm-h-panel .tm-h-top{display:flex;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #1e3a5f}
#tm-h-panel .tm-h-body{display:flex;flex-direction:column;gap:7px;padding:10px 12px}
#tm-h-panel .tm-h-name{font-size:15px;font-weight:700}
#tm-h-panel .tm-h-muted{color:#8aa4c4;font-size:12px}
#tm-h-panel .tm-h-row{display:flex;gap:6px}
#tm-h-panel button{flex:1;cursor:pointer;border:0;border-radius:8px;padding:7px 6px;font:600 12.5px system-ui,sans-serif;background:#1e3a5f;color:#e8f0ff}
#tm-h-panel #tm-h-save{flex:0 0 auto;background:#22c55e;color:#04210f}
#tm-h-panel .tm-h-maybe{background:#0f2540;border:1px solid #22c55e;border-radius:10px;padding:8px;font-size:12.5px;display:flex;flex-direction:column;gap:6px}
#tm-h-panel .tm-h-maybe a{color:#7dd3fc}
#tm-h-panel .tm-h-maybe button{background:#22c55e;color:#04210f}
#tm-h-panel .tm-h-red{background:#3f1d24;color:#fca5a5}
#tm-h-panel input{flex:1;min-width:0;background:#0f2540;color:#e8f0ff;border:1px solid #2b6cb0;border-radius:8px;padding:6px 8px;font:13px system-ui,sans-serif}
.tm-h-mark{display:flex;align-items:center;gap:8px;margin:0 0 6px;font:12.5px system-ui,sans-serif}
.tm-h-key{display:inline-block;min-width:20px;text-align:center;background:#1e3a5f;color:#fff;border-radius:6px;font-weight:700;padding:1px 4px}
.tm-h-yes{cursor:pointer;border:0;border-radius:8px;padding:4px 10px;font:600 12.5px system-ui,sans-serif;background:#22c55e;color:#04210f}
.tm-h-host{color:#5f6368;font-weight:600}
.tm-h-lab{color:#188038;font-weight:700}
.tm-h-best{outline:3px solid #22c55e;outline-offset:6px;border-radius:8px}
.tm-h-likely{outline:2px dashed #22c55e;outline-offset:6px;border-radius:8px}
.tm-h-dir{opacity:.45}
.tm-h-dir .tm-h-lab{color:#b3261e}`;
    document.documentElement.appendChild(st);
  }

  (async () => {
    let st;
    try { st = await chrome.runtime.sendMessage({ cmd: 'huntCurrent' }); } catch (e) { return; }
    if (!st || !st.active || !st.item) return;
    cur = st.item;
    css();
    panel(st);
    render();
    // Google sometimes adds results after the first paint
    setTimeout(render, 1500);
  })();

  window.__tmHuntTest = { findResults, render };
})();
