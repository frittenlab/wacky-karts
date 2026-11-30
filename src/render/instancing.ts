import * as THREE from 'three';
import { CONFIG } from '../config';

/**
 * Split a track-wide InstancedMesh into spatial chunks (M18 REVIEW I-5).
 *
 * One InstancedMesh per kind spans the whole track, so its bounding
 * sphere covers everything: neither the camera frustum nor the
 * player-following shadow camera (a 90 u box, see Renderer's
 * shadowArea) can cull it, and every instance is drawn in both passes.
 * Chunking gives each chunk its own bounding sphere so both culling
 * passes work again.
 *
 * Instances are Morton-sorted on (x, z) before cutting, so neighbouring
 * instances land in the same chunk and each chunk's bounding sphere
 * stays local (a plain index split would give long strips whose
 * spheres still cover half the map). Chunks share the source's
 * geometry, material and disposal-guard userData; the source mesh is
 * consumed and never rendered. Meshes at or below
 * CONFIG.renderer.maxInstancesPerChunk are returned unchanged.
 */
export function chunkInstances(source: THREE.InstancedMesh): THREE.InstancedMesh[] {
  const max = CONFIG.renderer.maxInstancesPerChunk;
  const count = source.count;
  if (count <= max) return [source];

  // Read out every instance matrix (source order) with its Morton key.
  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const entries: { key: number; matrix: THREE.Matrix4 }[] = [];
  for (let i = 0; i < count; i++) {
    source.getMatrixAt(i, matrix);
    pos.setFromMatrixPosition(matrix);
    if (pos.x < minX) minX = pos.x;
    if (pos.x > maxX) maxX = pos.x;
    if (pos.z < minZ) minZ = pos.z;
    if (pos.z > maxZ) maxZ = pos.z;
    entries.push({ key: 0, matrix: matrix.clone() });
  }
  const sx = maxX > minX ? 1023 / (maxX - minX) : 0;
  const sz = maxZ > minZ ? 1023 / (maxZ - minZ) : 0;
  for (const e of entries) {
    pos.setFromMatrixPosition(e.matrix);
    e.key = morton2(
      Math.min(Math.max(Math.round((pos.x - minX) * sx), 0), 1023),
      Math.min(Math.max(Math.round((pos.z - minZ) * sz), 0), 1023),
    );
  }
  entries.sort((a, b) => a.key - b.key);

  const chunks: THREE.InstancedMesh[] = [];
  const color = source.instanceColor;
  for (let start = 0; start < count; start += max) {
    const n = Math.min(max, count - start);
    const chunk = new THREE.InstancedMesh(source.geometry, source.material, n);
    chunk.castShadow = source.castShadow;
    chunk.receiveShadow = source.receiveShadow;
    chunk.userData = { ...source.userData };
    // Per-instance colours (if any) are read-only at render time, so the
    // chunks can share the source's buffer.
    if (color) chunk.instanceColor = color;
    for (let i = 0; i < n; i++) chunk.setMatrixAt(i, entries[start + i]!.matrix);
    chunk.instanceMatrix.needsUpdate = true;
    chunk.computeBoundingSphere();
    chunks.push(chunk);
  }
  return chunks;
}

/** Interleave two 10-bit coordinates into one 20-bit Morton code. */
function morton2(x: number, z: number): number {
  let key = 0;
  for (let bit = 0; bit < 10; bit++) {
    key |= ((x >> bit) & 1) << (2 * bit);
    key |= ((z >> bit) & 1) << (2 * bit + 1);
  }
  return key;
}
