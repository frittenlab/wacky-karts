import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import { Rng } from '../core/rng';
import {
  type FloraKind,
  type FloraPlacement,
  SCENERY_GROUND_Y,
  type SceneryKind,
  type SceneryPlacement,
  floraSeedFor,
  planFlora,
  planScenery,
  seedFromId,
} from '../track/scenery';
import type { SceneryStyle, TrackTheme } from '../track/TrackDef';
import type { Spline } from '../track/spline';

/**
 * Instanced roadside scenery (PLAN.md §7 M8). The pure placement planning
 * lives in track/scenery.ts (physics-owned since the M11 play-test fixes,
 * §4.9); this module turns placements into one THREE.InstancedMesh per
 * prop kind, so ~150 props cost ~2 draw calls instead of 150.
 */

interface PropSpec {
  geometry: THREE.BufferGeometry;
  /** Height of the prop's centre above its base (u, at scale 1). */
  baseOffset: number;
  /** Y-scale squash applied after the uniform scale (rocks look flatter). */
  squashY: number;
}

/**
 * One geometry per kind, shared by every instance and every track load.
 * Sizes mirror PROP_FOOTPRINT in track/scenery.ts (the collision sizes);
 * keep them in sync.
 */
const SPECS: Record<SceneryKind, PropSpec> = {
  tree: {
    geometry: new THREE.ConeGeometry(1.1, 3.2, 6),
    baseOffset: 1.6,
    squashY: 1,
  },
  rock: {
    geometry: new THREE.DodecahedronGeometry(0.9),
    // Partially buried: the centre sits below the full radius.
    baseOffset: 0.5,
    squashY: 0.75,
  },
  cactus: {
    geometry: new THREE.CylinderGeometry(0.32, 0.32, 2.4, 6),
    baseOffset: 1.2,
    squashY: 1,
  },
  pylon: {
    geometry: new THREE.BoxGeometry(0.5, 3.2, 0.5),
    baseOffset: 1.6,
    squashY: 1,
  },
  antenna: {
    geometry: new THREE.CylinderGeometry(0.07, 0.07, 6, 5),
    baseOffset: 3,
    squashY: 1,
  },
};

