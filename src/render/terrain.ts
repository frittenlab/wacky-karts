import * as THREE from 'three';
import { CONFIG } from '../config';
import type { TerrainField } from '../track/terrain';
import type { AssetLibrary, SurfaceTextureSet } from './assets';
import type { GraphicsPreset } from './graphicsSettings';

/**
 * Terrain mesh for ground tracks (PLAN.md §7 M15): a displaced,
 * deterministically seeded heightmap grid (field from track/terrain.ts)
 * with a three-way splat blend between the base set (grass/sand), rock
 * and a dusty road-edge shoulder. The blend weights ride in the vertex
 * color attribute; a patched MeshStandardMaterial samples all three
 * texture sets, so lighting, fog, HDRI environment and shadows behave
 * exactly like any other PBR surface.
 *
 * Returns null (flat ground plane) when the asset bundle is missing or a
 * set failed to load - the procedural fallback (M15 gate).
 */

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Clone one of the set's maps at the terrain's shared repeat. */
function cloneMap(
  tex: THREE.Texture,
  repeat: number,
  anisotropy: number,
  into: THREE.Texture[],
): THREE.Texture {
  const clone = tex.clone();
  clone.repeat.set(repeat, repeat);
  clone.anisotropy = anisotropy;
  clone.needsUpdate = true;
  into.push(clone);
  return clone;
}

/**
 * Patched MeshStandardMaterial blending three texture sets by the vertex
 * color weights (r = rock, g = base, b = shoulder). The primary map /
 * normalMap / roughnessMap slots carry the base set so three.js sets up
 * the USE_* defines and uv varyings; the rock and shoulder sets go
 * through custom uniforms. At `albedo` detail (Low preset) only the
 * albedo is blended and the map-based normals/roughness drop out.
 */
