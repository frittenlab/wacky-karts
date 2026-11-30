#!/usr/bin/env node
/**
 * Shrink the committed equirectangular HDRI environment maps (M18 I-4).
 *
 * The .hdr files under public/media/hdri/ were committed at 2K
 * (2048x1024, 5.7-6.5 MB each) but are only ever consumed by
 * PMREMGenerator.fromEquirectangular, whose irradiance output at the
 * distances this game renders at is indistinguishable from a 1K source
 * (spot-checked by eye on all three tracks). This script decodes the
 * Radiance RGBE data in pure Node (no ImageMagick, no native deps),
 * box-filters it down to the target width and re-encodes it in place.
 *
 * Idempotent: files already at or below the target width are skipped.
 *
 * Usage: node scripts/shrink-hdri.mjs [targetWidth=1024]
 */

import { readFile, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const HDRI_DIR = join(import.meta.dirname, '..', 'public', 'media', 'hdri');

// --- Radiance RGBE decode ---------------------------------------------------

/** Decode one RLE/flat scanline; returns [pixels(u8 width*4), nextPos]. */
function decodeScanline(buf, pos, width) {
  const out = Buffer.allocUnsafe(width * 4);
  // New-style RLE: 0x02 0x02 <width hi> <width lo>, then 4 component planes.
  if (buf[pos] === 0x02 && buf[pos + 1] === 0x02 && buf[pos + 2] * 256 + buf[pos + 3] === width) {
    pos += 4;
    for (let c = 0; c < 4; c++) {
      let p = c;
      let remaining = width;
      while (remaining > 0) {
        const count = buf[pos++];
        if (count > 128) {
          const run = count & 0x7f;
          const value = buf[pos++];
          for (let i = 0; i < run; i++) out[p + i * 4] = value;
          p += run * 4;
          remaining -= run;
        } else {
          for (let i = 0; i < count; i++) out[p + i * 4] = buf[pos++];
          p += count * 4;
          remaining -= count;
        }
      }
      if (remaining !== 0) throw new Error('corrupt RLE scanline');
    }
    return [out, pos];
  }
  // Legacy flat scanline: width * 4 raw bytes.
  buf.copy(out, 0, pos, pos + width * 4);
  return [out, pos + width * 4];
}

/** Parse a .hdr file into { width, height, rgbe, headerLines }. */
function parseHdr(buf) {
  const magic = '#?';
  if (buf.subarray(0, 2).toString('latin1') !== magic) {
    throw new Error('not a Radiance HDR file');
  }
  // Header lines end with the resolution line, then pixel data starts.
  let pos = 0;
  let width;
  let height;
  const headerLines = [];
  for (;;) {
    const eol = buf.indexOf(0x0a, pos);
    if (eol < 0) throw new Error('unterminated header');
    const line = buf.subarray(pos, eol).toString('latin1');
    pos = eol + 1;
    const m = line.match(/^-Y (\d+) \+X (\d+)$/);
    if (m) {
      height = Number(m[1]);
      width = Number(m[2]);
      break;
    }
    headerLines.push(line);
  }
  const rgbe = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y++) {
    const [scan, next] = decodeScanline(buf, pos, width);
    scan.copy(rgbe, y * width * 4);
    pos = next;
  }
  return { width, height, rgbe, headerLines };
}

// --- Resample ----------------------------------------------------------------

/** RGBE bytes to linear floats (three.js RGBELoader convention). */
function rgbeToLinear(bytes, offset, out) {
  const e = bytes[offset + 3];
  if (e === 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  const f = 2 ** (e - 128 - 8);
  out[0] = bytes[offset] * f;
  out[1] = bytes[offset + 1] * f;
  out[2] = bytes[offset + 2] * f;
}

/**
 * Box-filter resample (integer blocks). Exact 2:1 halving for our files,
 * but general enough for any integer target that divides cleanly; each
 * target pixel averages the source block that maps to it (never empty).
 */
function resample(src, w0, h0, w, h) {
  const dst = Buffer.alloc(w * h * 4);
  const px = [0, 0, 0];
  for (let ty = 0; ty < h; ty++) {
    const y0 = Math.floor((ty * h0) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h0) / h));
    for (let tx = 0; tx < w; tx++) {
      const x0 = Math.floor((tx * w0) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w0) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          rgbeToLinear(src, (y * w0 + x) * 4, px);
          r += px[0];
          g += px[1];
          b += px[2];
          n++;
        }
      }
      linearToRgba(r / n, g / n, b / n, dst, (ty * w + tx) * 4);
    }
  }
  return dst;
}

