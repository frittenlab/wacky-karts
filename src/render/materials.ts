import * as THREE from 'three';
import { CONFIG, trackLookFor } from '../config';
import type { TrackDef } from '../track/TrackDef';
import { DECK_SURFACE } from '../track/surface';
import type { AssetLibrary, SurfaceTextureSet } from './assets';
import type { GraphicsPreset } from './graphicsSettings';

/**
 * Shared flat-shaded materials for procedural kart and character models
 * (M8 perf discipline + M14 split): every material here is a module-level
 * singleton that lives for the page lifetime and is intentionally never
 * disposed. Livery materials are cached per colour so a full 8-kart field
 * reuses a handful of materials instead of allocating per kart.
 */

/** Dark trim: tyres, seats, struts, dark clothing. */
export const darkMat = new THREE.MeshStandardMaterial({
  color: 0x24262b,
  flatShading: true,
  roughness: 0.8,
});

/** Bare skin (faces, paws). */
export const skinMat = new THREE.MeshStandardMaterial({
  color: 0xf0c8a0,
  flatShading: true,
  roughness: 0.8,
});

/** Rear tail lights (M9): subtle emissive accents, glow on night tracks. */
export const tailMat = new THREE.MeshStandardMaterial({
  color: 0x40101a,
  emissive: 0xff2a3a,
  emissiveIntensity: 0.9,
  roughness: 0.6,
});

const liveryMaterials = new Map<number, THREE.MeshStandardMaterial>();

/** Livery material in a kart's (or character's) main colour. */
export function liveryMaterial(color: number): THREE.MeshStandardMaterial {
  let mat = liveryMaterials.get(color);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.6 });
    liveryMaterials.set(color, mat);
  }
  return mat;
}

// ---------------------------------------------------------------------------
// PBR track surfaces (M15)
// ---------------------------------------------------------------------------

/**
 * PBR track surface materials (PLAN.md §7 M15): wraps the committed KTX2
 * texture sets (see ASSETS.md) in themed MeshStandardMaterials for the
 * road ribbon, the runoff skirt and the ground plane.
 *
 * Fallback rule: when the asset bundle is missing (or a set failed to
 * load), every getter returns exactly the pre-M15 flat material, so the
 * game looks like M14 and stays fully playable (M15 gate).
 *
 * Texture clones: repeats differ per surface, and `repeat` lives on the
 * Texture, not the material - so each material gets its own clone. Clones
 * share the underlying GPU upload (same Source), and
 * raceView.disposeTrackVisuals() disposes them with the track.
 */

export interface TrackSurfaces {
  road: THREE.MeshStandardMaterial;
  skirt: THREE.MeshStandardMaterial;
  /** Curb material (textured asphalt/concrete, striped via vertex colors). */
  curb: THREE.MeshStandardMaterial;
  /** Ground plane material, or null to keep the flat themed one. */
  ground: THREE.MeshStandardMaterial | null;
}

/** Tint a colour toward white (see CONFIG.graphics.textureTintLerp); used
 * for textured surfaces (theme grounds, M15 glTF liveries) so the colour
 * reads as the team/theme shade while the colormap stays visible. */
export function tintOf(color: number): THREE.Color {
  return new THREE.Color(color).lerp(new THREE.Color(0xffffff), CONFIG.graphics.textureTintLerp);
}

/** Clone the set's maps with a shared repeat, tinting the albedo. Low
 * quality keeps the albedo only (normal/roughness maps skipped). */
function texturedStandard(
  set: SurfaceTextureSet,
  tint: THREE.Color,
  repeatX: number,
  repeatY: number,
  preset: GraphicsPreset,
  params: THREE.MeshStandardMaterialParameters,
): THREE.MeshStandardMaterial {
  const map = set.map.clone();
  const maps: THREE.Texture[] = [map];
  const full = preset.textureDetail === 'full';
  const normalMap = full ? set.normalMap.clone() : null;
  const roughnessMap = full ? set.roughnessMap.clone() : null;
  if (normalMap) maps.push(normalMap);
  if (roughnessMap) maps.push(roughnessMap);
  for (const tex of maps) {
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = preset.anisotropy;
    tex.needsUpdate = true;
  }
  return new THREE.MeshStandardMaterial({
    ...params,
    map,
    normalMap: normalMap ?? undefined,
    roughnessMap: roughnessMap ?? undefined,
    color: tint,
  });
}

