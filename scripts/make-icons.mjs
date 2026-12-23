// Generate brand images (black disc, green circle, play triangle) as
// PNGs with zero dependencies — the GitHub push tool is text-only, so
// binaries are minted at build time into public/ before vite copies it
// to dist/. Deterministic output. Outputs: PWA icons (192/512), a
// maskable 512 (disc inside the safe zone), apple-touch-icon (180),
// favicon-32, favicon-48, a multi-size favicon.ico (48/32/16 — Google
// requires a raster favicon at a multiple of 48px), and the 1200x630
// Open Graph / Twitter card (og-image.png).
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { MASCOT_PNGS } from "./mascot-data.mjs";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
// pixel(x, y) -> [r, g, b]
function png(width, height, pixel) {
  const raw = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++)
      raw.set(pixel(x, y), row + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const BLACK = [0, 0, 0];
const GREEN = [29, 185, 84];
const WHITE = [255, 255, 255];
const GREY = [179, 179, 179];
const blend = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Disc + play triangle centred at (cx, cy) with disc radius R, drawn
// over `bg` with 1px anti-aliased edges. Returns null outside the disc.
function discPixel(x, y, cx, cy, R, bg) {
  const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > R + 0.5) return null;
  let rgb = blend(bg, GREEN, clamp01(R + 0.5 - dist));
  const r = R * (0.18 / 0.42); // triangle half-height, as before
  const x0 = cx - r * 0.7, x1 = cx + r;
  if (x + 0.5 >= x0 && x + 0.5 <= x1) {
    const half = r * (1 - (x + 0.5 - x0) / (r * 1.7));
    const t = clamp01(half - Math.abs(dy) + 0.5);
    if (t > 0) rgb = blend(rgb, BLACK, t);
  }
  return rgb;
}

function icon(size, radiusFrac = 0.42) {
  const c = size / 2;
  return png(size, size, (x, y) =>
    discPixel(x, y, c, c, size * radiusFrac, BLACK) ?? BLACK);
}

