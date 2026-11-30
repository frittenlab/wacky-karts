import { CONFIG } from '../config/sim';
import type { SceneryStyle } from './TrackDef';
import { seedFromId } from './scenery';
import type { Spline } from './spline';

/**
 * Deterministic heightmap terrain around ground tracks (PLAN.md §7 M15).
 * Pure planning code: no three.js, no rendering - the mesh builder lives
 * in render/terrain.ts and physics never sees this (terrain only exists
 * beyond the containment boundary, where karts cannot go).
 *
 * Shape contract:
 * - Flat (exactly 0) within CONFIG.terrain.flatRadius of every route's
 *   centre line: props, flora, landmarks and bridge pillars all place
 *   within that band on the flat plane, so no M8-M13 seam moves.
 * - Hills ramp up over rampUnits, capped so terrain never rises above a
 *   nearby elevated road (bridges stay visible) and never pokes through
 *   the road from the side.
 * - Deterministic per track id: the same track always gets the same
 *   hills (mirrors the seeded scenery planners).
 */

/** Smoothstep between edges a < b. */
function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 2D lattice hash -> [0, 1), deterministic across sessions. */
function hash2(ix: number, iz: number, seed: number): number {
  let h = seed ^ 0x9e3779b9;
  h = Math.imul(h ^ ix, 0x85ebca6b);
  h = Math.imul(h ^ iz, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Bilinear value noise on a unit lattice, smoothstep-interpolated. */
function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothstep(0, 1, x - ix);
  const fz = smoothstep(0, 1, z - iz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/**
 * Fractal noise in [0, 1]. `ridged` sharpens the lattice into rocky
 * crests (Dune Canyon); the smooth variant rolls (Meadow Loop hills).
 */
function fbm(x: number, z: number, seed: number, octaves: number, ridged: boolean): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let fx = x;
  let fz = z;
  for (let o = 0; o < octaves; o++) {
    let n = valueNoise(fx, fz, seed + o * 1013);
    if (ridged) n = 1 - Math.abs(2 * n - 1);
    sum += n * amp;
    total += amp;
    amp *= 0.5;
    fx *= 2.03;
    fz *= 1.97;
  }
  return sum / total;
}

export interface TerrainField {
  /** Terrain height above the ground plane at (x, z); 0 inside the flat band. */
  heightAt(x: number, z: number): number;
  /**
   * Lateral distance from (x, z) to the nearest road edge (negative on the
   * road itself) plus that route's centre-line height, for splat weights.
   */
  distanceAt(x: number, z: number): { beyond: number; roadY: number };
}

/**
 * Build the height field for a track. Returns null for deck tracks (they
 * keep the flat plane far below the roadway, M9) - there is no terrain to
 * shape.
 */
export function makeTerrainField(
  id: string,
  scenery: SceneryStyle,
  surfaceKind: 'ground' | 'deck',
  routes: readonly Spline[],
): TerrainField | null {
  if (surfaceKind === 'deck') return null;
  const t = CONFIG.terrain;
  const seed = seedFromId(id) ^ 0x5eed;
  const ridged = scenery === 'desert';
  const amplitude = t.amplitude[scenery === 'desert' ? 'desert' : 'forest']!;
  // Lattice scale: feature size ~28 units at octave 0.
  const scale = 1 / 28;

  const distanceAt = (x: number, z: number): { beyond: number; roadY: number } => {
    let beyond = Infinity;
    let roadY = 0;
    for (const route of routes) {
      const n = route.nearest(x, z);
      const d = Math.abs(n.lateral) - n.width / 2;
      if (d < beyond) {
        beyond = d;
        roadY = n.pos.y;
      }
    }
    return { beyond: beyond === Infinity ? 1e9 : beyond, roadY };
  };

  return {
    distanceAt,
    heightAt(x: number, z: number): number {
      const { beyond, roadY } = distanceAt(x, z);
      const e = smoothstep(t.flatRadius, t.flatRadius + t.rampUnits, beyond);
      if (e <= 0) return 0;
      const far = smoothstep(
        t.flatRadius + t.rampUnits,
        t.flatRadius + t.rampUnits + t.farUnits,
        beyond,
      );
      // Raw noise height: gentle near the flat band, full amplitude far
      // away. fbm returns [0, 1]; nudge the midpoint up so hills dominate
      // over dips at distance.
      const n = fbm(x * scale, z * scale, seed, 4, ridged);
      const raw = e * (0.25 + 0.75 * far) * amplitude * Math.pow(n, 1.3);
      // Soft height cap: never rise above a nearby elevated road (minus
      // clearance) so bridges stay readable, and lift slowly with
      // distance for the far-field hills.
      const cap = Math.max(1, roadY - 3) + 1 + far * amplitude * 1.6;
      return (raw * cap) / (raw + cap);
    },
  };
}
