import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import {
  AmbientSand,
  KartParticles,
  paintSoftSprite,
  softSpriteTexture,
} from '../src/render/particles';
import { DriftSparks } from '../src/render/sparks';

/**
 * M16 particle fix (Dune Canyon play-test): yellowish translucent
 * squares floated in the air and along the track. Root cause: the
 * ambient sand field drew 220 untextured 1.6 u PointsMaterial quads -
 * plain squares with no sprite, on every quality preset (Low only
 * halves the count; the heat-haze pass is Medium+ only, so the boxes
 * remained on Low, which ruled it out).
 *
 * This file pins the particle contract: every particle material samples
 * the shared soft radial sprite (round, alpha-faded motes - never an
 * untextured quad), never writes depth, and every batch stays within
 * the size and count limits CONFIG.particles declares.
 *
 * Node environment: the particle builders only touch the DOM for the
 * one 2D canvas sprite and guard a null context, so a document stub
 * suffices (same harness as neon-materials-m16.test.ts).
 */

interface StubCanvas {
  tagName: string;
  width: number;
  height: number;
  style: Record<string, string>;
  getContext: () => null;
}

function installDocumentStub(): void {
  const createElement = (tagName: string): StubCanvas => ({
    tagName,
    width: 0,
    height: 0,
    style: {},
    getContext: () => null,
  });
  (globalThis as unknown as { document: unknown }).document = { createElement };
}

/** ShaderMaterial uniform fetch (particles.ts batches). */
function uniform(points: THREE.Points, name: string): unknown {
  const mat = points.material as THREE.ShaderMaterial;
  return mat.uniforms[name]!.value;
}

beforeAll(() => {
  installDocumentStub();
});

describe('M16 soft sprite texture', () => {
  it('paints a radial gradient that fades to fully transparent', () => {
    const stops: Array<{ offset: number; color: string }> = [];
    const circles: number[][] = [];
    const rects: number[][] = [];
    let paintedStyle: unknown;
    const gradient = {
      addColorStop: (offset: number, color: string): void => {
        stops.push({ offset, color });
      },
    };
    const ctx = {
      createRadialGradient: (...args: number[]): unknown => {
        circles.push(args);
        return gradient;
      },
      set fillStyle(style: unknown) {
        paintedStyle = style;
      },
      fillRect: (x: number, y: number, w: number, h: number): void => {
        rects.push([x, y, w, h]);
      },
    };
    paintSoftSprite(ctx as unknown as CanvasRenderingContext2D);

    // Radial (not linear), centred, inner radius inside outer radius.
    expect(circles).toHaveLength(1);
    const circle = circles[0]!;
    expect(circle[0]).toBe(circle[3]);
    expect(circle[1]).toBe(circle[4]);
    expect(circle[2]!).toBeLessThan(circle[5]!);
    // The gradient is what gets painted, over the whole 64x64 sprite.
    expect(paintedStyle).toBe(gradient);
    expect(rects).toEqual([[0, 0, 64, 64]]);
    // Alpha falls from opaque centre to transparent edge.
    expect(stops.length).toBeGreaterThanOrEqual(2);
    expect(stops[0]!.color.endsWith(',1)')).toBe(true);
    expect(stops.at(-1)!.color.endsWith(',0)')).toBe(true);
  });
});

