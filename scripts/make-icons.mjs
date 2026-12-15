// Generate PWA icons (black disc, green circle, play triangle) as
// PNGs with zero dependencies — the GitHub push tool is text-only,
// so binaries are minted at build time into public/ before vite
// copies it to dist/. Deterministic output.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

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
function png(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const cx = size / 2, cy = size / 2, R = size * 0.42, r = size * 0.18;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    for (let x = 0; x < size; x++) {
      let rgb = [0, 0, 0];
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= R * R) rgb = [29, 185, 84];
      // play triangle
      if (x >= cx - r * 0.7 && x <= cx + r &&
          Math.abs(dy) <= r * (1 - (x - (cx - r * 0.7)) / (r * 1.7)))
        rgb = [0, 0, 0];
      raw.set(rgb, row + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
for (const size of [192, 512])
  writeFileSync(new URL(`../public/icon-${size}.png`, import.meta.url), png(size));
console.info("icons: public/icon-192.png public/icon-512.png");