// --- Vector-stroke lettering for the OG card (only glyphs it uses) ---
// Each glyph is polylines in a unit box (x right, y down, cap height 1),
// rendered as a distance field so edges anti-alias like a real font.
const arc = (cx, cy, rx, ry, a0, a1, n = 24) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = ((a0 + (a1 - a0) * (i / n)) * Math.PI) / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
const GLYPHS = {
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.22, 0.68], [0.78, 0.68]]],
  B: [[[0.05, 1], [0.05, 0], [0.5, 0], ...arc(0.5, 0.25, 0.32, 0.25, -90, 90), [0.05, 0.5]],
      [[0.05, 0.5], [0.55, 0.5], ...arc(0.55, 0.75, 0.35, 0.25, -90, 90), [0.05, 1]]],
  C: [arc(0.52, 0.5, 0.48, 0.5, -40, -320)],
  E: [[[0.85, 0], [0.05, 0], [0.05, 1], [0.85, 1]], [[0.05, 0.5], [0.7, 0.5]]],
  F: [[[0.85, 0], [0.05, 0], [0.05, 1]], [[0.05, 0.5], [0.68, 0.5]]],
  G: [arc(0.52, 0.5, 0.48, 0.5, -40, -320), [[0.58, 0.62], [0.98, 0.62], [0.98, 0.88]]],
  H: [[[0.05, 0], [0.05, 1]], [[0.95, 0], [0.95, 1]], [[0.05, 0.5], [0.95, 0.5]]],
  I: [[[0.5, 0], [0.5, 1]], [[0.15, 0], [0.85, 0]], [[0.15, 1], [0.85, 1]]],
  L: [[[0.05, 0], [0.05, 1], [0.85, 1]]],
  M: [[[0.02, 1], [0.02, 0], [0.5, 0.58], [0.98, 0], [0.98, 1]]],
  N: [[[0.05, 1], [0.05, 0], [0.95, 1], [0.95, 0]]],
  O: [arc(0.5, 0.5, 0.48, 0.5, 0, 360)],
  P: [[[0.05, 1], [0.05, 0], [0.55, 0], ...arc(0.55, 0.27, 0.36, 0.27, -90, 90), [0.05, 0.54]]],
  R: [[[0.05, 1], [0.05, 0], [0.55, 0], ...arc(0.55, 0.27, 0.36, 0.27, -90, 90), [0.05, 0.54]],
      [[0.48, 0.54], [0.95, 1]]],
  S: [[...arc(0.52, 0.27, 0.4, 0.27, -50, -230), ...arc(0.48, 0.73, 0.4, 0.27, 230, 490)]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  U: [[[0.05, 0], [0.05, 0.55], ...arc(0.5, 0.55, 0.45, 0.45, 180, 0), [0.95, 0]]],
  V: [[[0, 0], [0.5, 1], [1, 0]]],
  Y: [[[0, 0], [0.5, 0.45], [1, 0]], [[0.5, 0.45], [0.5, 1]]],
  ",": [[[0.35, 0.85], [0.2, 1.12]]],
  " ": [],
};
// Place a line of text; size = cap height in px.
function placeText({ text, x, y, size, rgb, weight = 0.16 }) {
  const advance = size * 0.92, glyphW = size * 0.78;
  const placed = [];
  [...text].forEach((ch, i) => {
    const strokes = GLYPHS[ch];
    if (!strokes) throw new Error(`make-icons: no glyph for ${JSON.stringify(ch)}`);
    if (!strokes.length) return;
    const gx = x + i * advance;
    placed.push({
      rgb, half: (size * weight) / 2,
      minX: gx - size * weight, maxX: gx + glyphW + size * weight,
      minY: y - size * weight, maxY: y + size * 1.15,
      segments: strokes.flatMap((line) =>
        line.slice(1).map((p, j) => [
          gx + line[j][0] * glyphW, y + line[j][1] * size,
          gx + p[0] * glyphW, y + p[1] * size,
        ])),
    });
  });
  return { placed, width: (text.length - 1) * advance + glyphW };
}
function segDist(px, py, [x0, y0, x1, y1]) {
  const dx = x1 - x0, dy = y1 - y0;
  const t = clamp01(((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function ogImage() {
  const W = 1200, H = 630;
  const discCx = 270, discCy = H / 2, discR = 175;
  const textX = 520;
  const lines = [
    { text: "ENCORE", x: textX, y: 138, size: 104, rgb: WHITE, weight: 0.18 },
    { text: "MUSIC BY THE PEOPLE", x: textX + 2, y: 292, size: 34, rgb: GREEN },
    { text: "FOR THE PEOPLE", x: textX + 2, y: 346, size: 34, rgb: GREEN },
    { text: "LIVE MUSIC NEAR YOU,", x: textX + 2, y: 432, size: 28, rgb: GREY, weight: 0.14 },
    { text: "PLAYABLE TONIGHT", x: textX + 2, y: 476, size: 28, rgb: GREY, weight: 0.14 },
  ];
  const glyphs = [];
  for (const l of lines) {
    const { placed, width } = placeText(l);
    if (l.x + width > W - 40)
      throw new Error(`make-icons: OG line too wide: ${l.text}`);
    glyphs.push(...placed);
  }
  return png(W, H, (x, y) => {
    // Near-black vertical gradient, Spotify-style.
    let rgb = blend([18, 18, 18], BLACK, y / H);
    const disc = discPixel(x, y, discCx, discCy, discR, rgb);
    if (disc) return disc;
    for (const g of glyphs) {
      if (x < g.minX || x > g.maxX || y < g.minY || y > g.maxY) continue;
      let d = Infinity;
      for (const s of g.segments) d = Math.min(d, segDist(x + 0.5, y + 0.5, s));
      const t = clamp01(g.half + 0.5 - d);
      if (t > 0) rgb = blend(rgb, g.rgb, t);
    }
    return rgb;
  });
}

const out = (name, buf) =>
  writeFileSync(new URL(`../public/${name}`, import.meta.url), buf);

out("icon-192.png", icon(192));
out("icon-512.png", icon(512));
// Maskable: keep the disc inside the central safe zone (80% diameter).
out("icon-maskable-512.png", icon(512, 0.34));
out("apple-touch-icon.png", icon(180));
const favicon16 = icon(16);
const favicon32 = icon(32);
const favicon48 = icon(48);
out("favicon-32.png", favicon32);
out("favicon-48.png", favicon48);
// favicon.ico: multi-size ICO container with PNG-compressed entries
// (48/32/16), for clients that request /favicon.ico directly instead of
// reading the <link> tags. The 48px entry matters: Google only accepts
// raster favicons whose size is a multiple of 48px (SVG is exempt), so a
// 32px-only ICO gets skipped and search results fall back to the globe.
function icoFromPngs(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4); // image count
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, buf } of images) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; // width (0 means 256)
    e[1] = size >= 256 ? 0 : size; // height
    e.writeUInt16LE(1, 4); // color planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(buf.length, 8); // PNG data length
    e.writeUInt32LE(offset, 12); // PNG data offset
    offset += buf.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.buf)]);
}
out("favicon.ico", icoFromPngs([
  { size: 48, buf: favicon48 },
  { size: 32, buf: favicon32 },
  { size: 16, buf: favicon16 },
]));
out("og-image.png", ogImage());
for (const [name, b64] of Object.entries(MASCOT_PNGS))
  out(name, Buffer.from(b64, "base64"));
console.info(
  "icons: public/icon-192.png public/icon-512.png " +
  "public/icon-maskable-512.png public/apple-touch-icon.png " +
  "public/favicon-32.png public/favicon-48.png public/favicon.ico public/og-image.png " +
  Object.keys(MASCOT_PNGS).map((n) => `public/${n}`).join(" "));