/** Build the instanced meshes for planned placements. Rendering only. */
export function buildScenery(
  theme: TrackTheme,
  placements: readonly SceneryPlacement[],
  /** Y of the plane the props stand on (M9: the track's terrain height). */
  groundY: number = SCENERY_GROUND_Y,
): THREE.Group {
  const group = new THREE.Group();
  const byKind = new Map<SceneryKind, SceneryPlacement[]>();
  for (const p of placements) {
    const list = byKind.get(p.kind) ?? [];
    list.push(p);
    byKind.set(p.kind, list);
  }

  const dummy = new THREE.Object3D();
  for (const [kind, list] of byKind) {
    const spec = SPECS[kind];
    const emissive = kind === 'pylon' || kind === 'antenna';
    const color =
      kind === 'tree' || kind === 'cactus'
        ? CONFIG.scenery.colors[kind]
        : CONFIG.scenery.colors.rock;
    const material = new THREE.MeshStandardMaterial({
      color,
      flatShading: true,
      roughness: 0.9,
      emissive: emissive ? theme.accentColor : 0x000000,
      emissiveIntensity: emissive ? (theme.night ? 1.4 : 0.6) : 0,
    });
    const mesh = new THREE.InstancedMesh(spec.geometry, material, list.length);
    mesh.castShadow = true;
    // The geometry is shared across track loads (module-level); the raceView
    // disposal pass must not free it.
    mesh.userData.sharedGeometry = true;
    list.forEach((p, i) => {
      dummy.position.set(p.x, groundY + spec.baseOffset * p.scale, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, p.scale * spec.squashY, p.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
  return group;
}

/** Plan + build in one step, seeded from the track id (deterministic). */
export function buildSceneryForTrack(
  def: { id: string; scenery?: SceneryStyle; theme: TrackTheme },
  spline: Spline,
  /** Y of the plane the props stand on (M9: the track's terrain height). */
  groundY: number = SCENERY_GROUND_Y,
  /** Alternative-route splines the placement band must also clear. */
  extraRoutes: readonly Spline[] = [],
): THREE.Group {
  const style = def.scenery ?? 'forest';
  const placements = planScenery(spline, style, new Rng(seedFromId(def.id)), extraRoutes);
  return buildScenery(def.theme, placements, groundY);
}

// ---------------------------------------------------------------------------
// M13 flora (PLAN.md §7 M13)
// ---------------------------------------------------------------------------

/** Paint every vertex of a geometry (per-part colours inside one instance). */
function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const color = new THREE.Color(hex);
  const count = geo.attributes.position!.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

/**
 * Flora geometries, one per kind, shared across track loads. Every
 * geometry has its origin at the prop's base so the wind sway pivots at
 * the ground, and per-part vertex colours (trunk vs canopy) under a
 * single vertexColors material - one instanced mesh per kind. Sizes
 * mirror FLORA_FOOTPRINT in track/scenery.ts; keep them in sync.
 */
function makeFloraSpecs(): Record<FloraKind, { geometry: THREE.BufferGeometry; shadows: boolean }> {
  const c = CONFIG.flora.colors;
  const merged = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    // Mixed index-ness breaks mergeGeometries (cylinders/cones are
    // indexed, icosahedrons are not): normalise to non-indexed, which
    // also suits the flat-shaded per-part vertex colours.
    const geo = mergeGeometries(
      parts.map((p) => (p.index ? p.toNonIndexed() : p)),
      false,
    );
    if (!geo) throw new Error('flora geometry merge failed');
    return geo;
  };

  // Leafy tree: trunk + wide cone canopy.
  const leafy = merged([
    paint(new THREE.CylinderGeometry(0.22, 0.3, 1.6, 5).translate(0, 0.8, 0), 0x6b4a2c),
    paint(new THREE.ConeGeometry(1.15, 2.6, 7).translate(0, 2.7, 0), c.leafy),
  ]);

  // Birch: pale slim trunk + small light canopy.
  const birch = merged([
    paint(new THREE.CylinderGeometry(0.13, 0.18, 2.8, 5).translate(0, 1.4, 0), 0xd8d2c4),
    paint(new THREE.ConeGeometry(0.75, 1.9, 6).translate(0, 3.4, 0), c.birch),
  ]);

  // Bush: squashed blob sitting on the ground.
  const bush = paint(
    new THREE.IcosahedronGeometry(0.75, 0).scale(1, 0.75, 1).translate(0, 0.5, 0),
    c.bush,
  );

  // Flower: thin stem + pale blossom (instanceColor tints per instance).
  const flower = merged([
    paint(new THREE.CylinderGeometry(0.03, 0.04, 0.55, 4).translate(0, 0.27, 0), c.grass),
    paint(new THREE.IcosahedronGeometry(0.17, 0).translate(0, 0.6, 0), 0xffffff),
  ]);

  // Grass tuft: three thin cones splayed from the base.
  const grass = merged(
    [0, 1, 2].map((i) =>
      paint(
        new THREE.ConeGeometry(0.09, 0.75, 4)
          .rotateX((i - 1) * 0.35)
          .rotateY(i * 2.1)
          .translate(0, 0.34, 0),
        c.grass,
      ),
    ),
  );

  // Dead tree: trunk + two bare branches.
  const deadTree = merged([
    paint(new THREE.CylinderGeometry(0.14, 0.24, 2.4, 5).translate(0, 1.2, 0), c.deadTree),
    paint(
      new THREE.CylinderGeometry(0.06, 0.1, 1.3, 4).rotateZ(0.7).translate(0.45, 2.2, 0),
      c.deadTree,
    ),
    paint(
      new THREE.CylinderGeometry(0.05, 0.09, 1.1, 4).rotateZ(-0.8).translate(-0.4, 1.9, 0.1),
      c.deadTree,
    ),
  ]);

  // Dry shrub: small squashed blob.
  const shrub = paint(
    new THREE.IcosahedronGeometry(0.6, 0).scale(1, 0.65, 1).translate(0, 0.38, 0),
    c.shrub,
  );

  // Tumbleweed pile: three small tan balls.
  const pile = merged([
    paint(new THREE.IcosahedronGeometry(0.5, 0).translate(0, 0.4, 0), c.pile),
    paint(new THREE.IcosahedronGeometry(0.38, 0).translate(0.55, 0.3, 0.2), c.pile),
    paint(new THREE.IcosahedronGeometry(0.34, 0).translate(-0.45, 0.28, -0.25), c.pile),
  ]);

  return {
    leafy: { geometry: leafy, shadows: true },
    birch: { geometry: birch, shadows: true },
    bush: { geometry: bush, shadows: false },
    flower: { geometry: flower, shadows: false },
    grass: { geometry: grass, shadows: false },
    deadTree: { geometry: deadTree, shadows: true },
    shrub: { geometry: shrub, shadows: false },
    pile: { geometry: pile, shadows: false },
  };
}

/** Module-level cache: flora geometries are shared across track loads. */
const FLORA_SPECS: Record<FloraKind, { geometry: THREE.BufferGeometry; shadows: boolean }> =
  makeFloraSpecs();

/** Wind sway parameters for one flora kind; absent kinds do not sway. */
interface SwaySpec {
  amplitudeRad: number;
  hz: number;
}

/** Look up the sway table, typed for the full FloraKind union. */
function swayFor(kind: FloraKind): SwaySpec | undefined {
  return (CONFIG.flora.sway as Partial<Record<FloraKind, SwaySpec>>)[kind];
}

/**
 * Build the flora meshes (one InstancedMesh per kind) with per-instance
 * colour variation and wind sway. Rendering only - flora never carries
 * collision (track/scenery.ts planFlora keeps every instance beyond
 * kart reach).
 */
export function buildFlora(
  placements: readonly FloraPlacement[],
  /** Y of the plane the flora stands on (the track's terrain height). */
  groundY: number,
): { group: THREE.Group; update: (elapsed: number) => void } {
  const group = new THREE.Group();
  const dummy = new THREE.Object3D();
  const byKind = new Map<FloraKind, FloraPlacement[]>();
  for (const p of placements) {
    const list = byKind.get(p.kind) ?? [];
    list.push(p);
    byKind.set(p.kind, list);
  }

  const swaying: { mesh: THREE.InstancedMesh; list: FloraPlacement[]; sway: SwaySpec }[] = [];
  let flowerIndex = 0;

  for (const [kind, list] of byKind) {
    const spec = FLORA_SPECS[kind];
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.95,
    });
    const mesh = new THREE.InstancedMesh(spec.geometry, material, list.length);
    mesh.castShadow = spec.shadows;
    mesh.userData.sharedGeometry = true;
    const sway = swayFor(kind);

    const tint = new THREE.Color();
    list.forEach((p, i) => {
      setFloraMatrix(dummy, p, groundY, sway ? 0 : undefined);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      // Per-instance variation: flowers cycle the petal palette, other
      // kinds get a deterministic lightness jitter around white.
      if (kind === 'flower') {
        tint.set(CONFIG.flora.flowerColors[flowerIndex % CONFIG.flora.flowerColors.length]!);
        flowerIndex++;
      } else {
        const jitter = (Math.sin(p.phase * 12.9898) * 0.5 + 0.5 - 0.5) * 0.16;
        tint.setRGB(1 + jitter, 1 + jitter, 1 + jitter);
      }
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (sway) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      swaying.push({ mesh, list, sway });
    }
    group.add(mesh);
  }

  const update = (elapsed: number): void => {
    for (const { mesh, list, sway } of swaying) {
      list.forEach((p, i) => {
        const lean = Math.sin(elapsed * sway.hz * Math.PI * 2 + p.phase) * sway.amplitudeRad;
        setFloraMatrix(dummy, p, groundY, lean);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
  return { group, update };
}

/**
 * Instance matrix for one flora placement: base at (x, groundY, z), yaw,
 * uniform scale, and an optional wind lean around a per-instance
 * horizontal axis (the phase doubles as the lean direction).
 */
function setFloraMatrix(
  dummy: THREE.Object3D,
  p: FloraPlacement,
  groundY: number,
  lean: number | undefined,
): void {
  dummy.position.set(p.x, groundY, p.z);
  if (lean === undefined) {
    dummy.rotation.set(0, p.yaw, 0);
  } else {
    // Lean direction from the phase; yaw applied after so the whole
    // prop turns with it (amplitudes are tiny, the order is cosmetic).
    dummy.rotation.set(Math.cos(p.phase) * lean, p.yaw, Math.sin(p.phase) * lean);
  }
  dummy.scale.setScalar(p.scale);
}

/** Flora plan + build in one step, seeded from the track id (deterministic). */
export function buildFloraForTrack(
  def: { id: string; scenery?: SceneryStyle },
  spline: Spline,
  groundY: number = SCENERY_GROUND_Y,
  extraRoutes: readonly Spline[] = [],
): { group: THREE.Group; update: (elapsed: number) => void } {
  const placements = planFlora(
    spline,
    def.scenery ?? 'forest',
    new Rng(floraSeedFor(def.id)),
    extraRoutes,
  );
  return buildFlora(placements, groundY);
}
