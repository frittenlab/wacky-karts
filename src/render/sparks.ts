import * as THREE from 'three';
import { CONFIG } from '../config';
import { softSpriteTexture } from './particles';

/**
 * Drift sparks (PLAN.md §4.9): a pooled particle system behind one kart.
 * Sparks appear from mini-turbo level 1 and take the level's colour
 * (cyan / amber / magenta). Rendering only - no gameplay state.
 *
 * M16 particle fix: sparks sample the shared soft radial sprite like
 * every other particle (they used to draw as tiny hard squares).
 */
export class DriftSparks {
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly life: Float32Array;
  private readonly points: THREE.Points;
  private emitAccumulator = 0;

  constructor(
    private readonly count = 36,
    /** Spark emission rate per second while drifting at level >= 1. */
    private readonly ratePerSec = 70,
  ) {
    this.positions = new Float32Array(count * 3);
    this.velocities = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      this.positions[i * 3 + 1] = -1000; // hidden below the scene
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    const material = new THREE.PointsMaterial({
      color: CONFIG.drift.sparkColors[0],
      map: softSpriteTexture(),
      size: 0.32,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
  }

  get object(): THREE.Points {
    return this.points;
  }

  /**
   * Advance the particles for one rendered frame. `state` is the kart's
   * interpolated render state plus its drift status.
   */
  update(
    dt: number,
    state: { x: number; y: number; z: number; heading: number },
    drifting: boolean,
    level: number,
  ): void {
    if (drifting && level >= 1) {
      const color = CONFIG.drift.sparkColors[level - 1] ?? CONFIG.drift.sparkColors[0];
      (this.points.material as THREE.PointsMaterial).color.setHex(color);
      this.emitAccumulator += this.ratePerSec * dt;
      while (this.emitAccumulator >= 1) {
        this.emitAccumulator -= 1;
        this.emit(state);
      }
    } else {
      this.emitAccumulator = 0;
    }

    // Integrate and expire.
    for (let i = 0; i < this.count; i++) {
      if (this.life[i]! <= 0) continue;
      this.life[i] = this.life[i]! - dt;
      if (this.life[i]! <= 0) {
        this.positions[i * 3 + 1] = -1000;
        continue;
      }
      this.velocities[i * 3 + 1] = this.velocities[i * 3 + 1]! - 9 * dt; // gravity
      this.positions[i * 3] = this.positions[i * 3]! + this.velocities[i * 3]! * dt;
      this.positions[i * 3 + 1] = this.positions[i * 3 + 1]! + this.velocities[i * 3 + 1]! * dt;
      this.positions[i * 3 + 2] = this.positions[i * 3 + 2]! + this.velocities[i * 3 + 2]! * dt;
    }
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Spawn one spark at a random rear wheel, flying backwards and outwards. */
  private emit(state: { x: number; y: number; z: number; heading: number }): void {
    let slot = -1;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i]! <= 0) {
        slot = i;
        break;
      }
    }
    if (slot === -1) return;

    const fx = Math.sin(state.heading);
    const fz = Math.cos(state.heading);
    const rx = -fz;
    const rz = fx;
    const side = Math.random() < 0.5 ? -0.85 : 0.85;
    const ox = state.x + fx * -0.95 + rx * side;
    const oy = state.y + 0.25;
    const oz = state.z + fz * -0.95 + rz * side;

    this.positions[slot * 3] = ox;
    this.positions[slot * 3 + 1] = oy;
    this.positions[slot * 3 + 2] = oz;
    // Mostly backwards relative to the kart, plus random spread.
    const back = 3 + Math.random() * 4;
    const sideVel = (Math.random() - 0.5) * 3;
    const up = 1 + Math.random() * 2.5;
    this.velocities[slot * 3] = -fx * back + rx * sideVel;
    this.velocities[slot * 3 + 1] = up;
    this.velocities[slot * 3 + 2] = -fz * back + rz * sideVel;
    this.life[slot] = 0.25 + Math.random() * 0.25;
  }

  dispose(): void {
    this.points.geometry.dispose();
    (this.points.material as THREE.PointsMaterial).dispose();
  }
}