function splatMaterial(
  base: SurfaceTextureSet,
  rock: SurfaceTextureSet,
  shoulder: SurfaceTextureSet,
  preset: GraphicsPreset,
): THREE.MeshStandardMaterial {
  const full = preset.textureDetail === 'full';
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, // carries splat weights, not a tint
    roughness: 1,
    side: THREE.DoubleSide,
  });
  // The base set occupies the stock slots so three.js defines USE_MAP /
  // USE_ROUGHNESSMAP / USE_NORMALMAP (and their uv varyings); the map
  // chunk below re-samples all three sets through those varyings.
  material.map = base.map;
  if (full) {
    material.normalMap = base.normalMap;
    material.roughnessMap = base.roughnessMap;
  }
  const uniforms: Record<string, THREE.Texture> = {
    map2: rock.map,
    map3: shoulder.map,
  };
  if (full) {
    uniforms.roughnessMap2 = rock.roughnessMap;
    uniforms.roughnessMap3 = shoulder.roughnessMap;
    uniforms.normalMap2 = rock.normalMap;
    uniforms.normalMap3 = shoulder.normalMap;
  }

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    // Declare the custom sampler uniforms (registering them on the
    // uniforms object alone does not add GLSL declarations).
    shader.fragmentShader =
      'uniform sampler2D map2;\nuniform sampler2D map3;\n' +
      (full
        ? 'uniform sampler2D roughnessMap2;\nuniform sampler2D roughnessMap3;\n' +
          'uniform sampler2D normalMap2;\nuniform sampler2D normalMap3;\n'
        : '') +
      shader.fragmentShader;
    // vColor carries the splat weights; keep it out of the diffuse
    // multiply (the stock color_fragment would tint the terrain).
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '// splat weights live in vColor')
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec3 wSplat = normalize( vColor.rgb + 1e-5 );
        vec4 splatA = texture2D( map, vMapUv );
        vec4 splatB = texture2D( map2, vMapUv );
        vec4 splatC = texture2D( map3, vMapUv );
        diffuseColor *= vec4(
          splatA.rgb * wSplat.g + splatB.rgb * wSplat.r + splatC.rgb * wSplat.b, 1.0 );
        `,
      );
    if (full) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          {
            vec3 wSplat = normalize( vColor.rgb + 1e-5 );
            float rA = texture2D( roughnessMap, vRoughnessMapUv ).g;
            float rB = texture2D( roughnessMap2, vRoughnessMapUv ).g;
            float rC = texture2D( roughnessMap3, vRoughnessMapUv ).g;
            roughnessFactor *= rA * wSplat.g + rB * wSplat.r + rC * wSplat.b;
          }
          `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          {
            vec3 wSplat = normalize( vColor.rgb + 1e-5 );
            vec3 nA = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
            vec3 nB = texture2D( normalMap2, vNormalMapUv ).xyz * 2.0 - 1.0;
            vec3 nC = texture2D( normalMap3, vNormalMapUv ).xyz * 2.0 - 1.0;
            vec3 mapN = nA * wSplat.g + nB * wSplat.r + nC * wSplat.b;
            mapN.xy *= normalScale;
            mapN = normalize( tbn * mapN );
          }
          `,
        );
    }
  };
  // Both detail variants share one onBeforeCompile source; the patched
  // shader text differs, so give each variant its own program cache key.
  material.customProgramCacheKey = (): string => `terrain-splat-${full ? 'full' : 'albedo'}`;
  return material;
}

/**
 * Build the terrain mesh. Null when the asset bundle is missing or any
 * needed texture set failed to load; the caller then keeps the flat
 * ground plane (procedural fallback).
 */
export function buildTerrain(
  field: TerrainField,
  scenery: 'forest' | 'desert',
  assets: AssetLibrary | null,
  preset: GraphicsPreset,
  groundY: number,
): THREE.Mesh | null {
  const baseSet = assets?.textureSet(scenery === 'forest' ? 'grass' : 'sand');
  const rockSet = assets?.textureSet('rock');
  // Shoulder: dusty sand beside the road on meadow, rocky scree on dune.
  const shoulderSet = assets?.textureSet(scenery === 'forest' ? 'sand' : 'rock');
  if (!baseSet || !rockSet || !shoulderSet) return null;

  const t = CONFIG.terrain;
  const size = CONFIG.track.groundSize;
  const repeat = size / CONFIG.graphics.groundTileUnits;
  const anisotropy = preset.anisotropy;
  const full = preset.textureDetail === 'full';

  // Clone every map we will hand to the shader (base set into the
  // material slots, rock/shoulder into custom uniforms) so the shared
  // library textures keep their own repeat settings.
  const textures: THREE.Texture[] = [];
  const base: SurfaceTextureSet = {
    map: cloneMap(baseSet.map, repeat, anisotropy, textures),
    normalMap: full ? cloneMap(baseSet.normalMap, repeat, anisotropy, textures) : baseSet.normalMap,
    roughnessMap: full
      ? cloneMap(baseSet.roughnessMap, repeat, anisotropy, textures)
      : baseSet.roughnessMap,
  };
  const rock: SurfaceTextureSet = {
    map: cloneMap(rockSet.map, repeat, anisotropy, textures),
    normalMap: full ? cloneMap(rockSet.normalMap, repeat, anisotropy, textures) : rockSet.normalMap,
    roughnessMap: full
      ? cloneMap(rockSet.roughnessMap, repeat, anisotropy, textures)
      : rockSet.roughnessMap,
  };
  const shoulder: SurfaceTextureSet = {
    map: cloneMap(shoulderSet.map, repeat, anisotropy, textures),
    normalMap: full
      ? cloneMap(shoulderSet.normalMap, repeat, anisotropy, textures)
      : shoulderSet.normalMap,
    roughnessMap: full
      ? cloneMap(shoulderSet.roughnessMap, repeat, anisotropy, textures)
      : shoulderSet.roughnessMap,
  };

  const geometry = new THREE.PlaneGeometry(size, size, t.segments, t.segments);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const heights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const h = field.heightAt(pos.getX(i), pos.getZ(i));
    heights[i] = h;
    pos.setY(i, groundY + h);
  }
  geometry.computeVertexNormals();

  // Splat weights per vertex: rock by slope and altitude, shoulder by
  // proximity to the flat band's inner (road-facing) edge, base the rest.
  const [slopeFlat, slopeSteep] = t.rockSlope;
  const amplitude = t.amplitude[scenery] ?? t.amplitude.forest!;
  const colors = new Float32Array(pos.count * 3);
  const nrm = geometry.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const { beyond } = field.distanceAt(pos.getX(i), pos.getZ(i));
    const rockW = Math.min(
      1,
      smoothstep(slopeFlat!, slopeSteep!, nrm.getY(i)) +
        smoothstep(t.rockAltitude * amplitude, amplitude, heights[i]!) * 0.8,
    );
    const shoulderW =
      0.8 * (1 - smoothstep(t.flatRadius, t.flatRadius + t.shoulderWidth, beyond)) * (1 - rockW);
    const baseW = Math.max(0, 1 - rockW - shoulderW);
    const total = rockW + shoulderW + baseW;
    colors[i * 3] = rockW / total;
    colors[i * 3 + 1] = baseW / total;
    colors[i * 3 + 2] = shoulderW / total;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = splatMaterial(base, rock, shoulder, preset);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  // The extra splat maps live in shader uniforms, not material slots, so
  // the generic raceView disposal pass cannot see them - hand them over.
  mesh.userData.disposableTextures = textures;
  return mesh;
}
