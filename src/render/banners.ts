import * as THREE from 'three';
import { CONFIG } from '../config';
import {
  bannerStyleFor,
  planBannersForTrack,
  type BannerPlacement,
  type BannerStyle,
} from '../track/banners';
import type { Spline } from '../track/spline';
import type { TrackDef, TrackTheme } from '../track/TrackDef';
import { makeLogoTexture } from './logo';
import { makeCanvasTexture } from './canvasTexture';
import { chunkInstances } from './instancing';
import { bannerTextBox, fitFontPx, type MeasureText } from './textfit';

/**
 * Trackside banner meshes (PLAN.md §7 M13): canvas-textured boards
 * built from the pure plan in track/banners.ts. Wood boards on the
 * meadow, faded paint on desert rock, animated neon panels (scrolling
 * text, blinking glow) on the skyway. Textures are generated in code
 * from the CONFIG.banners.texts list, so new sponsors are a one-line
 * config change. Boards share one texture per (text, style) pair, so a
 * full track costs at most ~10 canvases and ~30 draw calls.
 *
 * M13 play-test fix: every text is fitted by the pure fitFontPx
 * (render/textfit.ts) into its style's box (bannerTextBox) with at
 * least 8% of the box free per side - "WACKY KARTS" and the longer
 * sponsor names used to run past their boards.
 */

function cssColor(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function bannerFont(weight: string, sizePx: number): string {
  return `italic ${weight} ${sizePx}px "Arial Black", "Segoe UI Black", system-ui, sans-serif`;
}

/** Fit a text into its box (8% margin per side); returns the font. */
function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: { w: number; h: number },
  weight = '900',
): string {
  const measure: MeasureText = (t, fontPx) => {
    ctx.font = bannerFont(weight, fontPx);
    return ctx.measureText(t).width;
  };
  return (ctx.font = bannerFont(weight, fitFontPx(measure, text, box.w, box.h)));
}

/** Painted wooden board (meadow): planks, cream text, corner screws. */
function drawWoodBanner(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  text: string,
  box: { w: number; h: number },
): void {
  const c = CONFIG.banners.colors;
  ctx.fillStyle = cssColor(c.wood);
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  const plank = h / 4;
  for (let i = 1; i < 4; i++) ctx.fillRect(0, i * plank - 2, w, 4);
  ctx.strokeStyle = cssColor(0x5f3c1c);
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, w - 10, h - 10);
  ctx.fillStyle = cssColor(c.woodText);
  ctx.font = fitFont(ctx, text, box);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + h * 0.02);
  ctx.fillStyle = cssColor(0x4a2f16);
  for (const [x, y] of [
    [18, 18],
    [w - 18, 18],
    [18, h - 18],
    [w - 18, h - 18],
  ] as const) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Faded paint on rock (desert): mottled ochre, dark worn text. */
function drawRockBanner(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  text: string,
  box: { w: number; h: number },
): void {
  const c = CONFIG.banners.colors;
  ctx.fillStyle = cssColor(c.rock);
  ctx.fillRect(0, 0, w, h);
  // Deterministic mottling (no runtime randomness in the brand assets).
  ctx.fillStyle = 'rgba(90,60,30,0.15)';
  for (let i = 0; i < 24; i++) {
    const x = (Math.sin(i * 12.9898) * 0.5 + 0.5) * w;
    const y = (Math.sin(i * 78.233) * 0.5 + 0.5) * h;
    const r = 8 + ((i * 37) % 23);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = cssColor(c.rockText);
  ctx.font = fitFont(ctx, text, box, '700');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = 0.85;
  ctx.fillText(text, w / 2, h / 2 + h * 0.02);
  ctx.globalAlpha = 1;
}

/**
 * Neon panel (skyway): dark board, glowing text drawn twice for a
 * seamless scroll (wrapS = RepeatWrapping), bright border tube lights.
 * `accent` is the track accent colour for the glow.
 */
function drawNeonBanner(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  text: string,
  accent: string,
  box: { w: number; h: number },
): void {
  const c = CONFIG.banners.colors;
  ctx.fillStyle = cssColor(c.neonPanel);
  ctx.fillRect(0, 0, w, h);
  ctx.font = fitFont(ctx, text, box);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Text twice, half a canvas apart: scrolling wraps seamlessly.
  for (const cx of [w * 0.25, w * 0.75]) {
    ctx.shadowColor = accent;
    ctx.shadowBlur = 22;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, cx, h / 2);
    ctx.shadowBlur = 0;
    ctx.fillStyle = accent;
    ctx.fillText(text, cx, h / 2);
  }
  // Border tube lights.
  const seg = w / 14;
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = i % 2 === 0 ? accent : '#ffffff';
    ctx.fillRect(i * seg + 3, 8, seg - 6, 8);
    ctx.fillRect(i * seg + 3, h - 16, seg - 6, 8);
  }
}

/** Logo board: the wordmark on a dark panel (skyline billboards). */
function makeBannerTexture(
  style: BannerStyle,
  text: string,
  accent: number,
  wide: boolean,
): THREE.CanvasTexture {
  const w = wide ? 768 : 640;
  const h = wide ? 352 : 224;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const box = bannerTextBox(style, wide);
    if (style === 'wood') drawWoodBanner(ctx, w, h, text, box);
    else if (style === 'rock') drawRockBanner(ctx, w, h, text, box);
    else drawNeonBanner(ctx, w, h, text, cssColor(accent), box);
  }
  const texture = makeCanvasTexture(canvas);
  texture.anisotropy = 4;
  if (wide) texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

