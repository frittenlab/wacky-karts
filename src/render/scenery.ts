import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import { Rng } from '../core/rng';
import {
  type FloraKind,
  type FloraPlacement,
  PROP_FOOTPRINT,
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
import type { AssetLibrary } from './assets';
import { chunkInstances } from './instancing';

/**
 * Instanced roadside scenery (PLAN.md §7 M8). The pure placement planning
 * lives in track/scenery.ts (physics-owned since the M11 play-test fixes,
 * §4.9); this module turns placements into one THREE.InstancedMesh per
 * prop kind, so ~150 props cost ~2 draw calls instead of 150.
 *
 * M15 Phase D: when the asset bundle is present, the natural props
 * (trees, rocks, cacti on meadow/dune) use Kenney Nature Kit GLBs
 * instead of the procedural primitives - merged to one geometry per
 * variant, normalised to the collision footprint, still one instanced
 * draw per (kind, variant). Everything else, and any missing model,
 * falls back to the procedural spec.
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

/**
 * GLB variant names per scenery style (Kenney Nature Kit, committed
 * under `public/media/models/scenery/`). Instances round-robin through
 * the list for variety; the neon style keeps its procedural emissive
 * pylons/antennas - the glow is the theme (docs/DECISIONS.md).
 */
const GLTF_VARIANTS: Partial<Record<SceneryStyle, Partial<Record<SceneryKind, string[]>>>> = {
  forest: {
    tree: ['tree_cone', 'tree_default'],
    rock: ['rock_smallA', 'rock_smallB'],
  },
  desert: {
    cactus: ['cactus_tall', 'cactus_short'],
    rock: ['rock_smallD', 'rock_smallE'],
  },
};

/** A merged, footprint-normalised GLB prop ready for instancing. */
interface GltfProp {
  geometry: THREE.BufferGeometry;
  /** Cached with the geometry: never disposed by the view. */
  material: THREE.Material;
}

/** Module-level cache: merged GLB prop geometries survive track loads. */
const GLTF_PROPS = new Map<string, GltfProp | null>();

/**
 * Merge a scenery GLB into one instancing-ready geometry: bake every
 * mesh's world transform and its material colour into per-part vertex
 * colours (the Kenney Nature Kit props carry colour per mesh, no shared
 * colormap texture), centre the result on its base and scale it
 * uniformly so its height matches the kind's collision footprint. The
 * single output material is vertex-coloured. Returns null (and the
 * caller falls back to the procedural spec) when the model is missing
 * or unmergeable; failures are cached.
 */
function gltfProp(
  assets: AssetLibrary | null | undefined,
  style: SceneryStyle,
  kind: SceneryKind,
  name: string,
): GltfProp | null {
  const key = `${style}/${kind}/${name}`;
  if (GLTF_PROPS.has(key)) return GLTF_PROPS.get(key) ?? null;
  if (!assets) return null;
  const model = assets.cloneScenery(style === 'desert' ? 'dune' : 'meadow', name);
  if (!model) return null;

  const parts: THREE.BufferGeometry[] = [];
  model.scene.updateWorldMatrix(true, true);
  model.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    // Meshopt-quantized GLBs keep position/normal as normalized int16 with
    // the dequantization matrix on the node. BufferAttribute.applyMatrix4
    // writes through setXYZ, which re-quantizes into that int16 grid and
    // wraps any world-space value outside [-1, 1) - so bake the floats
    // into plain float32 attributes before applying the world matrix.
    for (const name of ['position', 'normal'] as const) {
      const attr = geo.attributes[name];
      if (attr && attr.normalized) {
        const floats = new Float32Array(attr.count * attr.itemSize);
        for (let i = 0; i < attr.count; i++) {
          for (let j = 0; j < attr.itemSize; j++) {
            floats[i * attr.itemSize + j] = attr.getComponent(i, j);
          }
        }
        geo.setAttribute(name, new THREE.BufferAttribute(floats, attr.itemSize));
      }
    }
    geo.applyMatrix4(mesh.matrixWorld);
    // Per-part colour from the mesh's own material (linear space, like
    // the vertex colours the shader consumes).
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const color =
      (mat as THREE.MeshStandardMaterial | undefined)?.color ?? new THREE.Color(1, 1, 1);
    const count = geo.attributes.position!.count;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      arr[i * 3] = color.r;
      arr[i * 3 + 1] = color.g;
      arr[i * 3 + 2] = color.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(geo);
  });
  // A single-material merge needs a consistent attribute set; the props
  // only ever carry position/normal (+ the colour we just painted).
  let prop: GltfProp | null = null;
  if (parts.length > 0 && parts.every((p) => p.attributes.normal)) {
    for (const p of parts) {
      for (const attr of Object.keys(p.attributes)) {
        if (attr !== 'position' && attr !== 'normal' && attr !== 'color') p.deleteAttribute(attr);
      }
    }
    const merged = mergeGeometries(parts, false);
    if (merged) {
      merged.computeBoundingBox();
      const box = merged.boundingBox!;
      const size = box.getSize(new THREE.Vector3());
      const foot = PROP_FOOTPRINT[kind];
      // M16 play-test fix: the scale must fit the model inside BOTH
      // footprint axes - height (as before) and the XZ circle the
      // planner/solids use. Height-only scaling let squat-wide models
      // poke outside their collision circle, so karts clipped through
      // visible geometry the planner swore was clear.
      const scale = Math.min(
        foot.height / Math.max(size.y, 1e-6),
        foot.radius / Math.max(Math.max(size.x, size.z) / 2, 1e-6),
      );
      merged.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
      merged.scale(scale, scale, scale);
      // Refresh both bounds after the transforms (culling + probes).
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      prop = {
        geometry: merged,
        material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }),
      };
    }
  }
  parts.forEach((p) => p.dispose());
  GLTF_PROPS.set(key, prop);
  return prop;
}