describe('M16 particle materials', () => {
  it('every particle system samples the shared soft sprite and never writes depth', () => {
    const sprite = softSpriteTexture();
    // The sprite is a real 64x64 canvas texture.
    expect(sprite).toBeInstanceOf(THREE.Texture);
    expect((sprite.image as { width: number }).width).toBe(64);

    const kart = new KartParticles(0xff0000, 0xd8b878, 1);
    for (const points of kart.objects) {
      const mat = points.material as THREE.ShaderMaterial;
      expect(mat.uniforms['map']!.value, 'kart dust/flames use the soft sprite').toBe(sprite);
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
    }
    kart.dispose();

    const sand = new AmbientSand(1, 0xd8b878);
    const sandMat = sand.points.material as THREE.ShaderMaterial;
    expect(sandMat.uniforms['map']!.value, 'ambient sand uses the soft sprite').toBe(sprite);
    expect(sandMat.transparent).toBe(true);
    expect(sandMat.depthWrite).toBe(false);
    sand.dispose();

    const sparks = new DriftSparks();
    const sparkMat = sparks.object.material as THREE.PointsMaterial;
    expect(sparkMat.map, 'drift sparks use the soft sprite').toBe(sprite);
    expect(sparkMat.transparent).toBe(true);
    expect(sparkMat.depthWrite).toBe(false);
    sparks.dispose();
  });

  it('kart particle pools stay within the config count and size limits', () => {
    const p = CONFIG.particles;
    for (const scale of [1, 0.5]) {
      const kart = new KartParticles(0xff0000, 0xd8b878, scale);
      const dust = kart.objects[0]!;
      const flames = kart.objects[1]!;
      expect(dust.geometry.getAttribute('position').count).toBeLessThanOrEqual(
        Math.ceil(p.dustPoolPerKart * scale),
      );
      expect(flames.geometry.getAttribute('position').count).toBeLessThanOrEqual(
        Math.ceil(p.flamePoolPerKart * scale),
      );
      // Billboard scales come straight from config; the point size is
      // capped in the shader by maxPointPx.
      expect(uniform(dust, 'startScale')).toBe(p.dustStartScale);
      expect(uniform(dust, 'endScale')).toBe(p.dustEndScale);
      expect(uniform(flames, 'startScale')).toBe(p.flameScale);
      expect(uniform(dust, 'maxPx')).toBe(p.maxPointPx);
      expect(uniform(flames, 'maxPx')).toBe(p.maxPointPx);
      kart.dispose();
    }
  });

  it('ambient sand is few, small, near the camera and fades with distance', () => {
    const p = CONFIG.particles;
    const sand = new AmbientSand(1, 0xd8b878);
    const pos = sand.points.geometry.getAttribute('position');

    // Count and field extents within the config limits.
    expect(pos.count).toBeLessThanOrEqual(p.ambientSandCount);
    for (let i = 0; i < pos.count; i++) {
      expect(Math.abs(pos.getX(i))).toBeLessThanOrEqual(p.ambientSandRadius);
      expect(Math.abs(pos.getZ(i))).toBeLessThanOrEqual(p.ambientSandRadius);
      expect(pos.getY(i)).toBeGreaterThanOrEqual(-2);
      expect(pos.getY(i)).toBeLessThanOrEqual(-2 + p.ambientSandHeight);
    }

    // Grain size, pixel cap and opacity come from config; the pixel cap
    // never exceeds the global particle cap.
    expect(uniform(sand.points, 'size')).toBe(p.ambientSandSize);
    expect(uniform(sand.points, 'maxPx')).toBe(p.ambientSandMaxPx);
    expect(uniform(sand.points, 'opacity')).toBe(p.ambientSandOpacity);
    expect(uniform(sand.points, 'radius')).toBe(p.ambientSandRadius);
    expect(p.ambientSandMaxPx).toBeLessThanOrEqual(p.maxPointPx);

    // The M16 contract: far fewer, grain-sized grains in a near-camera
    // field (the old values were 220 quads of 1.6 u on a 55 u radius).
    expect(p.ambientSandCount).toBeLessThanOrEqual(120);
    expect(p.ambientSandSize).toBeLessThanOrEqual(0.5);
    expect(p.ambientSandRadius).toBeLessThanOrEqual(30);

    // The distance fade is part of the shader: the sprite alpha is
    // scaled by a smoothstep over the outer half of the field.
    const frag = (sand.points.material as THREE.ShaderMaterial).fragmentShader;
    expect(frag).toContain('vAlpha');
    const vert = (sand.points.material as THREE.ShaderMaterial).vertexShader;
    expect(vert).toContain('smoothstep');
    sand.dispose();
  });

  it('stays soft on the Low preset (the preset only halves the count)', () => {
    const p = CONFIG.particles;
    const scale = CONFIG.graphics.presets.low.particleScale;
    const sand = new AmbientSand(scale, 0xd8b878);
    const mat = sand.points.material as THREE.ShaderMaterial;
    expect(mat.uniforms['map']!.value).toBe(softSpriteTexture());
    expect(mat.depthWrite).toBe(false);
    expect(sand.points.geometry.getAttribute('position').count).toBe(
      Math.max(Math.ceil(p.ambientSandCount * scale), 1),
    );
    sand.dispose();
  });
});
