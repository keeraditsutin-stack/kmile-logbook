/* Reads scanned K-Mile forms: grid from scanGrid.js + an injected OCR function
     ocr(img, { whitelist, psm }) -> Promise<[{ text, y, conf }]>  (one per line)
   Two forms are supported and told apart by their columns and header text:
   - AIRCRAFT MAINTENANCE EXPERIENCE LOGBOOK (22 columns, 23 with "Supervision by")
   - On the Job Training Log (21 columns) */
import { uid, clean, toISO, MONTHS } from "./helpers.js";
import { deskew, findGrid, markIn, strip, enlarge } from "./scanGrid.js";
import { parseDuration, inferTrainingCategory, inferAircraftType } from "./pdfParse.js";

const LEAD = ["date", "location", "acType", "acReg", "rating", "privilege"];
const TASKS = ["FOT", "SGH", "RI", "TS", "OPC", "REP", "INSP"];
const T = TASKS.map(k => "task:" + k);
const A3 = ["act:TRAINING", "act:PERFORM", "act:SUPERVISE"];
const LAYOUTS = {
  22: { form: "logbook", keys: [...LEAD, ...T, ...A3, "act:CRS", "ata", "details", "duration", "ref", "remark"] },
  23: { form: "logbook", keys: [...LEAD, ...T, ...A3, "act:CRS", "ata", "details", "duration", "ref", "supervisedBy", "remark"] },
  21: { form: "ojt", keys: [...LEAD, ...T, ...A3, "ata", "details", "duration", "signature", "remark"] },
};
const AZ = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", N = "0123456789";
const WHITELIST = {
  date: N + "/" + AZ + AZ.toLowerCase(), location: AZ, acType: "B-" + N, acReg: AZ + "-",
  ata: N + ",-", duration: N + ":-", ref: AZ + "-" + N, privilege: "B12/-",
};

const clamp = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/* "2/Feb/2026", tolerant of a slash read as another character and of "0ct". */
export function scanDate(s) {
  const m = clean(s).replace(/\s/g, "").match(/^[^\d]*(\d{1,2})\/?([A-Za-z0][A-Za-z]{2})[^\d]{0,2}(20\d{2})$/);
  if (!m) return "";
  const mo = MONTHS[m[2].toLowerCase().replace("0", "o")];
  return mo != null && clamp(mo + 1, +m[1]) ? iso(m[3], mo + 1, +m[1]) : "";
}

/* All-numeric dates: decide day/month order once for the whole form. */
export function numericDates(list) {
  const p = list.map(s => clean(s).replace(/\s/g, "").match(/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/));
  const mdy = p.some(m => m && +m[2] > 12), dmy = p.some(m => m && +m[1] > 12);
  const sure = mdy !== dmy;
  return { sure, dates: p.map(m => { if (!m) return ""; const [mo, d] = mdy && !dmy ? [+m[1], +m[2]] : [+m[2], +m[1]]; return clamp(mo, d) ? iso(m[3], mo, d) : ""; }) };
}

/* Technical-log page numbers rise with time on each aircraft; returns the ids
   that break the rising order (a typing slip on the form, or an OCR slip). */
export function outOfSequence(records) {
  const by = {}, bad = new Set();
  for (const r of records) { const m = /^([A-Z])-(\d{6})$/.exec(r.ref || ""); if (m && r.date) (by[m[1]] ||= []).push({ id: r.id, d: r.date, n: +m[2] }); }
  for (const l of Object.values(by)) {
    l.sort((a, b) => a.d.localeCompare(b.d) || a.n - b.n);
    const len = l.map(() => 1), prev = l.map(() => -1);
    let top = 0;
    l.forEach((x, i) => { for (let j = 0; j < i; j++) if (l[j].n <= x.n && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; } if (len[i] > len[top]) top = i; });
    const keep = new Set(); for (let i = top; i >= 0; i = prev[i]) keep.add(i);
    l.forEach((x, i) => { if (!keep.has(i)) bad.add(x.id); });
  }
  return bad;
}