/** Build the instanced meshes for planned placements. Rendering only. */
export function buildScenery(
  theme: TrackTheme,
  placements: readonly SceneryPlacement[],
  /** Y of the plane the props stand on (M9: the track's terrain height). */
  groundY: number = SCENERY_GROUND_Y,
  /** M15 Phase D: Kenney GLB props when the asset bundle is present. */
  assets?: AssetLibrary | null,
  style: SceneryStyle = 'forest',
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
    // GLB variants (round-robin per instance) or the single procedural
    // spec - one instanced mesh per bucket either way.
    const variants = (GLTF_VARIANTS[style]?.[kind] ?? [])
      .map((name) => gltfProp(assets, style, kind, name))
      .filter((v): v is GltfProp => v !== null);
    const buckets: SceneryPlacement[][] =
      variants.length > 0 ? variants.map(() => []) : [list as SceneryPlacement[]];
    if (variants.length > 0) {
      list.forEach((p, i) => buckets[i % buckets.length]!.push(p));
    }

    for (let v = 0; v < buckets.length; v++) {
      const gltf = variants[v];
      const spec: PropSpec = gltf
        ? { geometry: gltf.geometry, baseOffset: 0, squashY: 1 }
        : SPECS[kind];
      const emissive = kind === 'pylon' || kind === 'antenna';
      const material =
        gltf?.material ??
        new THREE.MeshStandardMaterial({
          color:
            kind === 'tree' || kind === 'cactus'
              ? CONFIG.scenery.colors[kind]
              : CONFIG.scenery.colors.rock,
          flatShading: true,
          roughness: 0.9,
          emissive: emissive ? theme.accentColor : 0x000000,
          // M16: trimmed with the Neon Skyway bloom retune (1.4 before).
          emissiveIntensity: emissive ? (theme.night ? 1.2 : 0.6) : 0,
        });
      const mesh = new THREE.InstancedMesh(spec.geometry, material, buckets[v]!.length);
      // M18 I-5: small props (rocks) skip shadow casting - they sit
      // outside the shadow camera for most of a lap anyway.
      mesh.castShadow = kind !== 'rock';
      // The geometry is shared across track loads (module-level); the raceView
      // disposal pass must not free it. GLB materials live in the same
      // module-level cache, so they are guarded the same way.
      mesh.userData.sharedGeometry = true;
      if (gltf) mesh.userData.sharedMaterial = true;
      buckets[v]!.forEach((p, i) => {
        dummy.position.set(p.x, groundY + spec.baseOffset * p.scale, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.scale, p.scale * spec.squashY, p.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      // M18 I-5: split track-wide instance runs into cullable chunks.
      group.add(...chunkInstances(mesh));
    }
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
  /** M15 Phase D: Kenney GLB props when the asset bundle is present. */
  assets?: AssetLibrary | null,
): THREE.Group {
  const style = def.scenery ?? 'forest';
  const placements = planScenery(spline, style, new Rng(seedFromId(def.id)), extraRoutes);
  return buildScenery(def.theme, placements, groundY, assets, style);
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
