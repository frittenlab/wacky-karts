import * as THREE from 'three';
import { CONFIG } from '../config';
import { FpsMonitor } from '../core/perf';
import type { TrackTheme } from '../track/TrackDef';

/**
 * Owns the WebGL renderer, scene, camera and the shadow-casting sun.
 * Track and kart meshes are added by the game; this class stays generic.
 */
export class Renderer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly webgl: THREE.WebGLRenderer;
  private readonly container: HTMLElement;
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly ambient: THREE.AmbientLight;
  /** Player-following point light, enabled on night tracks (M9). */
  private readonly followLight: THREE.PointLight;
  private readonly onResize = (): void => this.resize();
  /** Frame-time monitor backing the FPS readout + adaptive resolution. */
  private readonly perf = new FpsMonitor();
  private pixelRatio: number;

  constructor(container: HTMLElement) {
    this.container = container;
    this.webgl = new THREE.WebGLRenderer({ antialias: true });
    // Adaptive resolution (M8): starts at the device's ratio (capped) and
    // steps down/up with sustained frame-time trends; see core/perf.ts.
    this.pixelRatio = Math.min(window.devicePixelRatio, CONFIG.renderer.maxPixelRatio);
    this.webgl.setPixelRatio(this.pixelRatio);
    this.webgl.setSize(container.clientWidth, container.clientHeight);
    this.webgl.shadowMap.enabled = true;
    // PCFSoftShadowMap was removed in three 0.187; PCFShadowMap is the
    // supported soft filter (and the cheaper one of the two).
    this.webgl.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.webgl.domElement);

    this.scene.background = new THREE.Color(CONFIG.renderer.clearColor);

    this.hemi = new THREE.HemisphereLight(0xdff0ff, 0x50603c, 0.55);
    this.scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.25);
    this.scene.add(this.ambient);

    this.camera = new THREE.PerspectiveCamera(
      CONFIG.renderer.fovDeg,
      container.clientWidth / Math.max(container.clientHeight, 1),
      CONFIG.renderer.near,
      CONFIG.renderer.far,
    );

    this.sun = new THREE.DirectionalLight(0xfff4e0, 1.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(CONFIG.renderer.shadowMapSize, CONFIG.renderer.shadowMapSize);
    const area = CONFIG.renderer.shadowArea;
    this.sun.shadow.camera.left = -area;
    this.sun.shadow.camera.right = area;
    this.sun.shadow.camera.top = area;
    this.sun.shadow.camera.bottom = -area;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 220;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.followLight = new THREE.PointLight(
      0xffffff,
      0,
      CONFIG.renderer.followLightDistance,
      CONFIG.renderer.followLightDecay,
    );
    this.followLight.visible = false;
    this.scene.add(this.followLight);

    window.addEventListener('resize', this.onResize);
  }

  /** Apply a track theme: sky/fog colors and the day/night light rig. */
  setTheme(theme: TrackTheme): void {
    this.scene.background = new THREE.Color(theme.skyColor);
    this.scene.fog = new THREE.Fog(theme.skyColor, theme.fogNear, theme.fogFar);
    if (theme.night) {
      this.sun.intensity = 0.3;
      this.sun.color.set(0x8899ff);
      this.hemi.intensity = 0.3;
      this.hemi.color.set(0x334466);
      this.ambient.intensity = 0.55;
      this.ambient.color.set(0x8090c0);
      // M9: a soft accent-coloured light travels with the player so the
      // road ahead stays readable on night tracks.
      this.followLight.color.set(theme.accentColor);
      this.followLight.intensity = CONFIG.renderer.followLightIntensity;
      this.followLight.visible = true;
    } else {
      this.sun.intensity = 1.4;
      this.sun.color.set(0xfff4e0);
      this.hemi.intensity = 0.55;
      this.hemi.color.set(0xdff0ff);
      this.ambient.intensity = 0.25;
      this.ambient.color.set(0xffffff);
      this.followLight.visible = false;
    }
  }

  /** Move the night player light above the given position (M9). */
  updateFollowLight(x: number, y: number, z: number): void {
    this.followLight.position.set(x, y + CONFIG.renderer.followLightHeight, z);
  }

  add(object: THREE.Object3D): void {
    this.scene.add(object);
  }

  remove(object: THREE.Object3D): void {
    this.scene.remove(object);
  }

  /** Keep the shadow box centered on the player. */
  updateShadowTarget(x: number, z: number): void {
    const o = CONFIG.renderer.sunOffset;
    this.sun.position.set(x + o.x, o.y, z + o.z);
    this.sun.target.position.set(x, 0, z);
    this.sun.target.updateMatrixWorld();
  }

  /**
   * Direction the sun light shines from, as a unit vector (M13). The
   * visible sun/moon disc in render/sky.ts is placed along this exact
   * direction so the sky always matches the shadows.
   */
  sunLightDirection(): THREE.Vector3 {
    const o = CONFIG.renderer.sunOffset;
    return new THREE.Vector3(o.x, o.y, o.z).normalize();
  }

  /** Smoothed frames per second over the monitor window (M8). */
  get fps(): number {
    return this.perf.fps;
  }

  /**
   * Feed one rendered frame to the performance monitor and apply a new
   * device pixel ratio when a sustained trend warrants it (M8).
   */
  tickPerformance(frameDt: number): void {
    this.perf.push(frameDt);
    const next = this.perf.recommendedDpr(
      this.pixelRatio,
      Math.min(window.devicePixelRatio, CONFIG.renderer.maxPixelRatio),
    );
    if (next !== this.pixelRatio) {
      this.pixelRatio = next;
      this.webgl.setPixelRatio(next);
    }
  }

  render(): void {
    this.webgl.render(this.scene, this.camera);
  }

  resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
    this.webgl.setSize(width, height);
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.webgl.dispose();
    this.webgl.domElement.remove();
  }
}