/** One banner board mesh (thin box; textured front, dark body). */
function makeBoard(
  placement: BannerPlacement,
  texture: THREE.CanvasTexture,
  theme: TrackTheme,
): THREE.Mesh {
  const holo = placement.mount === 'holo';
  // Skyline panels sit beyond the fog band and must stay visible.
  const fogged = placement.mount !== 'skyline';
  const front = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: holo,
    opacity: holo ? 0.85 : 1,
    side: placement.mount === 'skyline' ? THREE.DoubleSide : THREE.FrontSide,
    fog: fogged,
  });
  const body = new THREE.MeshStandardMaterial({
    color: theme.wallColor,
    roughness: 0.8,
    fog: fogged,
  });
  const geo = new THREE.BoxGeometry(placement.widthU, placement.heightU, 0.22);
  const mesh = new THREE.Mesh(geo, [body, body, body, body, front, body]);
  mesh.position.set(placement.x, placement.y + placement.heightU / 2, placement.z);
  mesh.rotation.y = placement.heading;
  mesh.castShadow = placement.mount === 'roadside';
  if (placement.animated) {
    mesh.userData.neonBoard = { texture, material: front, holo };
  }
  return mesh;
}

/**
 * Build every banner for a track (deterministic, from track/banners.ts),
 * the roadside stands' legs (one instanced mesh) and the holo pylons.
 * Returns the group and the per-frame animation for the neon boards.
 */
export function buildBanners(
  def: TrackDef,
  spline: Spline,
  theme: TrackTheme,
  extraRoutes: readonly Spline[] = [],
): { group: THREE.Group; update: (elapsed: number, dt: number) => void } {
  const placements = planBannersForTrack(def, spline, extraRoutes);
  const style = bannerStyleFor(def.scenery ?? 'forest');
  const group = new THREE.Group();

  // Shared textures per (text, style, wide), so ~27 boards cost at most
  // ~10 canvases. The logo has its own texture, shared with the gantry.
  const textures = new Map<string, THREE.CanvasTexture>();
  const logoTexture = makeLogoTexture();
  const legMat = new THREE.MeshStandardMaterial({ color: 0x4a3a26, roughness: 0.9 });
  const legs: { x: number; z: number; baseY: number; topY: number }[] = [];

  for (const placement of placements) {
    const entry = CONFIG.banners.texts[placement.textIndex];
    let texture: THREE.CanvasTexture;
    if (entry?.kind === 'logo') {
      texture = logoTexture;
    } else {
      const key = `${placement.textIndex}:${style}:${placement.mount === 'skyline'}`;
      texture =
        textures.get(key) ??
        makeBannerTexture(
          style,
          entry?.text ?? '',
          theme.accentColor,
          placement.mount === 'skyline',
        );
      textures.set(key, texture);
    }
    group.add(makeBoard(placement, texture, theme));

    if (placement.mount === 'roadside') {
      // Two legs per stand, inset from the board ends along its width.
      const inset = placement.widthU / 2 - 0.6;
      const dx = Math.cos(placement.heading) * inset;
      const dz = -Math.sin(placement.heading) * inset;
      for (const sign of [-1, 1]) {
        legs.push({
          x: placement.x + sign * dx,
          z: placement.z + sign * dz,
          baseY: placement.baseY,
          topY: placement.y,
        });
      }
    } else if (placement.mount === 'holo') {
      // A thin pylon keeps the holo plane from floating in mid-air.
      const height = placement.y - placement.baseY;
      const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, height, 6), legMat);
      pylon.position.set(placement.x, placement.baseY + height / 2, placement.z);
      group.add(pylon);
    }
  }

  // Every stand's legs in one instanced run (unit-height cylinders,
  // scaled per instance), split into cullable chunks (M18 I-5). Small
  // props: no shadow casting.
  if (legs.length > 0) {
    const legGeo = new THREE.CylinderGeometry(0.1, 0.14, 1, 6);
    const legMesh = new THREE.InstancedMesh(legGeo, legMat, legs.length);
    const dummy = new THREE.Object3D();
    legs.forEach((leg, i) => {
      const height = Math.max(leg.topY - leg.baseY, 0.05);
      dummy.position.set(leg.x, leg.baseY + height / 2, leg.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      legMesh.setMatrixAt(i, dummy.matrix);
    });
    legMesh.instanceMatrix.needsUpdate = true;
    group.add(...chunkInstances(legMesh));
  }

  const update = (elapsed: number, dt: number): void => {
    for (const child of group.children) {
      const neon = child.userData.neonBoard as
        | { texture: THREE.CanvasTexture; material: THREE.MeshBasicMaterial; holo: boolean }
        | undefined;
      if (!neon) continue;
      // Marquee scroll on skyline boards; blink on the holo signs.
      if (!neon.holo) neon.texture.offset.x += dt * CONFIG.banners.neonScrollSpeed;
      const blink = Math.floor(elapsed * CONFIG.banners.neonBlinkHz) % 2 === 0;
      neon.material.opacity = neon.holo ? (blink ? 0.9 : 0.6) : 1;
    }
  };
  return { group, update };
}
