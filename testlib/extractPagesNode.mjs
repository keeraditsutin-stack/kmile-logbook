// Test-only helper: extracts the same { y, items:[{s,x}] } "pages" shape
// that src/lib/pdfImport.js produces in the browser, but runs directly in
// Node (via pdfjs-dist's legacy build) so the pure parsers in src/lib can be
// exercised against the real sample PDFs without a browser.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import fs from "node:fs";
import { groupLines } from "../src/lib/pdfParse.js";

export async function extractPagesFromFile(path) {
  const data = new Uint8Array(fs.readFileSync(path));
  const doc = await pdfjsLib.getDocument({ data, verbosity: 0 }).promise;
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
