import * as THREE from 'three';
import { CONFIG, type KartBodyId } from '../config';
import { clamp } from '../core/math';
import type { Kart, KartRenderState } from '../kart/Kart';
import type { ItemRenderState } from '../items/ItemSystem';
import type { HazardRenderState } from '../track/hazards';
import { Spline } from '../track/spline';
import type { SceneryStyle, TrackDef } from '../track/TrackDef';
import { DECK_SURFACE, type OffroadSurface } from '../track/surface';
import { ChaseCamera } from './ChaseCamera';
import { createKartModel, type KartModel } from './kartModel';
import { AmbientSand, KartParticles } from './particles';
import { Renderer } from './Renderer';
import { createSky, type SkyHandles } from './sky';
import { DriftSparks } from './sparks';
import { buildTrack } from './TrackBuilder';
import { DebugOverlay, type DebugTelemetry } from './debugOverlay';
import type { AssetLibrary } from './assets';
import type { GraphicsSettings } from './graphicsSettings';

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
  /** Off-road dust + boost flames (M15 Phase D). */
  particles: KartParticles;
  shield: THREE.Mesh;
  /** Rescue light beam shown while the kart waits to respawn (M9). */
  beam: THREE.Mesh;
  /** Short name label above nearby AI karts (M14). */
  label: HTMLDivElement;
  /** Falling state on the previous frame (landing-bounce edge, M14). */
  prevFalling: boolean;
}

/** AI name labels show within this distance of the player (M14). */
const LABEL_RANGE = 32;

export class RaceView {
  private readonly renderer: Renderer;
  private readonly chaseCamera: ChaseCamera;
  /** F4 overlay; null unless dev tools are enabled (REVIEW M-2). */
  private readonly debug: DebugOverlay | null;
  /** Committed asset bundle (M15); null stays procedural. */
  private readonly assets: AssetLibrary | null;
  private readonly visuals: KartVisual[] = [];
  private trackGroup: THREE.Group | null = null;
  /** M13 sky (dome, clouds, distant layers); disposed with the track. */
  private sky: SkyHandles | null = null;
  /** Ambient sand drifting around the camera (desert tracks, Phase D). */
  private ambientSand: AmbientSand | null = null;
  /** Scenery style of the loaded track (dust colour, ambient sand). */
  private sceneryStyle: SceneryStyle = 'forest';
  /** Kart body colours, parallel to `visuals` (for the debug markers). */
  private kartColors: readonly number[] = [];
  /** Off-road surface of the loaded track, for the debug readout (M9). */
  private surface: OffroadSurface = DECK_SURFACE;
  /** Id of the loaded track (M18: async HDRI env application guard). */
  private trackId: string | null = null;
  /** Seconds since view creation; drives the invulnerability blink (M9). */
  private clock = 0;
  /** Smoothed boost state (0-1) driving the Phase D radial blur. */
  private boostBlur = 0;
  /** Container element (for the DOM name labels, M14). */
  private readonly container: HTMLElement;
  /** Scratch vector for label projection (M14). */
  private readonly labelVec = new THREE.Vector3();
  /** Full-screen fade while the player is being rescued (M9). */
  private readonly fadeEl: HTMLDivElement;
  /**
   * Whether race-only DOM (name labels, rescue fade) may show (M16):
   * false once a race ends or is quit, so nothing lingers over menus.
   */
  private raceDomVisible = true;
  private readonly beamGeometry = new THREE.CylinderGeometry(0.9, 0.9, 24, 10, 1, true);
  private readonly beamMaterial = new THREE.MeshBasicMaterial({
    color: 0x4dd8ff,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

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

  // Hazard visuals (M11 §4.4), pooled per kind exactly like the items.
  // Gantry posts are skipped: the themed gantry mesh in the track group
  // already draws them at the same position.
  private readonly baleMeshes: THREE.Mesh[] = [];
  private readonly sandMeshes: THREE.Mesh[] = [];
  private readonly weedMeshes: THREE.Mesh[] = [];
  private readonly gateMeshes: THREE.Mesh[] = [];
  private weedSpin = 0;
  private readonly baleGeometry = new THREE.CylinderGeometry(1, 1, 1.5, 10);
  private readonly sandGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly weedGeometry = new THREE.IcosahedronGeometry(1, 1);
  private readonly gateGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly baleMaterial = new THREE.MeshStandardMaterial({
    color: 0xc9a24b,
    roughness: 1,
  });
  private readonly sandMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8c088,
    roughness: 1,
  });
  private readonly weedMaterial = new THREE.MeshStandardMaterial({
    color: 0x8a6a3c,
    roughness: 1,
    flatShading: true,
  });
  private readonly gateClosedMaterial = new THREE.MeshStandardMaterial({
    color: 0xff3344,
    emissive: 0xff3344,
    emissiveIntensity: 1.1,
    roughness: 0.5,
  });
  private readonly gateOpenMaterial = new THREE.MeshStandardMaterial({
    color: 0x2a3f35,
    emissive: 0x22cc66,
    emissiveIntensity: 0.2,
    roughness: 0.8,
  });

