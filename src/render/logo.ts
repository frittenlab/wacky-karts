import * as THREE from 'three';
import { GAME_TITLE } from '../config';

/**
 * The WACKY KARTS logo, drawn in code (PLAN.md §7 M13): bold italic
 * letters with a per-letter wobble and a checkered flag. One drawing
 * routine feeds every consumer - the DOM title screen (menus.ts), the
 * start-gantry board and the logo billboards (render/banners.ts) - so
 * the brand lives in exactly one place, next to GAME_TITLE.
 *
 * Wobble offsets are fixed tables, not runtime randomness: the logo is
 * deterministic everywhere it appears.
 */

/** Per-letter lean (rad) and vertical offset (px at the reference size). */
const WOBBLE_ROT = [0.05, -0.04, 0.06, -0.05, 0.03, 0, -0.06, 0.04, -0.03, 0.05, -0.04];
const WOBBLE_Y = [3, -2, 4, -3, 2, 0, -4, 3, -2, 4, -3];

/** Logo palette (artwork constants, like the material colours in raceView). */
const GOLD = '#ffc93e';
const LIGHT = '#fff6e8';
const OUTLINE = '#3a2410';
const FLAG_A = '#20242c';
const FLAG_B = '#f4f4f4';

function logoFont(sizePx: number): string {
  return `italic 900 ${sizePx}px "Arial Black", "Segoe UI Black", system-ui, sans-serif`;
}

/**
 * Draw the logo into a 2D context, scaled to `width` x `height`. The
 * canvas is left transparent so the logo composites onto any backdrop.
 */
export function drawGameLogo(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const letters = GAME_TITLE.toUpperCase().split('');
  const fontSize = height * 0.52;
  ctx.font = logoFont(fontSize);
  ctx.textBaseline = 'middle';

  // Measure the wordmark so the flag + text centres as one block.
  const letterSpacing = fontSize * 0.02;
  const wordGap = fontSize * 0.35;
  let textWidth = 0;
  for (const ch of letters) {
    textWidth += ctx.measureText(ch).width + (ch === ' ' ? wordGap : letterSpacing);
  }
  const flagSize = height * 0.44;
  const flagGap = height * 0.12;
  const total = flagSize + flagGap + textWidth;
  if (total > width) {
    // Narrow boards (banner cloth): text only, no flag.
    drawWordmark(
      ctx,
      letters,
      (width - textWidth) / 2,
      height / 2,
      fontSize,
      letterSpacing,
      wordGap,
    );
    return;
  }

  // Checkered flag, slightly tilted, left of the wordmark.
  ctx.save();
  ctx.translate((width - total) / 2 + flagSize / 2, height / 2);
  ctx.rotate(-0.12);
  const cells = 4;
  const cell = flagSize / cells;
  ctx.fillStyle = OUTLINE;
  ctx.fillRect(-flagSize / 2 - 2, -flagSize / 2 - 2, flagSize + 4, flagSize + 4);
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? FLAG_A : FLAG_B;
      ctx.fillRect(-flagSize / 2 + col * cell, -flagSize / 2 + row * cell, cell, cell);
    }
  }
  ctx.restore();

  drawWordmark(
    ctx,
    letters,
    (width - total) / 2 + flagSize + flagGap,
    height / 2,
    fontSize,
    letterSpacing,
    wordGap,
  );
}

function drawWordmark(
  ctx: CanvasRenderingContext2D,
  letters: string[],
  startX: number,
  centerY: number,
  fontSize: number,
  letterSpacing: number,
  wordGap: number,
): void {
  let x = startX;
  letters.forEach((ch, i) => {
    const w = ctx.measureText(ch).width;
    if (ch !== ' ') {
      const rot = WOBBLE_ROT[i % WOBBLE_ROT.length]!;
      const dy = WOBBLE_Y[i % WOBBLE_Y.length]! * (fontSize / 100);
      ctx.save();
      ctx.translate(x + w / 2, centerY + dy);
      ctx.rotate(rot);
      // "WACKY" in gold, "KARTS" in light cream; both outlined + shadowed.
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(20, 12, 4, 0.55)';
      ctx.shadowBlur = fontSize * 0.12;
      ctx.shadowOffsetY = fontSize * 0.06;
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = fontSize * 0.14;
      ctx.strokeText(ch, -w / 2, 0);
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = i < 5 ? GOLD : LIGHT;
      ctx.fillText(ch, -w / 2, 0);
      ctx.restore();
    }
    x += w + (ch === ' ' ? wordGap : letterSpacing);
  });
}

/** A standalone logo canvas element (the DOM title screen). */
export function makeLogoCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = '100%';
  canvas.style.height = 'auto';
  const ctx = canvas.getContext('2d');
  if (ctx) drawGameLogo(ctx, width, height);
  return canvas;
}

/** The logo as a texture (gantry board, logo billboards). */
export function makeLogoTexture(width = 768, height = 240): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) drawGameLogo(ctx, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