/**
 * Build the three surface materials for a track. `assets` null or a set
 * missing -> flat materials identical to the M14 builders.
 */
export function createTrackSurfaces(
  def: TrackDef,
  assets: AssetLibrary | null,
  preset: GraphicsPreset,
): TrackSurfaces {
  const theme = def.theme;
  const surface = def.offroadSurface ?? DECK_SURFACE;
  // Road set: decks read as concrete, ground tracks as asphalt.
  const roadSet = surface.kind === 'deck' ? 'concrete' : 'asphalt';
  // Off-road set by scenery style; the neon deck keeps its flat ground
  // plane (it sits far below the skyway and is barely visible).
  const groundSet = def.scenery === 'forest' ? 'grass' : def.scenery === 'desert' ? 'sand' : null;

  const road = assets?.textureSet(roadSet);
  const ground = groundSet ? assets?.textureSet(groundSet) : null;
  const g = CONFIG.graphics;
  const look = trackLookFor(def.id).surface;
  // M16 surface look: a track carrying one can override the road and/or
  // the off-road albedo and roughness. The tints skip the white lerp:
  // that exists to keep full-value theme colours from double-darkening
  // against the ~50% grey textures, and a deliberately dark albedo must
  // not be lifted back up. A partial look (Dune's ground-only one)
  // leaves the road on the plain theme tint.
  const roadAlbedo = look?.roadAlbedo ?? theme.roadColor;
  const roadTint = look?.roadAlbedo ? new THREE.Color(roadAlbedo) : tintOf(roadAlbedo);
  const roadRoughness = look?.roadRoughness ?? 0.95;
  // M20 glare fix: surface looks can also pin the normal-map strength
  // (full-strength asphalt normals rippled like water under the night
  // follow light) and metalness (asphalt is a dielectric).
  const roadNormalScale = look?.roadNormalScale ?? 1;
  const roadMetalness = look?.roadMetalness ?? 0;
  const roadParams = {
    roughness: roadRoughness,
    metalness: roadMetalness,
    normalScale: new THREE.Vector2(roadNormalScale, roadNormalScale),
    side: THREE.DoubleSide,
  };
  // M16 Dune glare fix: the off-road skirt/ground can carry their own
  // (darker, fully matte) albedo; without a look they keep the theme
  // ground colour and its white lerp.
  const groundAlbedo = look?.groundAlbedo ?? theme.groundColor;
  const groundTint = look?.groundAlbedo ? new THREE.Color(groundAlbedo) : tintOf(groundAlbedo);
  const groundRoughness = look?.groundRoughness ?? 1;
  const groundParams = { roughness: groundRoughness, side: THREE.DoubleSide };

  return {
    road: road
      ? texturedStandard(road, roadTint, 1, g.roadCrossTiles, preset, roadParams)
      : new THREE.MeshStandardMaterial({
          color: roadAlbedo,
          ...roadParams,
        }),
    // Curbs keep their vertex-color stripes; the asphalt/concrete map just
    // adds grain (white tint so the stripe colours stay full-value).
    curb: road
      ? texturedStandard(road, new THREE.Color(0xffffff), 1, g.roadCrossTiles, preset, {
          vertexColors: true,
          roughness: 0.9,
          side: THREE.DoubleSide,
          emissive: theme.night ? theme.curbColorA : 0x000000,
          emissiveIntensity: theme.night ? CONFIG.markings.nightCurbGlow : 0,
        })
      : new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.9,
          side: THREE.DoubleSide,
          emissive: theme.night ? theme.curbColorA : 0x000000,
          emissiveIntensity: theme.night ? CONFIG.markings.nightCurbGlow : 0,
        }),
    skirt: ground
      ? texturedStandard(ground, groundTint, 1, 1, preset, groundParams)
      : road
        ? texturedStandard(road, roadTint, 1, 1, preset, {
            roughness: 1,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshStandardMaterial({
            // Deck shoulders follow the road look (M16): the same dark
            // asphalt on Neon, the theme road colour elsewhere. Ground
            // tracks use the (possibly look-overridden) ground albedo.
            color: surface.kind === 'ground' ? groundAlbedo : roadAlbedo,
            roughness: groundRoughness,
            side: THREE.DoubleSide,
          }),
    ground: ground
      ? texturedStandard(
          ground,
          groundTint,
          CONFIG.track.groundSize / g.groundTileUnits,
          CONFIG.track.groundSize / g.groundTileUnits,
          preset,
          { roughness: groundRoughness },
        )
      : null,
  };
}
