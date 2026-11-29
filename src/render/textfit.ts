import { GAME_TITLE } from '../config';

/**
 * Shared text fitting (M13 play-test fix): "WACKY KARTS" and every
 * slogan and sponsor name must fit their canvas with at least 8% of the
 * text box free on every side - the logo used to draw at a fixed
 * 52%-of-height size and run past narrow boards, and the banner fit
 * allowed only ~6% per side. Pure logic with an injected measure
 * function, so the headless vitest suite can verify the fit without a
 * DOM or canvas; the drawing modules pass their real ctx.measureText.
 */

/** Minimum free margin per side, as a fraction of the text box. */
export const TEXT_MARGIN_PER_SIDE = 0.08;

/** Measure a text's width (px) at a font size (px). */
export type MeasureText = (text: string, fontPx: number) => number;

/** Measure one character's width (px) at a font size (px). */
export type MeasureChar = (ch: string, fontPx: number) => number;

/** Banner canvas sizes (px), keyed by board variant. */
export const BANNER_CANVAS = {
  wide: { w: 768, h: 352 },
  narrow: { w: 640, h: 224 },
} as const;

export type BannerStyleKind = 'wood' | 'rock' | 'neon';

/**
 * The text box a banner style fits its text into (px): the wood and
 * rock boxes keep clear of their boards' plank gaps, screws and mottled
 * edges, and the neon box is one half-canvas tile - the text is drawn
 * twice, half a canvas apart, for the seamless scroll, so each copy
 * must fit its own half. fitFontPx adds the 8% per-side margin inside
 * the box. Shared with the headless fit test (M13 fix).
 */
export function bannerTextBox(style: BannerStyleKind, wide: boolean): { w: number; h: number } {
  const c = wide ? BANNER_CANVAS.wide : BANNER_CANVAS.narrow;
  if (style === 'wood') return { w: c.w, h: c.h * 0.62 };
  if (style === 'rock') return { w: c.w, h: c.h * 0.55 };
  return { w: c.w * 0.5, h: c.h * 0.5 };
}

/**
 * Largest font size for `text` that fits a `boxW` x `boxH` box with
 * TEXT_MARGIN_PER_SIDE of the box free on every side: the size starts at
 * the margined box height and shrinks until the measured width fits the
 * margined box width. The vertical extent of a line of type stays within
 * ~1.2x the font size, so the size cap keeps the vertical margin too.
 */
export function fitFontPx(measure: MeasureText, text: string, boxW: number, boxH: number): number {
  const maxW = boxW * (1 - 2 * TEXT_MARGIN_PER_SIDE);
  let size = boxH * (1 - 2 * TEXT_MARGIN_PER_SIDE);
  let guard = 0;
  while (measure(text, size) > maxW && guard++ < 200 && size > 0) {
    size *= 0.92;
  }
  return size;
}

/** The laid-out WACKY KARTS logo block (pure; see logoLayout). */
export interface LogoLayout {
  /** Wordmark font size (px). */
  fontSize: number;
  /** Inter-letter and inter-word gaps (px), as in the drawn wordmark. */
  letterSpacing: number;
  wordGap: number;
  /** Checkered flag size and its gap to the wordmark (px). */
  flagSize: number;
  flagGap: number;
  /** Measured wordmark width, and the full block width (flag + gap + text). */
  textWidth: number;
  total: number;
  /** Left edge of the centred block; where the wordmark text starts. */
  startX: number;
  textX: number;
}

/**
 * Layout of the game logo in a `width` x `height` canvas (pure): the
 * wordmark plus checkered flag, centred as one block and shrunk until
 * the whole block fits the canvas width with at least 8% margin per
 * side. The brand proportions (wordmark 52% of the canvas height, flag
 * 44%, gap 12%) scale together, and the per-letter wobble in the drawn
 * wordmark stays within a few percent of the font size - so the block
 * also keeps its vertical margins. `measure` returns one character's
 * width at a font size; tests inject a synthetic metric.
 */
export function logoLayout(width: number, height: number, measure: MeasureChar): LogoLayout {
  const usable = width * (1 - 2 * TEXT_MARGIN_PER_SIDE);
  const letters = GAME_TITLE.toUpperCase().split('');
  const widthAt = (fs: number): number => {
    let w = 0;
    for (const ch of letters) {
      w += measure(ch, fs) + (ch === ' ' ? fs * 0.35 : fs * 0.02);
    }
    return w;
  };

  let fontSize = height * 0.52;
  let flagSize = fontSize * (0.44 / 0.52);
  let flagGap = fontSize * (0.12 / 0.52);
  let textWidth = widthAt(fontSize);
  let total = flagSize + flagGap + textWidth;
  // Shrink the whole block - flag included - until it fits (M13 fix for
  // the cut-off wordmark on narrow boards).
  let guard = 0;
  while (total > usable && guard++ < 100 && fontSize > 0) {
    fontSize *= 0.92;
    flagSize = fontSize * (0.44 / 0.52);
    flagGap = fontSize * (0.12 / 0.52);
    textWidth = widthAt(fontSize);
    total = flagSize + flagGap + textWidth;
  }

  const startX = (width - total) / 2;
  return {
    fontSize,
    letterSpacing: fontSize * 0.02,
    wordGap: fontSize * 0.35,
    flagSize,
    flagGap,
    textWidth,
    total,
    startX,
    textX: startX + flagSize + flagGap,
  };
}
