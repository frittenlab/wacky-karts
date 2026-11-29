import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  BANNER_CANVAS,
  TEXT_MARGIN_PER_SIDE,
  bannerTextBox,
  fitFontPx,
  logoLayout,
  type MeasureChar,
  type MeasureText,
} from '../src/render/textfit';

/**
 * M13 play-test fix: "WACKY KARTS" was cut off on the title screen and
 * the in-game boards - text wider than its canvas. Every text is now
 * fitted by the pure routines in render/textfit.ts (the same ones the
 * drawing code calls with the real ctx.measureText), keeping at least
 * 8% of the text box free per side. vitest runs headless (no DOM, no
 * canvas), so these tests inject a conservative Arial-Black-like
 * metric - deliberately wider than the real face - into those routines.
 */

/** Conservative Arial Black metric: caps ~0.78em, space ~0.35em. */
const measureChar: MeasureChar = (ch, fontPx) => fontPx * (ch === ' ' ? 0.35 : 0.78);

const measureText: MeasureText = (text, fontPx) => {
  const spaces = text.split(' ').length - 1;
  return fontPx * (0.78 * (text.length - spaces) + 0.35 * spaces);
};

/** The canvases the logo is drawn on: the DOM title screen and the
 * gantry / billboard board texture (render/logo.ts). */
const LOGO_CANVASES = [
  { name: 'title screen', w: 960, h: 280 },
  { name: 'gantry board texture', w: 768, h: 240 },
] as const;

describe('M13 fix: banner and logo text fits its canvas', () => {
  it('fits the logo block into every canvas it is drawn on', () => {
    for (const { name, w, h } of LOGO_CANVASES) {
      const layout = logoLayout(w, h, measureChar);
      expect(
        layout.total,
        `${name}: flag + wordmark wider than the margined canvas`,
      ).toBeLessThanOrEqual(w * (1 - 2 * TEXT_MARGIN_PER_SIDE) + 1e-6);
      expect(layout.startX, `${name}: left margin`).toBeGreaterThanOrEqual(
        w * TEXT_MARGIN_PER_SIDE - 1e-6,
      );
      expect(w - (layout.startX + layout.total), `${name}: right margin`).toBeGreaterThanOrEqual(
        w * TEXT_MARGIN_PER_SIDE - 1e-6,
      );
      // The brand size never grows past the drawn wordmark proportion.
      expect(layout.fontSize, `${name}: font size cap`).toBeLessThanOrEqual(h * 0.52 + 1e-6);
    }
  });

  it('shrinks the logo on narrow boards instead of cutting it off', () => {
    // A banner-cloth-width canvas: the fixed 52%-of-height size cannot
    // fit, so the layout must shrink the whole block.
    const layout = logoLayout(320, 240, measureChar);
    expect(layout.total).toBeLessThanOrEqual(320 * (1 - 2 * TEXT_MARGIN_PER_SIDE) + 1e-6);
    expect(layout.fontSize).toBeLessThan(240 * 0.52);
  });

  it('fits every banner text into its style box with the margin', () => {
    for (const wide of [false, true]) {
      for (const style of ['wood', 'rock', 'neon'] as const) {
        const box = bannerTextBox(style, wide);
        for (const entry of CONFIG.banners.texts) {
          const size = fitFontPx(measureText, entry.text, box.w, box.h);
          expect(
            measureText(entry.text, size),
            `${style}${wide ? ' wide' : ' narrow'}: "${entry.text}" overflows its box`,
          ).toBeLessThanOrEqual(box.w * (1 - 2 * TEXT_MARGIN_PER_SIDE) + 1e-6);
          expect(size, `${style}: "${entry.text}" size cap`).toBeLessThanOrEqual(
            box.h * (1 - 2 * TEXT_MARGIN_PER_SIDE) + 1e-6,
          );
          expect(size, `${style}: "${entry.text}" still drawable`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('keeps each neon scroll copy narrower than half the canvas', () => {
    // The neon texture draws the text twice, half a canvas apart, for a
    // seamless scroll - each copy must stay inside its own half.
    for (const wide of [false, true]) {
      const canvas = wide ? BANNER_CANVAS.wide : BANNER_CANVAS.narrow;
      const box = bannerTextBox('neon', wide);
      for (const entry of CONFIG.banners.texts) {
        const size = fitFontPx(measureText, entry.text, box.w, box.h);
        expect(
          measureText(entry.text, size),
          `neon${wide ? ' wide' : ' narrow'}: "${entry.text}" copies would collide`,
        ).toBeLessThanOrEqual(canvas.w / 2 + 1e-6);
      }
    }
  });
});
