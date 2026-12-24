/* Browser side of the scanned-form reader: renders PDF pages and runs
   Tesseract in a web worker. Everything is served from this site (see the
   ocrAssets plugin in vite.config.js), so staff records never leave the
   browser. Loaded on demand, only when a PDF turns out to be a scan. */
import { createWorker } from "tesseract.js";
import { SCAN_DPI } from "./scanGrid.js";
import { readScan } from "./scanParse.js";

const base = new URL(import.meta.env.BASE_URL + "ocr", window.location.href).href;

function toCanvas({ w, h, g }) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d"), d = ctx.createImageData(w, h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { d.data[j] = d.data[j + 1] = d.data[j + 2] = g[i]; d.data[j + 3] = 255; }
  ctx.putImageData(d, 0, 0);
  return c;
}

async function* render(doc) {
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: SCAN_DPI / 72 });
    const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(0, 0, c.width, c.height).data, g = new Uint8Array(c.width * c.height);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    const out = { w: c.width, h: c.height, g };
    c.width = c.height = 0; page.cleanup();
    yield out;
  }
}

export async function readScannedPdf(doc, onProgress = () => {}) {
  const worker = await createWorker("eng", 1, {
    workerPath: base + "/worker.min.js", corePath: base, langPath: base, workerBlobURL: false,
  });
  try {
    const ocr = async (img, { whitelist = "", psm = "6" } = {}) => {
      await worker.setParameters({ tessedit_char_whitelist: whitelist, tessedit_pageseg_mode: psm, user_defined_dpi: String(SCAN_DPI) });
      const { data } = await worker.recognize(toCanvas(img), {}, { text: false, blocks: true });
      return (data.blocks || []).flatMap(b => b.paragraphs).flatMap(p => p.lines)
        .map(l => ({ text: l.text.trim(), conf: l.confidence, y: (l.bbox.y0 + l.bbox.y1) / 2 })).filter(l => l.text);
    };
    return await readScan(render(doc), ocr, n => onProgress(n, doc.numPages));
  } finally { await worker.terminate(); }
}
