import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Kart, KartRenderState } from '../kart/Kart';
import type { ItemRenderState } from '../items/ItemSystem';
import type { Spline } from '../track/spline';
import type { TrackDef } from '../track/TrackDef';
import { ChaseCamera } from './ChaseCamera';
import { createKartModel, type KartModel } from './kartModel';
import { Renderer } from './Renderer';
import { DriftSparks } from './sparks';
import { buildTrack } from './TrackBuilder';

/**
 * Rendering side of a race (PLAN.md §4.9 layering rule): owns the Renderer,
 * the chase camera and one visual (model + drift sparks + shield bubble) per
 * kart, and syncs them from simulation state every frame. All rendering code
 * lives here in render/ - the game-logic modules stay free of any notion of
 * looks, so the graphics can be swapped without touching race/, kart/ or
 * items/.
 */

interface KartVisual {
  model: KartModel;
  sparks: DriftSparks;
  shield: THREE.Mesh;
}

export class RaceView {
  private readonly renderer: Renderer;
  private readonly chaseCamera: ChaseCamera;
  private readonly visuals: KartVisual[] = [];
  private trackGroup: THREE.Group | null = null;

  // Item visuals (§4.3), pooled to the counts the ItemSystem reports.
  private readonly boxMeshes: THREE.Mesh[] = [];
  private readonly slickMeshes: THREE.Mesh[] = [];
  private readonly projectileMeshes: THREE.Mesh[] = [];
  private boxSpin = 0;
  private readonly boxGeometry = new THREE.BoxGeometry(1.1, 1.1, 1.1);
  private readonly slickGeometry = new THREE.CircleGeometry(CONFIG.items.oilRadius, 16);
  private readonly orbGeometry = new THREE.SphereGeometry(0.42, 10, 8);
  private readonly shieldGeometry = new THREE.SphereGeometry(1.7, 12, 10);
  private readonly boxMaterial = new THREE.MeshStandardMaterial({
    color: 0xffc93e,
    emissive: 0x7a5a00,
    transparent: true,
    opacity: 0.85,
  });
  private readonly slickMaterial = new THREE.MeshStandardMaterial({
    color: 0x1c1f24,
    roughness: 0.25,
  });
  private readonly bouncerMaterial = new THREE.MeshStandardMaterial({
    color: 0xff8c42,
    emissive: 0x662200,
  });
  private readonly seekerMaterial = new THREE.MeshStandardMaterial({
    color: 0xff4de0,
    emissive: 0x661144,
  });
  private readonly shieldMaterial = new THREE.MeshStandardMaterial({
    color: 0x4dd8ff,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });

  constructor(container: HTMLElement) {
    this.renderer = new Renderer(container);
    this.chaseCamera = new ChaseCamera(this.renderer.camera);
  }

  /** Build and add all track meshes for a track definition. */
  loadTrack(def: TrackDef, spline: Spline): void {
    if (this.trackGroup) {
      this.renderer.remove(this.trackGroup);
      this.trackGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          // Scenery instanced meshes share module-level geometries across
          // track loads (M8); only per-track geometry is freed here.
          if (!obj.userData.sharedGeometry) obj.geometry.dispose();
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
    }
    this.renderer.setTheme(def.theme);
    this.trackGroup = buildTrack(def, spline);
    this.renderer.add(this.trackGroup);
  }

  /** Remove all kart visuals (rosters are rebuilt per race). */
  clearKarts(): void {
    for (const visual of this.visuals) {
      this.renderer.remove(visual.model.group);
      this.renderer.remove(visual.sparks.object);
      visual.sparks.dispose();
    }
    this.visuals.length = 0;
  }

  /** Add one kart visual; call once per kart, in kart order. */
  addKart(color: number): void {
    const model = createKartModel(color);
    const sparks = new DriftSparks();
    const shield = new THREE.Mesh(this.shieldGeometry, this.shieldMaterial);
    shield.visible = false;
    model.group.add(shield);
    this.renderer.add(model.group);
    this.renderer.add(sparks.object);
    this.visuals.push({ model, sparks, shield });
  }

  /** Snap the camera behind a kart (race start / restart). */
  snapBehind(state: KartRenderState): void {
    this.chaseCamera.snapBehind(state);
  }

  /** Smoothed frames per second (M8 performance readout). */
  get fps(): number {
    return this.renderer.fps;
  }

