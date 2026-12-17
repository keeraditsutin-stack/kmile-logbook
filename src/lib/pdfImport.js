import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { parseTrainingPages, parseLogbookPages, groupLines } from "./pdfParse.js";
import { normType } from "./excelImport.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/* Extract positioned text lines from every page of a PDF. */
export async function extractPages(arrayBuffer) {
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push(groupLines(tc.items, vp, pdfjsLib.Util));
  }
  try { doc.destroy(); } catch { /* noop */ }
  return pages;
}

export async function parseTrainingPdf(arrayBuffer) {
  return parseTrainingPages(await extractPages(arrayBuffer));
}

export async function parseLogbookPdf(arrayBuffer) {
  return parseLogbookPages(await extractPages(arrayBuffer), normType);
}
