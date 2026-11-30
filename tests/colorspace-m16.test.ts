import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { makeCanvasTexture } from '../src/render/canvasTexture';
import { tagSurfaceSetColorSpaces } from '../src/render/assets';
import { buildTrack } from '../src/render/TrackBuilder';
import { createSky } from '../src/render/sky';
import { Spline } from '../src/track/spline';
import { TRACKS } from '../src/track/tracks/index';

/**
 * M16 colour pipeline: every colour texture (albedo maps, canvas
 * textures) must be tagged sRGB so sampling decodes to linear working
 * space, and every data texture (normal/roughness maps) must stay
 * linear (NoColorSpace). A mistagged texture is the classic
 * washed-out / banded-colours bug, so this pins the contract for both
 * the procedural builders and the KTX2 surface-set tagging.
 *
 * The vitest environment is node; the procedural builders only touch
 * the DOM to create 2D canvases and guard a null context, so a minimal
 * document stub is enough to build real tracks and skies headlessly.
 */

/** Colour slots that must be sRGB, and data slots that must be linear. */
const COLOR_SLOTS = ['map', 'emissiveMap'] as const;
const DATA_SLOTS = ['normalMap', 'roughnessMap'] as const;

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

/** Every texture found on meshes/sprites under `root`, by slot kind. */
function collectTextures(root: THREE.Object3D): { color: THREE.Texture[]; data: THREE.Texture[] } {
  const color: THREE.Texture[] = [];
  const data: THREE.Texture[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Sprite)) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      const record = material as unknown as Record<string, THREE.Texture | undefined>;
      for (const slot of COLOR_SLOTS) {
        if (record[slot]) color.push(record[slot]!);
      }
      for (const slot of DATA_SLOTS) {
        if (record[slot]) data.push(record[slot]!);
      }
    }
  });
  return { color, data };
}

beforeAll(() => {
  installDocumentStub();
});

describe('M16 colour-space tagging', () => {
  it('makeCanvasTexture tags canvas textures as sRGB colour data', () => {
    const texture = makeCanvasTexture({} as HTMLCanvasElement);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
  });

  it('surface sets tag albedo sRGB and normal/roughness linear', () => {
    const set = {
      map: new THREE.Texture(),
      normalMap: new THREE.Texture(),
      roughnessMap: new THREE.Texture(),
    };
    tagSurfaceSetColorSpaces(set);
    expect(set.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(set.normalMap.colorSpace).toBe(THREE.NoColorSpace);
    expect(set.roughnessMap.colorSpace).toBe(THREE.NoColorSpace);
  });

  for (const def of TRACKS) {
    it(`tags every colour texture sRGB and data texture linear: ${def.id}`, () => {
      const spline = new Spline(def.points);
      const track = buildTrack(def, spline);
      const sky = createSky(def.theme, def.scenery ?? 'forest');

      for (const root of [track, sky.group]) {
        const { color, data } = collectTextures(root);
        for (const texture of color) {
          expect(texture.colorSpace, `${def.id}: colour texture must be sRGB`).toBe(
            THREE.SRGBColorSpace,
          );
        }
        for (const texture of data) {
          expect(texture.colorSpace, `${def.id}: data texture must be linear`).toBe(
            THREE.NoColorSpace,
          );
        }
        // Sanity: the traversal must actually find the procedural canvas
        // textures (checkered gantry flag, banners, sky discs), otherwise
        // the assertions above pass vacuously.
        expect(color.length, `${def.id}: expected colour textures on the track`).toBeGreaterThan(0);
      }

      sky.dispose();
    });
  }
});
