/* Picture reader (runs in a hidden extension page).
   Reads the words printed on advert pictures with Tesseract.js, all on this computer:
   the pictures are not sent anywhere. Everything it needs is inside the extension. */
let workerP = null;

function getWorker() {
  if (!workerP) {
    const here = chrome.runtime.getURL('ocr/');
    workerP = Tesseract.createWorker('eng', 1, {
      workerPath: here + 'worker.min.js',
      corePath: here + 'tesseract-core-simd-lstm.wasm.js',
      langPath: here.replace(/\/$/, ''),
      workerBlobURL: false,
      cacheMethod: 'none',
      gzip: true
    }).catch(e => { workerP = null; throw e; });
  }
  return workerP;
}

// Load a picture and make it big enough for the reader (small text reads badly).
async function prepare(url) {
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) throw new Error('picture did not load (' + r.status + ')');
  const bmp = await createImageBitmap(await r.blob());
  const scale = Math.min(3, Math.max(1, 1400 / Math.max(bmp.width, bmp.height)));
  const c = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: 'image/png' });
}

async function readAll(urls) {
  const w = await getWorker();
  const out = [];
  for (const u of urls.slice(0, 4)) {
    try {
      const { data } = await w.recognize(await prepare(u));
      // keep lines the reader is fairly sure of
      const lines = (data.text || '').split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length >= 2);
      out.push({ url: u, text: lines.join('\n'), confidence: Math.round(data.confidence || 0) });
    } catch (e) {
      out.push({ url: u, text: '', error: e.message });
    }
  }
  return out;
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (!msg || msg.target !== 'tm-ocr') return false;
  readAll(msg.urls || []).then(results => reply({ results }), e => reply({ error: e.message }));
  return true;
});
