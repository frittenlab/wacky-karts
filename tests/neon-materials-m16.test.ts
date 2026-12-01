import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CONFIG, trackLookFor } from '../src/config';
import { buildTrack } from '../src/render/TrackBuilder';
import { Spline } from '../src/track/spline';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M16 play-test fix: Neon Skyway's road read as pale mint and its walls
 * as large bright cyan surfaces. The TrackSurfaceLook contract is pinned
 * here: on a track carrying one, the road/skirt/wall albedo luminance
 * stays below 0.12 (near-black asphalt), the wall faces carry no
 * emissive at all, and the only emissive wall geometry is the thin
 * top-edge strip. Tracks without a look keep the plain theme materials.
 *
 * M16 Dune Canyon glare fix: looks are partial - Dune pins only the
 * off-road (sand) values, so its road/walls stay on the theme materials
 * while the skirt drops to a darker, fully matte sand.
 *
 * Node environment: the procedural builders only touch the DOM for 2D
 * canvases and guard a null context, so a document stub suffices (same
 * harness as colorspace-m16.test.ts). No ctx => the flat M14 materials,
 * whose colours are exactly the look values.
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

/** Perceptual (sRGB) luminance of a colour, 0..1 - the eyeball metric. */
function luminance(color: THREE.Color): number {
  const hex = color.getHex();
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Total triangle area of a mesh (u^2), from position + index. */
function meshArea(mesh: THREE.Mesh): number {
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position');
  if (!pos) return 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let area = 0;
  const tri = (i: number, j: number, k: number): void => {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, j);
    c.fromBufferAttribute(pos, k);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    area += cross.crossVectors(ab, ac).length() / 2;
  };
  const index = geo.getIndex();
  if (index) {
    for (let i = 0; i < index.count; i += 3)
      tri(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  } else {
    for (let i = 0; i + 2 < pos.count; i += 3) tri(i, i + 1, i + 2);
  }
  return area;
}

interface TrackMeshes {
  road: THREE.Mesh[];
  skirt: THREE.Mesh[];
  wallFaces: THREE.Mesh[];
  wallEdges: THREE.Mesh[];
}

function collectMeshes(root: THREE.Object3D): TrackMeshes {
  const out: TrackMeshes = { road: [], skirt: [], wallFaces: [], wallEdges: [] };
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.name === 'road') out.road.push(obj);
    else if (obj.name === 'skirt') out.skirt.push(obj);
    else if (obj.name === 'wall-edge') out.wallEdges.push(obj);
    else if (obj.name === 'wall') out.wallFaces.push(obj);
  });
  return out;
}

beforeAll(() => {
  installDocumentStub();
});

describe('M16 surface look (Neon Skyway)', () => {
  const neon = TRACKS.find((t) => t.id === 'neon-skyway')!;

  it('road and skirt albedo luminance is below 0.12 and the asphalt is matte', () => {
    const meshes = collectMeshes(buildTrack(neon, new Spline(neon.points)));
    expect(meshes.road.length).toBeGreaterThan(0);
    expect(meshes.skirt.length).toBeGreaterThan(0);
    for (const mesh of [...meshes.road, ...meshes.skirt]) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(luminance(mat.color)).toBeLessThan(0.12);
      if (mesh.name === 'road') {
        // M20 glare fix: the M16 gloss (roughness 0.35) read as blinding
        // glare on the HDRI pipeline; night asphalt stays matte (0.6-0.75,
        // pinned to the TrackSurfaceLook contract).
        expect(mat.roughness).toBeGreaterThanOrEqual(0.6);
        expect(mat.roughness).toBeLessThanOrEqual(0.75);
        // Dielectric road, and the normal map is dialed down so the
        // asphalt grain does not ripple like water.
        expect(mat.metalness).toBe(0);
        expect(mat.normalScale.x).toBeLessThanOrEqual(0.5);
        expect(mat.normalScale.y).toBe(mat.normalScale.x);
      }
    }
  });

  it('wall faces are dark and carry no emissive; only the edge strip glows', () => {
    const meshes = collectMeshes(buildTrack(neon, new Spline(neon.points)));
    expect(meshes.wallFaces.length).toBeGreaterThan(0);
    expect(meshes.wallEdges.length).toBeGreaterThan(0);
    let faceArea = 0;
    let edgeArea = 0;
    for (const face of meshes.wallFaces) {
      const mat = face.material as THREE.MeshStandardMaterial;
      expect(luminance(mat.color)).toBeLessThan(0.12);
      expect(mat.emissiveIntensity).toBe(0);
      faceArea += meshArea(face);
    }
    for (const edge of meshes.wallEdges) {
      const mat = edge.material as THREE.MeshStandardMaterial;
      // Above the track's bloom threshold, so the strip actually glows.
      expect(mat.emissiveIntensity).toBeGreaterThanOrEqual(
        CONFIG.graphics.trackLook['neon-skyway']!.bloomThreshold,
      );
      edgeArea += meshArea(edge);
    }
    // The emissive area is limited to the edge strips: the strip is a
    // thin cap, a small fraction of the wall face it rides on.
    expect(edgeArea).toBeGreaterThan(0);
    expect(edgeArea / faceArea).toBeLessThan(0.45);
  });
});

describe('M16 surface look (Dune Canyon sand)', () => {
  const dune = TRACKS.find((t) => t.id === 'dune-canyon')!;
  const look = trackLookFor(dune.id).surface!;

  it('off-road sand is darker and fully matte; the road keeps the theme material', () => {
    const meshes = collectMeshes(buildTrack(dune, new Spline(dune.points)));
    expect(meshes.skirt.length).toBeGreaterThan(0);
    for (const mesh of meshes.skirt) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      // The old theme tint (0xc8a05a lerped toward white) sat near 0.84
      // luminance and glowed in the sun; the pinned sand sits below 0.5.
      expect(luminance(mat.color)).toBeLessThan(0.5);
      expect(mat.color.getHex()).toBe(look.groundAlbedo);
      expect(mat.roughness).toBeGreaterThanOrEqual(look.groundRoughness!);
    }
    // Partial look: the road is fine as-is, so it keeps the theme
    // colour and the default roughness.
    for (const mesh of meshes.road) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(mat.color.getHex()).toBe(dune.theme.roadColor);
      expect(mat.roughness).toBe(0.95);
    }
    // No wall overrides: the walls keep the theme material, and no
    // emissive edge strip is built.
    expect(meshes.wallEdges).toHaveLength(0);
    for (const face of meshes.wallFaces) {
      const mat = face.material as THREE.MeshStandardMaterial;
      expect(mat.color.getHex()).toBe(dune.theme.wallColor);
    }
  });
});

describe('M16 surface look fallback (theme-only tracks)', () => {
  for (const def of TRACKS.filter((t) => !trackLookFor(t.id).surface)) {
    it(`${def.id} keeps the plain theme materials`, () => {
      const meshes = collectMeshes(buildTrack(def, new Spline(def.points)));
      expect(meshes.wallEdges).toHaveLength(0);
      for (const mesh of meshes.road) {
        const mat = mesh.material as THREE.MeshStandardMaterial;
        expect(mat.color.getHex()).toBe(def.theme.roadColor);
        expect(mat.roughness).toBe(0.95);
      }
      for (const face of meshes.wallFaces) {
        const mat = face.material as THREE.MeshStandardMaterial;
        expect(mat.color.getHex()).toBe(def.theme.wallColor);
        expect(mat.emissiveIntensity).toBe(def.theme.night ? CONFIG.markings.nightWallGlow : 0);
      }
    });
  }
});
