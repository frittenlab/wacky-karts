import { CONFIG } from '../config';
import type { Kart, KartRenderState } from '../kart/Kart';
import type { Spline } from '../track/spline';
import type { TrackDef } from '../track/TrackDef';
import { ChaseCamera } from './ChaseCamera';
import { createKartModel, type KartModel } from './kartModel';
import { Renderer } from './Renderer';
import { DriftSparks } from './sparks';
import { buildTrack } from './TrackBuilder';

/**
 * Rendering side of a race (PLAN.md §4.9 layering rule): owns the Renderer,
 * the chase camera and one visual (model + drift sparks) per kart, and syncs
 * them from simulation state every frame. All rendering code lives here in
 * render/ - the game-logic modules stay free of any notion of looks, so the
 * graphics can be swapped without touching race/, kart/ or items/.
 */

interface KartVisual {
  model: KartModel;
  sparks: DriftSparks;
}

export class RaceView {
  private readonly renderer: Renderer;
  private readonly chaseCamera: ChaseCamera;
  private readonly visuals: KartVisual[] = [];

  constructor(container: HTMLElement) {
    this.renderer = new Renderer(container);
    this.chaseCamera = new ChaseCamera(this.renderer.camera);
  }

  /** Build and add all track meshes for a track definition. */
  loadTrack(def: TrackDef, spline: Spline): void {
    this.renderer.setTheme(def.theme);
    this.renderer.add(buildTrack(def, spline));
  }

  /** Add one kart visual; call once per kart, in kart order. */
  addKart(color: number): void {
    const model = createKartModel(color);
    const sparks = new DriftSparks();
    this.renderer.add(model.group);
    this.renderer.add(sparks.object);
    this.visuals.push({ model, sparks });
  }

  /** Snap the camera behind a kart (race start / restart). */
  snapBehind(state: KartRenderState): void {
    this.chaseCamera.snapBehind(state);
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
      visual.model.group.position.set(s.x, s.y, s.z);
      visual.model.group.rotation.y = s.heading;
      visual.model.setSteer(s.steerAngle);
      visual.model.spinWheels(kart.speed * frameDt);
      visual.sparks.update(frameDt, s, kart.drifting, kart.driftLevel);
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

    this.renderer.render();
  }

  dispose(): void {
    for (const visual of this.visuals) visual.sparks.dispose();
    this.renderer.dispose();
  }
}
