import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractPagesFromFile } from "../testlib/extractPagesNode.mjs";
import { parseLogbookPages, parseDuration } from "../src/lib/pdfParse.js";
import { parseLogbookXlsx, normType, isTrue } from "../src/lib/excelImport.js";

const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples");
const on = (o) => Object.keys(o).filter(k => o[k]).join("+");

test("logbook PDF stored as rotated (/Rotate 90) pages is read in full", async () => {
  const pages = await extractPagesFromFile(path.join(SAMPLES, "yingnarong_logbook.pdf"));
  const { records, meta } = parseLogbookPages(pages, normType);
  assert.equal(records.length, 298);
  assert.equal(meta.name, "MR. YINGNARONG CHAMNANNARONG");
  assert.equal(meta.staffId, "KMA 0177");
  const first = records[0];
  assert.equal(first.date, "2022-05-27");
  assert.equal(first.acReg, "HS-KMB");
  assert.equal(on(first.tasks), "INSP");
  assert.equal(on(first.activity), "CRS");
  assert.equal(first.ata, "55");
  assert.equal(first.ref, "LOG B-006479");
  // wrapped details and the reference on the continuation line stay with their row
  const r = records.find(x => x.date === "2022-08-20");
  assert.equal(r.ref, "LOG B-006808");
  assert.match(r.details, /RIGHT SIDE DUE TO NOT ILLUMINATED\.$/);
  const r3 = records.find(x => x.date === "2026-08-07");
  assert.match(r3.details, /DATA ERROR, REPLACED DTCU AND TEST\.$/);
  assert.equal(records.find(x => x.date === "2022-06-28").duration, 0.5);   // "30 MIN."
  assert.equal(records.find(x => x.date === "2024-11-30").duration, 2);     // "2 HRS."
  assert.ok(records.every(x => x.details && x.ref));
});

test("logbook xlsx: '/' marks, wrapped detail rows, 'N HRS' and dates", () => {
  const { records } = parseLogbookXlsx(new Uint8Array(fs.readFileSync(path.join(SAMPLES, "yingnarong_logbook.xlsx"))));
  assert.equal(records.length, 13);
  const a = records[0];
  assert.equal(a.date, "2025-05-20");
  assert.equal(on(a.tasks), "RI+INSP");
  assert.equal(on(a.activity), "PERFORM");
  assert.equal(a.duration, 5);
  assert.equal(a.details, "REPLACED FAN BLADE NO.36 AND NO.17 NO ENGINE NO.2 DUE TO FOUND BLADE NO.36 WAS TORN.");
});

test("xlsx and PDF of the same logbook agree on task type and activity", async () => {
  const pdf = parseLogbookPages(await extractPagesFromFile(path.join(SAMPLES, "yingnarong_logbook.pdf")), normType).records;
  const { records } = parseLogbookXlsx(new Uint8Array(fs.readFileSync(path.join(SAMPLES, "yingnarong_logbook.xlsx"))));
  for (const x of records) {
    const p = pdf.find(r => r.date === x.date && r.acReg === x.acReg);
    assert.ok(p, x.date);
    assert.equal(on(p.tasks), on(x.tasks), x.date);
    assert.equal(on(p.activity), on(x.activity), x.date);
  }
});

test("check-mark and duration helpers", () => {
  for (const v of ["/", "√", "✓", "ü", "x", "X", 1, true]) assert.equal(isTrue(v), true, String(v));
  for (const v of [null, "", " ", "-", "0", 0, "N/A", false]) assert.equal(isTrue(v), false, String(v));
  assert.equal(parseDuration("1.5 HRS."), 1.5);
  assert.equal(parseDuration("1 HR"), 1);
  assert.equal(parseDuration("15 MIN."), 0.25);
  assert.equal(parseDuration("1:30"), 1.5);
  assert.equal(parseDuration(0.25), 6);
});
