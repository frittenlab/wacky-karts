import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { CONFIG } from '../src/config';

/**
 * M18 I-4: the committed per-track HDRI environment maps were resampled
 * to 1K by scripts/shrink-hdri.mjs (pure-Node RGBE box filter). This
 * guards the committed files against format regressions: each one must
 * parse with the actual runtime loader (three's RGBELoader, headless
 * parse) at the 1K equirect resolution with finite HDR data.
 */
describe('committed HDRI environment maps (M18 I-4)', () => {
  const loader = new RGBELoader();

  for (const [trackId, file] of Object.entries(CONFIG.assets.hdriByTrack)) {
    it(`${trackId}: ${file} parses at 1K with finite data`, () => {
      const path = join(import.meta.dirname, '..', 'public', 'media', file);
      const parsed = loader.parse(readFileSync(path).buffer);
      expect(parsed.width, 'width').toBe(1024);
      expect(parsed.height, 'height').toBe(512);
      const data = parsed.data as Float32Array;
      expect(data.length).toBe(1024 * 512 * 4);
      let nonFinite = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (
          !Number.isFinite(data[i]) ||
          !Number.isFinite(data[i + 1]) ||
          !Number.isFinite(data[i + 2])
        ) {
          nonFinite++;
        }
      }
      expect(nonFinite, 'pixels with non-finite RGB').toBe(0);
    });
  }
});
