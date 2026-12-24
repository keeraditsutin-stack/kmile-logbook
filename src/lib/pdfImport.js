import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { parseTrainingPages, parseLogbookPages, groupLines } from "./pdfParse.js";
import { normType } from "./excelImport.js";
import { scanToLogbook, scanToTraining } from "./scanParse.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const load = (arrayBuffer) => pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;

async function pagesOf(doc) {
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push(groupLines(tc.items, vp, pdfjsLib.Util));
  }
  return pages;
}

/* Extract positioned text lines from every page of a PDF. */
export async function extractPages(arrayBuffer) {
  const doc = await load(arrayBuffer);
  try { return await pagesOf(doc); } finally { try { doc.destroy(); } catch { /* noop */ } }
}

/* Text PDFs go straight to the table parsers. A PDF with no text at all is a
   scan: its pages are read as images (OCR) and come back with `scanned: true`
   and per-record `_warn` notes for the review screen. */
async function parse(arrayBuffer, fromText, fromScan, onProgress) {
  const doc = await load(arrayBuffer);
  try {
    const pages = await pagesOf(doc);
    const chars = pages.flat().flatMap(l => l.items).reduce((n, i) => n + i.s.trim().length, 0);
    if (chars > 20 * doc.numPages) return fromText(pages);
    const { readScannedPdf } = await import("./scanImport.js");
    return fromScan(await readScannedPdf(doc, onProgress));
  } finally { try { doc.destroy(); } catch { /* noop */ } }
}

export const parseTrainingPdf = (arrayBuffer, onProgress) =>
  parse(arrayBuffer, parseTrainingPages, scanToTraining, onProgress);

export const parseLogbookPdf = (arrayBuffer, onProgress) =>
  parse(arrayBuffer, p => parseLogbookPages(p, normType), s => scanToLogbook(s, normType), onProgress);
