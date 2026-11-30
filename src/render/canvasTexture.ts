import * as THREE from 'three';

/**
 * Canvas textures are colour data (M16 colour pipeline): every 2D-canvas
 * texture in the game paints sRGB pixels (logos, banners, sky discs,
 * checkered flags, particles), so they must be tagged
 * `SRGBColorSpace` to be decoded to linear working space on sampling.
 * Data-style canvas textures (masks, lookup gradients) would instead
 * stay in `NoColorSpace` (linear); there are none today, which is what
 * tests/colorspace-m16.test.ts pins down.
 */

/** Create a CanvasTexture tagged as sRGB colour data. */
export function makeCanvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
