/* In-app pop-ups. The phone app's WebView doesn't show the browser's own
   confirm()/prompt() boxes (they silently answer "Cancel"), so the app uses these. */
(function () {
  const css = document.createElement('style');
  css.textContent =
    '.dlg-bg{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px}' +
    '.dlg{background:#161c2a;border:1px solid #2a3450;border-radius:14px;padding:18px;width:100%;max-width:360px;color:#e4eaf6;box-shadow:0 10px 40px rgba(0,0,0,.5)}' +
    '.dlg p{margin:0 0 14px;font-size:15px;line-height:1.45;white-space:pre-line}' +
    '.dlg input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:9px;border:1px solid #2a3450;background:#1c2438;color:#e4eaf6;font-size:16px;margin:0 0 14px}' +
    '.dlg .row{display:flex;gap:10px}.dlg button{flex:1;padding:12px;border-radius:10px;border:1px solid #2a3450;background:#1c2438;color:#e4eaf6;font-size:15px;font-weight:600}' +
    '.dlg button.ok{background:#39d98a;border-color:#39d98a;color:#06210f}.dlg button.danger{background:#ff5c7a;border-color:#ff5c7a;color:#fff}';
  document.head.appendChild(css);

  let open = null;
  function dialog(message, opts) {
    opts = opts || {};
    if (open) open.close(opts.input ? null : false);
    return new Promise(resolve => {
      const bg = document.createElement('div');
      bg.className = 'dlg-bg';
      bg.innerHTML = '<div class="dlg" role="dialog"><p></p>' + (opts.input ? '<input>' : '') +
        '<div class="row"><button class="no">' + (opts.cancel || 'Cancel') + '</button><button class="ok' + (opts.danger ? ' danger' : '') + '">' + (opts.ok || 'OK') + '</button></div></div>';
      bg.querySelector('p').textContent = message;
      const inp = bg.querySelector('input');
      if (inp) { inp.value = opts.value == null ? '' : String(opts.value); if (opts.type) inp.type = opts.type; if (opts.type === 'number') inp.inputMode = 'numeric'; }
      const close = v => { if (!bg.parentNode) return; bg.remove(); open = null; resolve(v); };
      open = { close };
      bg.querySelector('.no').onclick = () => close(opts.input ? null : false);
      bg.querySelector('.ok').onclick = () => close(opts.input ? inp.value : true);
      bg.onclick = e => { if (e.target === bg) close(opts.input ? null : false); };
      if (inp) inp.onkeydown = e => { if (e.key === 'Enter') close(inp.value); };
      document.body.appendChild(bg);
      if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 50);
    });
  }
  window.uiConfirm = (message, opts) => dialog(message, opts);
  window.uiPrompt = (message, value, opts) => dialog(message, Object.assign({ input: true, value }, opts || {}));
  /* Android back button closes an open pop-up first */
  window.uiDialogOpen = () => !!open;
  window.uiDialogClose = () => { if (open) open.close(null); };
})();
