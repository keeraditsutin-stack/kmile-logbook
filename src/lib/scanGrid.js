/* Pure image analysis for scanned K-Mile forms (no DOM, unit-testable in Node).
   A page is { w, h, g } where g is a Uint8Array of grey levels (0 = black).
   The table is located from its ruled lines, so every value is read from a
   known cell and check marks are measured rather than guessed by OCR. */

const DARK = 150;
export const SCAN_DPI = 300;

/* Small-angle deskew: the angle whose row projection is the sharpest. */
export function skewOf({ w, h, g }) {
  const pts = [];
  for (let y = 0; y < h; y += 1) for (let x = (y % 4); x < w; x += 4) if (g[y * w + x] < DARK) pts.push(x, y);
  let best = 0, bestScore = -1;
  for (let k = -30; k <= 30; k++) {
    const t = k * 0.0007;                       // about ±1.2°
    const bins = new Int32Array(h + 200);
    for (let i = 0; i < pts.length; i += 2) bins[Math.round(pts[i + 1] - pts[i] * t) + 100]++;
    let s = 0; for (const b of bins) s += b * b;
    if (s > bestScore || (s === bestScore && Math.abs(t) < Math.abs(best))) { bestScore = s; best = t; }
  }
  return best;
}

export function deskew(img) {
  const t = skewOf(img);
  if (!t) return img;
  const { w, h, g } = img, out = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sy = y + Math.round(x * t), sx = x - Math.round(y * t);
    if (sy >= 0 && sy < h && sx >= 0 && sx < w) out[y * w + x] = g[sy * w + sx];
  }
  return { w, h, g: out };
}

const centres = (flags) => {
  const out = [];
  for (let i = 0, s = -1; i <= flags.length; i++) {
    if (flags[i]) { if (s < 0) s = i; } else if (s >= 0) { out.push((s + i - 1) / 2 | 0); s = -1; }
  }
  return out.reduce((a, v) => { if (a.length && v - a[a.length - 1] < 12) a[a.length - 1] = (a[a.length - 1] + v) >> 1; else a.push(v); return a; }, []);
};

/* Vertical rules that run the full height of [y0, y1]. */
function vRules({ w, g }, x0, x1, y0, y1, need = 0.9) {
  const flags = new Uint8Array(w);
  const n = y1 - y0;
  for (let x = Math.max(2, x0); x <= Math.min(w - 3, x1); x++) {
    let c = 0;
    for (let y = y0; y < y1; y++) { const p = y * w + x; if (g[p] < DARK || g[p - 1] < DARK || g[p + 1] < DARK || g[p - 2] < DARK || g[p + 2] < DARK) c++; }
    flags[x] = c >= n * need ? 1 : 0;
  }
  return centres(flags);
}

/* -> { rows:[y…], cols:[x…], head:[y0,y1] } or null when there is no form table. */
export function findGrid(img) {
  const { w, h, g } = img;
  const run = new Int32Array(h), start = new Int32Array(h), end = new Int32Array(h);
  let max = 0;
  for (let y = 2; y < h - 2; y++) {
    let cur = 0, gap = 0, s = 0;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (g[p] < DARK || g[p - w] < DARK || g[p + w] < DARK) { if (!cur) s = x; cur += gap + 1; gap = 0; if (cur > run[y]) { run[y] = cur; start[y] = s; end[y] = x; } }
      else if (cur && ++gap > 6) { cur = 0; gap = 0; }
    }
    if (run[y] > max) max = run[y];
  }
  if (max < w * 0.4) return null;
  const flags = new Uint8Array(h);
  for (let y = 0; y < h; y++) flags[y] = run[y] >= max * 0.93 ? 1 : 0;
  const ys = centres(flags);
  const xs0 = Math.min(...ys.map(y => start[y]).filter((v, i) => run[ys[i]] >= max * 0.93)) - 10;
  const xs1 = Math.max(...ys.map(y => end[y])) + 10;
  let first = -1;
  for (let i = 1; i < ys.length - 1; i++) {
    if (vRules(img, xs0, xs1, ys[i] + 5, ys[i + 1] - 4).length >= 19) { first = i; break; }
  }
  if (first < 0) return null;
  const rows = ys.slice(first);
  const cols = vRules(img, xs0, xs1, rows[0] + 5, rows[rows.length - 1] - 4, 0.85);
  return { rows, cols, head: [ys[first - 1], ys[first]] };
}

/* A cell in a check column: "tick", "dash", "blank", or "unsure". */
export function markIn({ w, g }, x0, y0, x1, y1) {
  const a = x0 + 6, b = y0 + 6, cw = x1 - 6 - a, ch = y1 - 6 - b;
  if (cw < 4 || ch < 4) return "unsure";
  const seen = new Uint8Array(cw * ch);
  let best = null;
  for (let i = 0; i < cw * ch; i++) {
    if (seen[i] || g[(b + (i / cw | 0)) * w + a + i % cw] >= DARK) continue;
    const st = [i]; seen[i] = 1;
    let n = 0, lx = cw, hx = 0, ly = ch, hy = 0;
    while (st.length) {
      const p = st.pop(), px = p % cw, py = p / cw | 0;
      n++; if (px < lx) lx = px; if (px > hx) hx = px; if (py < ly) ly = py; if (py > hy) hy = py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const qx = px + dx, qy = py + dy;
        if (qx < 0 || qy < 0 || qx >= cw || qy >= ch) continue;
        const q = qy * cw + qx;
        if (!seen[q] && g[(b + qy) * w + a + qx] < DARK) { seen[q] = 1; st.push(q); }
      }
    }
    if (!best || n > best.n) best = { n, bw: hx - lx + 1, bh: hy - ly + 1 };
  }
  if (!best || best.n < 14) return "blank";
  if (best.bh >= 13 && best.bw >= 7) return "tick";
  if (best.bh <= 9) return "dash";
  return "unsure";
}

/* Stack cells of one column into a clean strip (rules removed, white gaps). */
export function strip({ w, g }, cells) {
  const PAD = 24, IN = 5;
  const sw = Math.max(...cells.map(c => c.x1 - c.x0)) + 2 * PAD;
  const spans = []; let sh = PAD;
  for (const c of cells) { spans.push([sh, sh + c.y1 - c.y0]); sh += c.y1 - c.y0 + PAD; }
  const out = new Uint8Array(sw * sh).fill(255);
  cells.forEach((c, i) => {
    for (let y = c.y0 + IN; y < c.y1 - IN; y++) for (let x = c.x0 + IN; x < c.x1 - IN; x++)
      out[(spans[i][0] + y - c.y0) * sw + PAD + x - c.x0] = g[y * w + x];
  });
  return { img: { w: sw, h: sh, g: out }, spans };
}

/* 2x bilinear enlargement: small isolated text reads better larger. */
export function enlarge({ w, h, g }) {
  const W = w * 2, H = h * 2, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = x >> 1, b = y >> 1, c = Math.min(w - 1, a + (x & 1)), d = Math.min(h - 1, b + (y & 1));
    out[y * W + x] = (g[b * w + a] + g[b * w + c] + g[d * w + a] + g[d * w + c]) >> 2;
  }
  return { w: W, h: H, g: out };
}
