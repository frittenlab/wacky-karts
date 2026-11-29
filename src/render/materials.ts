import * as THREE from 'three';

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
