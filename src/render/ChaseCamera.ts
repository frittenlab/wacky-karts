import type * as THREE from 'three';
import { CONFIG } from '../config';

/**
 * Chase camera: sits behind and above the kart, smoothly following, looking
 * ahead of it (PLAN.md §4.9). Runs on frame delta (presentation), not on the
 * fixed simulation ticks.
 */
export class ChaseCamera {
  private readonly camera: THREE.PerspectiveCamera;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  /** Snap directly behind the target, skipping the smooth follow (race start). */
  snapBehind(target: { x: number; y: number; z: number; heading: number }): void {
    const fx = Math.sin(target.heading);
    const fz = Math.cos(target.heading);
    this.camera.position.set(
      target.x - fx * CONFIG.camera.distance,
      target.y + CONFIG.camera.height,
      target.z - fz * CONFIG.camera.distance,
    );
    this.lookAt(target, false);
  }

  update(
    dt: number,
    target: { x: number; y: number; z: number; heading: number },
    lookBack: boolean,
    /** Falling off the track (M9): hold height and look down at the kart. */
    falling = false,
  ): void {
    const fx = Math.sin(target.heading);
    const fz = Math.cos(target.heading);
    const dist = lookBack ? -CONFIG.camera.distance * 0.8 : CONFIG.camera.distance;
    const desiredX = target.x - fx * dist;
    // While the kart tumbles downwards the camera keeps its height instead
    // of diving after it, and looks down at the kart (M9).
    const desiredY = falling ? this.camera.position.y : target.y + CONFIG.camera.height;
    const desiredZ = target.z - fz * dist;
    const k = 1 - Math.exp(-CONFIG.camera.smoothing * dt);
    this.camera.position.x += (desiredX - this.camera.position.x) * k;
    this.camera.position.y += (desiredY - this.camera.position.y) * k;
    this.camera.position.z += (desiredZ - this.camera.position.z) * k;
    this.lookAt(target, lookBack, falling);
  }

  private lookAt(
    target: { x: number; y: number; z: number; heading: number },
    lookBack: boolean,
    falling = false,
  ): void {
    if (falling) {
      this.camera.lookAt(target.x, target.y, target.z);
      return;
    }
    const fx = Math.sin(target.heading);
    const fz = Math.cos(target.heading);
    const ahead = lookBack ? -CONFIG.camera.lookAheadDist : CONFIG.camera.lookAheadDist;
    this.camera.lookAt(
      target.x + fx * ahead,
      target.y + CONFIG.camera.lookAheadHeight,
      target.z + fz * ahead,
    );
  }
}