/** Linear floats to RGBE bytes (classic Radiance frexp encoding). */
function linearToRgba(r, g, b, out, offset) {
  const vmax = Math.max(r, g, b);
  if (vmax < 1e-32) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 0;
    return;
  }
  let e = Math.floor(Math.log2(vmax)) + 1; // vmax = m * 2^e, m in [0.5, 1)
  const m = vmax / 2 ** e;
  if (m >= 1) {
    // log2 rounding edge (vmax an exact power of two)
    e += 1;
  }
  const scale = (m * 256) / vmax;
  out[offset] = Math.min(255, Math.round(r * scale));
  out[offset + 1] = Math.min(255, Math.round(g * scale));
  out[offset + 2] = Math.min(255, Math.round(b * scale));
  out[offset + 3] = e + 128;
}

// --- Encode -------------------------------------------------------------------

/** RLE-encode one component plane: runs of 3+ become run packets. */
function rlePlane(plane) {
  const out = [];
  let i = 0;
  while (i < plane.length) {
    let run = 1;
    while (run < 127 && i + run < plane.length && plane[i + run] === plane[i]) {
      run++;
    }
    if (run >= 3) {
      out.push(0x80 | run, plane[i]);
      i += run;
    } else {
      // Literals until a run of 3+ begins or 127 bytes are collected.
      let lit = 0;
      while (lit < 127 && i + lit < plane.length) {
        let r = 1;
        while (i + lit + r < plane.length && plane[i + lit + r] === plane[i + lit]) {
          r++;
        }
        if (r >= 3) break;
        lit++;
      }
      out.push(lit);
      for (let k = 0; k < lit; k++) out.push(plane[i + k]);
      i += lit;
    }
  }
  return out;
}

/** Encode an RGBE pixel buffer back to a complete .hdr file. */
function encodeHdr(rgbe, width, height, headerLines) {
  const header = headerLines.join('\n') + `\n-Y ${height} +X ${width}\n`;
  const chunks = [Buffer.from(header, 'latin1')];
  const marker = Buffer.from([0x02, 0x02, width >> 8, width & 0xff]);
  for (let y = 0; y < height; y++) {
    chunks.push(marker);
    for (let c = 0; c < 4; c++) {
      const plane = Buffer.allocUnsafe(width);
      for (let x = 0; x < width; x++) {
        plane[x] = rgbe[(y * width + x) * 4 + c];
      }
      const encoded = rlePlane(plane);
      chunks.push(Buffer.from(encoded));
    }
  }
  return Buffer.concat(chunks);
}

// --- Main ---------------------------------------------------------------------

const targetWidth = Number(process.argv[2] ?? 1024);
if (!Number.isInteger(targetWidth) || targetWidth < 16) {
  console.error(`invalid target width: ${process.argv[2]}`);
  process.exit(1);
}

const files = readdirSync(HDRI_DIR).filter((f) => f.endsWith('.hdr'));
if (files.length === 0) {
  console.error(`no .hdr files in ${HDRI_DIR}`);
  process.exit(1);
}

for (const file of files) {
  const path = join(HDRI_DIR, file);
  const before = await readFile(path);
  const { width, height, rgbe, headerLines } = parseHdr(before);

  if (width <= targetWidth) {
    console.log(`${file}: ${width}x${height} already <= ${targetWidth}, skipped`);
    continue;
  }
  const targetHeight = Math.round((height * targetWidth) / width);
  const resampled = resample(rgbe, width, height, targetWidth, targetHeight);
  const encoded = encodeHdr(resampled, targetWidth, targetHeight, headerLines);
  await writeFile(path, encoded);
  const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
  console.log(
    `${file}: ${width}x${height} -> ${targetWidth}x${targetHeight}, ` +
      `${kb(before.length)} -> ${kb(encoded.length)}`,
  );
}