  constructor(
    container: HTMLElement,
    assets?: AssetLibrary,
    /** Construct the F4 overlay at all (dev tools / ?debug, REVIEW M-2). */
    debugTools = false,
  ) {
    this.container = container;
    this.assets = assets ?? null;
    this.renderer = new Renderer(container, assets ?? null);
    this.chaseCamera = new ChaseCamera(this.renderer.camera);
    this.debug = debugTools ? new DebugOverlay(container) : null;
    if (this.debug) this.renderer.add(this.debug.group);

    this.fadeEl = document.createElement('div');
    this.fadeEl.className = 'race-fade';
    this.fadeEl.style.cssText = [
      'position:absolute',
      'inset:0',
      'background:#04050a',
      'opacity:0',
      'pointer-events:none',
      'z-index:30',
    ].join(';');
    container.appendChild(this.fadeEl);
  }

  /**
   * M16: race-only DOM (kart name labels, the rescue fade, the debug
   * readout) must leave with the race. Game calls this with false when
   * a race ends, is quit or moves to standings/podium, and with true
   * when the next race starts. Rendering continues behind results
   * screens, so updateLabels/render also honour the flag.
   */
  setRaceDomVisible(visible: boolean): void {
    this.raceDomVisible = visible;
    this.fadeEl.style.display = visible ? '' : 'none';
    if (!visible) {
      for (const visual of this.visuals) visual.label.style.display = 'none';
      this.debug?.hide();
    }
  }

  /** Build and add all track meshes for a track definition. */
  loadTrack(def: TrackDef, spline: Spline, prebuiltBranches?: readonly Spline[]): void {
    this.disposeTrackVisuals();
    this.trackId = def.id;
    this.renderer.setTheme(def.theme, def.id);
    // M18 I-4: this track's HDRI env loads on select (the previous
    // track's is disposed inside loadEnvironment). setTheme above ran
    // with whatever env was resident - usually none - so re-run it once
    // the env lands to apply the env-map lighting; skip if the player
    // already moved on to another track.
    void this.assets?.loadEnvironment(def.id).then((env) => {
      if (env && this.trackId === def.id) {
        this.renderer.setTheme(def.theme, def.id);
      }
    });
    this.beamMaterial.color.set(def.theme.accentColor);
    this.surface = def.offroadSurface ?? DECK_SURFACE;
    this.sceneryStyle = def.scenery ?? 'forest';
    this.trackGroup = buildTrack(
      def,
      spline,
      {
        assets: this.assets,
        preset: this.renderer.quality,
      },
      prebuiltBranches,
    );
    this.renderer.add(this.trackGroup);
    // M16: every route, so the sky's far shapes (skyline towers, mesas,
    // hills) come from the corridor-clearing farScenery plan. M19: the
    // branches are the shared TrackLayout's splines when given.
    const routes = [
      spline,
      ...(prebuiltBranches ??
        (def.altRoutes ?? []).map(
          (alt) => new Spline(alt.points, CONFIG.track.samplesPerSegment, false),
        )),
    ];
    this.sky = createSky(def.theme, def.scenery ?? 'forest', routes);
    this.renderer.add(this.sky.group);
    this.debug?.loadTrack(spline, this.surface);

    // Ambient sand drifts around the camera on desert tracks (Phase D).
    if (this.sceneryStyle === 'desert' && CONFIG.particles.ambientSandCount > 0) {
      this.ambientSand = new AmbientSand(
        this.renderer.quality.particleScale,
        CONFIG.particles.dustColors.desert ?? 0xd8b878,
      );
      this.renderer.add(this.ambientSand.points);
    }
  }