  /** Sync item-entity meshes (boxes, oil slicks, orbs) for one frame. */
  syncItems(state: ItemRenderState, frameDt: number): void {
    this.boxSpin += frameDt * 2.2;

    this.pool(this.boxMeshes, state.boxes.length, () =>
      this.makeMesh(this.boxGeometry, this.boxMaterial),
    );
    state.boxes.forEach((box, i) => {
      const mesh = this.boxMeshes[i]!;
      mesh.visible = box.active;
      mesh.position.set(box.x, box.y + 0.9 + Math.sin(this.boxSpin * 2 + i) * 0.12, box.z);
      mesh.rotation.y = this.boxSpin + i;
    });

    this.pool(this.slickMeshes, state.slicks.length, () => {
      const mesh = this.makeMesh(this.slickGeometry, this.slickMaterial);
      mesh.rotation.x = -Math.PI / 2;
      return mesh;
    });
    state.slicks.forEach((slick, i) => {
      const mesh = this.slickMeshes[i]!;
      mesh.visible = true;
      mesh.position.set(slick.x, slick.y + 0.04, slick.z);
    });

    this.pool(this.projectileMeshes, state.projectiles.length, () =>
      this.makeMesh(this.orbGeometry, this.bouncerMaterial),
    );
    state.projectiles.forEach((p, i) => {
      const mesh = this.projectileMeshes[i]!;
      mesh.visible = true;
      mesh.material = p.kind === 'bouncer' ? this.bouncerMaterial : this.seekerMaterial;
      mesh.position.set(p.x, p.y, p.z);
    });
  }

  /**
   * Sync all visuals and the camera for one rendered frame, then render.
   * Reads simulation state only; never mutates it.
   */
  render(
    karts: readonly Kart[],
    player: Kart,
    alpha: number,
    frameDt: number,
    lookBack: boolean,
  ): void {
    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      const visual = this.visuals[i]!;
      const s = kart.renderState(alpha);
      // A kart waiting to respawn after a fall (§4.4) is hidden.
      const visible = !kart.respawning;
      visual.model.group.visible = visible;
      visual.sparks.object.visible = visible;
      visual.model.group.position.set(s.x, s.y, s.z);
      // Spin-out visual: two full turns across the spin, ending back on the
      // heading (4*pi wraps to 0), so it blends in and out seamlessly.
      visual.model.group.rotation.y =
        s.heading + (kart.spinning ? kart.spinPhase * Math.PI * 4 : 0);
      visual.model.setSteer(s.steerAngle);
      visual.model.spinWheels(kart.speed * frameDt);
      visual.sparks.update(frameDt, s, kart.drifting, kart.driftLevel);
      visual.shield.visible = visible && kart.shielded;
    }

    const s = player.renderState(alpha);
    this.renderer.updateShadowTarget(s.x, s.z);
    this.chaseCamera.update(frameDt, s, lookBack);

    // FOV widens slightly during a boost (PLAN.md §4.9).
    const targetFov = player.boosting
      ? CONFIG.renderer.fovDeg * CONFIG.camera.boostFovMul
      : CONFIG.renderer.fovDeg;
    const camera = this.renderer.camera;
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-8 * frameDt));
    camera.updateProjectionMatrix();

    this.renderer.tickPerformance(frameDt);
    this.renderer.render();
  }

  dispose(): void {
    for (const visual of this.visuals) visual.sparks.dispose();
    for (const mesh of [...this.boxMeshes, ...this.slickMeshes, ...this.projectileMeshes]) {
      this.renderer.scene.remove(mesh);
    }
    this.boxGeometry.dispose();
    this.slickGeometry.dispose();
    this.orbGeometry.dispose();
    this.shieldGeometry.dispose();
    this.boxMaterial.dispose();
    this.slickMaterial.dispose();
    this.bouncerMaterial.dispose();
    this.seekerMaterial.dispose();
    this.shieldMaterial.dispose();
    this.renderer.dispose();
  }

  /** Grow a mesh pool to `count` meshes, hiding any surplus. */
  private pool(meshes: THREE.Mesh[], count: number, create: () => THREE.Mesh): void {
    while (meshes.length < count) {
      const mesh = create();
      meshes.push(mesh);
      this.renderer.add(mesh);
    }
    for (let i = count; i < meshes.length; i++) meshes[i]!.visible = false;
  }

  private makeMesh(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.visible = false;
    mesh.castShadow = false;
    return mesh;
  }
}