const fixDetails = (s) => clean(s).replace(/[|_[\]{}]/g, " ").replace(/[‘’`]/g, "'").replace(/\s+([.,])/g, "$1").replace(/\bTvpe\b/g, "Type").replace(/\s+/g, " ").trim();

/* Every column is read twice, at normal and at double size. Where the two
   readings of a cell differ the cell is marked `differ`, so a wrong but
   plausible value (34 read as 3) is shown for checking, never passed silently. */
async function readColumn(img, cells, key, ocr) {
  const { img: st, spans } = strip(img, cells);
  const opt = { whitelist: WHITELIST[key] || "", psm: "6" };
  const pass = async (im, scale) => {
    const got = cells.map(() => ({ text: "", conf: 100 }));
    for (const ln of await ocr(im, opt)) {
      const y = ln.y / scale, i = spans.findIndex(([p, q]) => y >= p - 12 && y <= q + 12);
      if (i < 0) continue;
      got[i].text = clean(got[i].text + " " + ln.text); got[i].conf = Math.min(got[i].conf, ln.conf);
    }
    return got.map(x => ({ ...x, text: key === "details" ? fixDetails(x.text) : tidy(key, x.text) }));
  };
  const one = await pass(st, 1), two = await pass(enlarge(st), 2);
  const good = VALID[key] || (() => true);
  const norm = (t) => (key === "date" ? scanDate(t) || t : key === "details" ? t.toUpperCase().replace(/[^A-Z0-9]/g, "") : t);
  return one.map((x, i) => {
    const y = two[i], gx = good(x.text), gy = good(y.text);
    // same words, different punctuation: keep the reading with more of it
    if (key === "details" && x.text && norm(x.text) === norm(y.text)) return { ...(x.text.length > y.text.length ? x : y), differ: false };
    const pick = gx !== gy ? (gx ? x : y) : y.conf >= x.conf ? y : x;
    return { ...pick, differ: gx && gy && norm(x.text) !== norm(y.text), other: pick === x ? y.text : x.text };
  });
}

const VALID = {
  date: (s) => !!scanDate(s) || /^\d{1,2}\/\d{1,2}\/20\d{2}$/.test(s),
  location: (s) => /^[A-Z]{3}$/.test(s),
  acType: (s) => /^B7[36]7-[3-8]00$/.test(s),
  acReg: (s) => /^HS-[A-Z]{3}$/.test(s),
  ata: (s) => /^(\d{1,2}(,\d{1,2})*|-)$/.test(s),
  duration: (s) => /^(\d{1,2}:\d{2}|-)$/.test(s),
  ref: (s) => /^[A-Z]-\d{6}$/.test(s),
  privilege: (s) => /^(B1|B2|B1\/B2|-)$/.test(s),
};
/* harmless OCR slips with only one possible reading */
const tidy = (k, s) => (k === "ref" ? s.replace(/^([A-Z])-?(\d{6})$/, "$1-$2") : k === "acReg" ? s.replace(/^HS-?([A-Z]{3})$/, "HS-$1") : s);
const LABEL = { date: "Date", location: "Location", acType: "A/C type", acReg: "A/C reg.", ata: "ATA", duration: "Hours", ref: "Reference", details: "Details", privilege: "Privilege" };

async function readPage(raw, ocr) {
  const img = deskew(raw);
  const grid = findGrid(img);
  if (!grid) return null;
  const { rows, cols, head } = grid;
  const layout = LAYOUTS[cols.length - 1];
  if (!layout) return null;
  const { keys, form } = layout;
  const X = (k) => { const i = keys.indexOf(k); return [cols[i], cols[i + 1]]; };

  // confirm the layout from the printed header before trusting the columns
  const headText = async (k) => { const [x0, x1] = X(k); const { img: s } = strip(img, [{ x0, x1, y0: head[0], y1: head[1] }]); return (await ocr(s, { psm: "6" })).map(l => l.text).join(" ").toUpperCase(); };
  if (!/DETAIL|OPERATION|PERFORMED/.test(await headText("details"))) return null;

  // a row holds an entry when its details cell has ink
  const bands = rows.slice(0, -1).map((y0, i) => ({ y0, y1: rows[i + 1] }));
  const ink = (x0, x1, y0, y1) => { let n = 0; for (let y = y0 + 7; y < y1 - 7; y++) for (let x = x0 + 7; x < x1 - 7; x++) if (img.g[y * img.w + x] < 150) n++; return n; };
  const used = bands.filter(b => ink(...X("details"), b.y0, b.y1) > 150);
  const out = used.map(() => ({ text: {}, conf: {}, mark: {}, differ: {} }));

  const want = keys.filter(k => !k.includes(":") && !["rating", "privilege", "remark", "signature"].includes(k));
  if (used.length) for (const k of [...want, "rating", "privilege"]) {
    const [x0, x1] = X(k);
    const cells = used.map(b => ({ x0, x1, ...b }));
    const got = await readColumn(img, cells, k, ocr);
    for (let i = 0; i < cells.length; i++) {
      if ((k === "ata" || k === "duration") && markIn(img, x0, cells[i].y0, x1, cells[i].y1) === "dash") { got[i] = { text: "-", conf: 100 }; }
      // second look, one cell at a time, for anything that is not well-formed
      if (VALID[k] && !VALID[k](got[i].text) && ink(x0, x1, cells[i].y0, cells[i].y1) > 20) {
        const { img: one } = strip(img, [cells[i]]);
        const big = enlarge(one);
        for (const [im, psm] of [[big, "7"], [one, "7"], [big, "8"], [big, "13"], [one, "13"]]) {
          const t = tidy(k, clean((await ocr(im, { whitelist: WHITELIST[k], psm })).map(l => l.text).join(" ")));
          if (VALID[k](t)) { got[i] = { text: t, conf: 80 }; break; }
        }
      }
      out[i].text[k] = got[i].text; out[i].conf[k] = got[i].conf;
      if (got[i].differ) out[i].differ[k] = got[i].other;
    }
  }
  for (const k of keys.filter(x => x.includes(":"))) {
    const [x0, x1] = X(k);
    used.forEach((b, i) => { out[i].mark[k] = markIn(img, x0, b.y0, x1, b.y1); });
  }

  // name / staff ID / licence printed above the table
  const top = { x0: cols[0], x1: cols[cols.length - 1], y0: Math.max(0, head[0] - 330), y1: head[0] };
  const lines = (await ocr(strip(img, [top]).img, { psm: "6" })).map(l => l.text);
  return { form, rows: out, header: lines };
}

function headerMeta(lines, meta) {
  for (const l of lines) {
    const pick = (re) => { const m = l.match(re); return m ? clean(m[1]).replace(/[_|]/g, "").trim() : ""; };
    meta.name ||= pick(/\bName\s*[:;.]?\s*(.+?)\s*(?=Staff\s*ID|License|Organi|$)/i);
    meta.staffId ||= pick(/Staff\s*ID\s*[:;.]?\s*([A-Z0-9 ]{4,})/i);
    meta.license ||= pick(/License\s*No\s*[:;.]?\s*(\S+)/i);
  }
}

/* pages: async iterable of { w, h, g }. */
export async function readScan(pages, ocr, onProgress = () => {}) {
  const meta = {}, all = [], unread = [];
  let form = null, n = 0;
  for await (const p of pages) {
    n++; onProgress(n);
    const r = await readPage(p, ocr);
    if (!r || (form && r.form !== form)) { unread.push(n); continue; }
    form = r.form; headerMeta(r.header, meta);
    r.rows.forEach((x, i) => all.push({ ...x, where: `p.${n} row ${i + 1}` }));
  }
  if (!form) throw new Error("This PDF is a scan, and no K-Mile form table could be found in it. Supported scans: AIRCRAFT MAINTENANCE EXPERIENCE LOGBOOK and On the Job Training Log, upright and with the whole table visible.");

  const num = numericDates(all.map(r => r.text.date));
  const rows = all.map((r, i) => {
    const t = r.text, warn = [];
    const flag = (k) => { if (!warn.some(w => w.k === k)) warn.push({ k, msg: `${LABEL[k] || k} unclear${t[k] ? ` (read as "${clean(t[k]).slice(0, 40)}")` : ""}` }); };
    const date = scanDate(t.date) || num.dates[i];
    if (!date || (!scanDate(t.date) && !num.sure)) flag("date");
    const tasks = {}, activity = {};
    for (const [k, v] of Object.entries(r.mark)) {
      const [grp, name] = k.split(":");
      (grp === "task" ? tasks : activity)[name] = v === "tick";
      if (v === "unsure") warn.push({ k: "marks", msg: `${name} mark unclear` });
    }
    const details = fixDetails(t.details);
    if (!details || r.conf.details < 60) flag("details");
    for (const [k, other] of Object.entries(r.differ)) if (LABEL[k]) warn.push({ k, msg: `${LABEL[k]}: second reading was "${clean(other).slice(0, 90)}"` });
    if (form === "logbook") {
      for (const k of ["location", "acType", "acReg", "privilege", "ata", "duration", "ref"]) if (!VALID[k](t[k])) flag(k);
      if (VALID.ref(t.ref) && /^HS-KM[A-Z]$/.test(t.acReg) && t.ref[0] !== t.acReg[5]) warn.push({ k: "ref", msg: "Reference prefix does not match the A/C reg." });
    }
    return { date, details, tasks, activity, warn, where: r.where, t };
  });
  // entries are written in date order; a step back suggests a misread day
  rows.forEach((r, i) => { if (i && r.date && rows[i - 1].date > r.date) r.warn.push({ k: "date", msg: "Date is earlier than the row above" }); });
  return { form, meta, rows, unread, pages: n };
}

const hours = (s) => { const v = parseDuration(s); return v === "" ? "" : Math.round(v * 100) / 100; };
const none = (s) => (s === "-" ? "" : s);

export function scanToLogbook(scan, normType) {
  const rows = scan.form === "ojt" ? scan.rows.filter(r => Object.values(r.tasks).some(Boolean)) : scan.rows;
  if (!rows.length && scan.form === "ojt") throw new Error("This is an On the Job Training Log containing training courses only. Import it on the Training record page (Import PDF); valid courses then also appear in the logbook automatically.");
  const records = rows.map(r => ({
    id: uid(), date: r.date, location: r.t.location || "", acType: normType(r.t.acType || ""), acReg: r.t.acReg || "",
    // the form prints "A1-LINE"; the app's rating list uses "A1"
    rating: ((r.t.rating || "").toUpperCase().match(/^\W*(A[1-4]|B1\.[1-4]|B[23]|C)\b/) || [])[1] || "A1",
    privilege: VALID.privilege(r.t.privilege) ? r.t.privilege : "-",
    tasks: r.tasks, activity: r.activity, ata: none(r.t.ata || ""), details: r.details,
    duration: hours(none(r.t.duration || "")), ref: none(r.t.ref || ""),
    supervisedBy: none(clean(r.t.supervisedBy || "")), remark: "", category: "direct",
    _warn: r.warn, _where: r.where,
  }));
  const bad = outOfSequence(records);
  records.forEach(r => { if (bad.has(r.id)) r._warn.push({ k: "ref", msg: "Reference number is out of date order for this aircraft; check the tech log" }); });
  return { records, meta: scan.meta, scanned: true, unread: scan.unread };
}

export function scanToTraining(scan) {
  if (scan.form !== "ojt") throw new Error("This is a scanned maintenance experience logbook. Import it on the Logbook record page (Import Excel / PDF).");
  const records = scan.rows.filter(r => r.activity.TRAINING).map(r => ({
    id: uid(), date: r.date, dateTo: r.date, course: r.details, acType: inferAircraftType(r.details), org: "",
    category: inferTrainingCategory(r.details), theoretical: true, practical: false, result: "Pass",
    ref: "", expiry: "", remark: "", _warn: r.warn, _where: r.where,
  }));
  if (!records.length) throw new Error("No rows marked TRAINING were found in this On the Job Training Log.");
  return { records, meta: scan.meta, scanned: true, unread: scan.unread };
}

/* Drop the review-only fields before saving. */
export const stripReview = (records) => records.map(({ _warn, _where, ...r }) => r);