  /**
   * Free the current track meshes and sky (shared module-level scenery
   * geometries survive; canvas textures belong to their materials and
   * are freed with them - M13).
   */
  private disposeTrackVisuals(): void {
    if (this.trackGroup) {
      this.renderer.remove(this.trackGroup);
      this.trackGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (!obj.userData.sharedGeometry) obj.geometry.dispose();
          // Splat-blended terrain keeps extra maps in shader uniforms
          // (render/terrain.ts); dispose those alongside the material.
          for (const tex of (obj.userData.disposableTextures as THREE.Texture[]) ?? []) {
            tex.dispose();
          }
          const mat = obj.material;
          const mats = Array.isArray(mat) ? mat : [mat];
          // GLB-backed scenery shares its material (and colormap) with the
          // asset-library template via userData.sharedMaterial; disposing
          // it would break every later track load.
          if (!obj.userData.sharedMaterial) {
            for (const m of mats) {
              m.map?.dispose();
              m.normalMap?.dispose();
              m.roughnessMap?.dispose();
              m.emissiveMap?.dispose();
              m.dispose();
            }
          }
        }
      });
      this.trackGroup = null;
    }
    if (this.sky) {
      this.renderer.remove(this.sky.group);
      this.sky.dispose();
      this.sky = null;
    }
    if (this.ambientSand) {
      this.renderer.remove(this.ambientSand.points);
      this.ambientSand.dispose();
      this.ambientSand = null;
    }
  }

  /** Remove all kart visuals (rosters are rebuilt per race). */
  clearKarts(): void {
    for (const visual of this.visuals) {
      this.renderer.remove(visual.model.group);
      this.renderer.remove(visual.sparks.object);
      for (const points of visual.particles.objects) this.renderer.remove(points);
      this.renderer.remove(visual.beam);
      visual.sparks.dispose();
      visual.particles.dispose();
      visual.label.remove();
    }
    this.visuals.length = 0;
    this.kartColors = [];
    this.debug?.setKartColors(this.kartColors);
  }

  /**
   * Add one kart visual; call once per kart, in kart order. The character
   * drives the driver model + its name label, the body the chassis shape
   * (M14).
   */
  addKart(color: number, body: KartBodyId, character: { id: string; name: string }): void {
    const model = createKartModel(color, body, character.id, this.assets ?? undefined);
    const particleScale = this.renderer.quality.particleScale;
    const sparks = new DriftSparks(Math.ceil(36 * particleScale), 70 * particleScale);
    // No dust-colour entry for a style (the neon deck) means no dust.
    const dustColors = CONFIG.particles.dustColors as Partial<Record<SceneryStyle, number>>;
    const particles = new KartParticles(color, dustColors[this.sceneryStyle], particleScale);
    const shield = new THREE.Mesh(this.shieldGeometry, this.shieldMaterial);
    shield.visible = false;
    model.group.add(shield);
    const beam = new THREE.Mesh(this.beamGeometry, this.beamMaterial);
    beam.visible = false;
    this.renderer.add(model.group);
    this.renderer.add(sparks.object);
    for (const points of particles.objects) this.renderer.add(points);
    this.renderer.add(beam);
    const label = document.createElement('div');
    label.className = 'kart-label';
    label.textContent = character.name;
    label.style.color = `#${color.toString(16).padStart(6, '0')}`;
    label.style.display = 'none';
    this.container.appendChild(label);
    this.visuals.push({ model, sparks, particles, shield, beam, label, prevFalling: false });
    this.kartColors = [...this.kartColors, color];
    this.debug?.setKartColors(this.kartColors);
  }

  /** Snap the camera behind a kart (race start / restart). */
  snapBehind(state: KartRenderState): void {
    this.chaseCamera.snapBehind(state);
  }

  /**
   * Dev-only glare-test hook: reset the presentation clock to zero. The
   * night sky's sweeping searchlights, orbiting flying cars and flora
   * sway all key off this clock, so freezing it before a sampled render
   * keeps tests/e2e/glare.spec.ts deterministic regardless of how much
   * paused wall-clock time passed between samples.
   */
  debugResetClock(): void {
    this.clock = 0;
  }

  /**
   * Dev-only glare-test hook: forward to Renderer.readFramePixels (see
   * there for the same-task requirement).
   */
  readFramePixels(): { width: number; height: number; rgba: Uint8Array } {
    return this.renderer.readFramePixels();
  }

  /** F4: toggle the M9 debug overlay. Returns the new visibility. */
  toggleDebug(): boolean {
    if (!this.debug) return false;
    return this.debug.toggle();
  }

  /** Install a graphics quality preset (M15); forwards to the Renderer. */
  applyGraphicsSettings(settings: GraphicsSettings): void {
    this.renderer.applyQuality(settings);
  }

  /** True when WebGL runs on a software rasterizer (M15: those machines
   * default to the Low preset until the user chooses otherwise). */
  get softwareGL(): boolean {
    return this.renderer.isSoftwareGL;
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
   * Sync track-hazard meshes (M11 §4.4): hay bales, sand patches,
   * tumbleweeds and timed gates, pooled per kind from the HazardSystem's
   * stable-index render state. Gantry posts are drawn by the track group's
   * gantry mesh instead, so their pool entries are skipped.
   */
  syncHazards(state: readonly HazardRenderState[], frameDt: number): void {
    const counts = { bale: 0, sand: 0, tumbleweed: 0, gate: 0 };
    for (const h of state) {
      if (h.kind !== 'post') counts[h.kind]++;
    }
    this.weedSpin += frameDt * 7;

    this.pool(this.baleMeshes, counts.bale, () =>
      this.makeMesh(this.baleGeometry, this.baleMaterial),
    );
    this.pool(this.sandMeshes, counts.sand, () => {
      const mesh = this.makeMesh(this.sandGeometry, this.sandMaterial);
      mesh.rotation.x = -Math.PI / 2;
      return mesh;
    });
    this.pool(this.weedMeshes, counts.tumbleweed, () =>
      this.makeMesh(this.weedGeometry, this.weedMaterial),
    );
    this.pool(this.gateMeshes, counts.gate, () =>
      this.makeMesh(this.gateGeometry, this.gateClosedMaterial),
    );

    const idx = { bale: 0, sand: 0, tumbleweed: 0, gate: 0 };
    for (const h of state) {
      if (h.kind === 'post') continue;
      if (h.kind === 'bale') {
        const mesh = this.baleMeshes[idx.bale++]!;
        mesh.visible = true;
        mesh.scale.set(h.halfWidth, 1, h.halfWidth);
        mesh.position.set(h.x, h.y + 0.75, h.z);
      } else if (h.kind === 'sand') {
        const mesh = this.sandMeshes[idx.sand++]!;
        mesh.visible = true;
        // Flat patch: with Euler XYZ the plane is first spun by the track
        // heading (z) then flattened (x = -90 deg), which leaves local x
        // across the road and local y along it.
        mesh.rotation.set(-Math.PI / 2, 0, h.heading);
        mesh.scale.set(h.acrossU ?? 6, h.halfWidth * 2, 1);
        mesh.position.set(h.x, h.y + 0.04, h.z);
      } else if (h.kind === 'tumbleweed') {
        const mesh = this.weedMeshes[idx.tumbleweed++]!;
        mesh.visible = true;
        mesh.scale.setScalar(h.halfWidth);
        mesh.position.set(h.x, h.y, h.z);
        mesh.rotation.set(this.weedSpin, 0, this.weedSpin * 0.6);
      } else {
        const mesh = this.gateMeshes[idx.gate++]!;
        mesh.visible = true;
        // Barrier bar across the road: local x spans the road (rotation.y
        // = travel heading), y is the bar thickness, z the road direction.
        mesh.material = h.active ? this.gateClosedMaterial : this.gateOpenMaterial;
        mesh.scale.set(h.halfWidth * 2, 0.55, 0.35);
        mesh.rotation.set(0, h.heading, 0);
        mesh.position.set(h.x, h.y + 1.05, h.z);
      }
    }
  }

  /**
   * Sync all visuals and the camera for one rendered frame, then render.
   * Reads simulation state only; never mutates it. `telemetry` feeds the
   * F4 debug readout (M9) and may be null outside a race.
   */
  render(
    karts: readonly Kart[],
    player: Kart,
    alpha: number,
    frameDt: number,
    lookBack: boolean,
    telemetry: DebugTelemetry | null = null,
    finishPlaces: readonly (number | null)[] = [],
  ): void {
    this.clock += frameDt;
    // Respawn-invulnerability blink (M9): visible ~half the time at blinkHz.
    const blinkOn = Math.floor(this.clock * CONFIG.fall.blinkHz) % 2 === 0;
    const particleScale = this.renderer.quality.particleScale;

    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      const visual = this.visuals[i]!;
      const s = kart.renderState(alpha);
      // A kart waiting to respawn after a fall (§4.4) is hidden; a
      // blink-invulnerable kart (M9) flickers.
      const visible = !kart.respawning && (!kart.invulnerable || blinkOn);
      visual.model.group.visible = visible;
      visual.sparks.object.visible = visible;
      visual.model.group.position.set(s.x, s.y, s.z);
      // Body attitude (M9): ground pitch follows the driven surface, and a
      // falling kart tumbles. M11: the body also rolls with the road
      // banking (Kart.groundRoll). Spin-out adds two full turns on yaw
      // (4*pi wraps to 0, blending in and out seamlessly).
      const pitch = kart.falling ? kart.tumbleAngle : -kart.groundPitch;
      const roll = kart.falling ? kart.tumbleAngle * 0.6 : kart.groundRoll;
      visual.model.group.rotation.set(
        pitch,
        s.heading + (kart.spinning ? kart.spinPhase * Math.PI * 4 : 0),
        roll,
      );
      visual.model.setSteer(s.steerAngle);
      visual.model.spinWheels(kart.speed * frameDt);
      visual.sparks.update(frameDt, s, kart.drifting, kart.driftLevel);
      // Phase D particles: dust off-road, flames while boosting. A hidden
      // (respawning/invulnerable-blink) kart stops emitting; live
      // particles finish their short lives.
      visual.particles.update(
        frameDt,
        s,
        visible && kart.offRoad,
        visible && kart.boosting,
        kart.speed,
        particleScale,
      );
      visual.shield.visible = visible && kart.shielded;

      // Driver animation (M14): lean into the turn (a drift leans harder),
      // flail while falling or spun out, bounce once on touchdown, and
      // celebrate (1st-3rd) or droop (4th+) after finishing.
      const landing = visual.prevFalling && !kart.falling ? 1 : 0;
      visual.prevFalling = kart.falling;
      const lean = kart.drifting
        ? clamp(kart.driftDirection * 0.85 + s.steerAngle * 0.3, -1, 1)
        : s.steerAngle * 0.7;
      visual.model.updateDriver(frameDt, {
        lean,
        lookBack: kart === player && lookBack,
        flailing: kart.falling || kart.spinning,
        landing,
        finishPlace: finishPlaces[i] ?? null,
      });

      // Rescue beam (M9): a soft light column at the respawn point while
      // the kart is frozen in the fade/placement beat.
      const target = kart.respawnTarget;
      visual.beam.visible = target !== null;
      if (target) {
        visual.beam.position.set(target.x, target.y + 12, target.z);
        visual.beam.rotation.y += frameDt * 2;
      }
    }

    // Full-screen fade across the player's rescue beat (M9): dark in fast,
    // hold, dark out fast. Suppressed entirely once the race's DOM is
    // retired (M16) so a quit mid-rescue cannot leave the screen dark.
    this.fadeEl.style.opacity =
      this.raceDomVisible && player.respawning ? this.fadeAmount(player).toFixed(3) : '0';

    const s = player.renderState(alpha);
    this.renderer.updateShadowTarget(s.x, s.z);
    this.renderer.updateFollowLight(s.x, s.y, s.z, s.heading);
    this.chaseCamera.update(frameDt, s, lookBack, player.falling);

    // FOV widens slightly during a boost (PLAN.md §4.9), and the Phase D
    // radial blur ramps with the same ease so the two read as one effect.
    const targetFov = player.boosting
      ? CONFIG.renderer.fovDeg * CONFIG.camera.boostFovMul
      : CONFIG.renderer.fovDeg;
    const camera = this.renderer.camera;
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-8 * frameDt));
    camera.updateProjectionMatrix();
    this.boostBlur += ((player.boosting ? 1 : 0) - this.boostBlur) * (1 - Math.exp(-8 * frameDt));
    this.renderer.setBoostBlur(this.boostBlur);

    // M13: the sky follows the camera, and the track's animate hook runs
    // flora sway, landmark movers and neon-board scroll/blink.
    this.sky?.update(camera, this.clock, frameDt);
    const animate = this.trackGroup?.userData.animate as
      ((elapsed: number, dt: number) => void) | undefined;
    animate?.(this.clock, frameDt);

    this.renderer.tickPerformance(frameDt);
    this.debug?.update(karts, player, telemetry);
    this.updateLabels(karts, player);
    this.ambientSand?.update(frameDt, camera);
    this.renderer.render(frameDt);
  }

  /**
   * Project short name labels above nearby AI karts (M14): a DOM element
   * per kart, shown while within LABEL_RANGE of the player, on screen and
   * in front of the camera, fading out with distance. Called after the
   * chase camera update so labels track the rendered view. M16: while
   * the race DOM is retired (results, menus), labels stay hidden even
   * though rendering continues behind the overlay.
   */
  private updateLabels(karts: readonly Kart[], player: Kart): void {
    if (!this.raceDomVisible) return;
    const camera = this.renderer.camera;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      const label = this.visuals[i]!.label;
      let show =
        kart !== player &&
        !kart.respawning &&
        this.visuals[i]!.model.group.visible &&
        Math.hypot(kart.x - player.x, kart.z - player.z) < LABEL_RANGE;
      if (show) {
        this.labelVec.set(kart.x, kart.y + 2.4, kart.z).project(camera);
        show =
          this.labelVec.z < 1 && Math.abs(this.labelVec.x) < 1 && Math.abs(this.labelVec.y) < 1;
        if (show) {
          label.style.left = `${((this.labelVec.x * 0.5 + 0.5) * width).toFixed(1)}px`;
          label.style.top = `${((-this.labelVec.y * 0.5 + 0.5) * height).toFixed(1)}px`;
          label.style.opacity = (
            1 -
            Math.hypot(kart.x - player.x, kart.z - player.z) / LABEL_RANGE
          ).toFixed(2);
        }
      }
      label.style.display = show ? 'block' : 'none';
    }
  }

  dispose(): void {
    this.disposeTrackVisuals();
    for (const visual of this.visuals) {
      visual.sparks.dispose();
      visual.particles.dispose();
    }
    for (const mesh of [
      ...this.boxMeshes,
      ...this.slickMeshes,
      ...this.projectileMeshes,
      ...this.baleMeshes,
      ...this.sandMeshes,
      ...this.weedMeshes,
      ...this.gateMeshes,
    ]) {
      this.renderer.scene.remove(mesh);
    }
    this.boxGeometry.dispose();
    this.slickGeometry.dispose();
    this.orbGeometry.dispose();
    this.shieldGeometry.dispose();
    this.beamGeometry.dispose();
    this.baleGeometry.dispose();
    this.sandGeometry.dispose();
    this.weedGeometry.dispose();
    this.gateGeometry.dispose();
    this.boxMaterial.dispose();
    this.slickMaterial.dispose();
    this.bouncerMaterial.dispose();
    this.seekerMaterial.dispose();
    this.shieldMaterial.dispose();
    this.beamMaterial.dispose();
    this.baleMaterial.dispose();
    this.sandMaterial.dispose();
    this.weedMaterial.dispose();
    this.gateClosedMaterial.dispose();
    this.gateOpenMaterial.dispose();
    this.fadeEl.remove();
    this.debug?.dispose();
    this.renderer.dispose();
  }

  /**
   * Fade opacity for the player's rescue window (M9): 0 -> 1 over the first
   * 35%, 1 through the middle, 1 -> 0 over the last 35%.
   */
  private fadeAmount(player: Kart): number {
    const window = Math.max(CONFIG.fall.totalSec - CONFIG.fall.rescueSec, 0.01);
    const p = 1 - player.respawnRemaining / window; // 0 -> 1 across the beat
    if (p < 0.35) return p / 0.35;
    if (p > 0.65) return (1 - p) / 0.35;
    return 1;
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
