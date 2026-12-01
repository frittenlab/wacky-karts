import * as THREE from 'three';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import type { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import type { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CONFIG, trackLookFor } from '../config';
import { FpsMonitor } from '../core/perf';
import type { AssetLibrary } from './assets';
import type { GraphicsSettings } from './graphicsSettings';
import { qualityPreset } from './graphicsSettings';
import type { TrackTheme } from '../track/TrackDef';

/**
 * Owns the WebGL renderer, scene, camera, the shadow-casting sun and the
 * M15 post-processing pipeline. Track and kart meshes are added by the
 * game; this class stays generic.
 *
 * Quality: applyQuality() installs a CONFIG.graphics preset (shadow map
 * size, post-processing on/off, SSAO, DPR cap). setTheme() additionally
 * swaps the environment map and bloom strength per track.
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
  private pixelRatioCap: number = CONFIG.renderer.maxPixelRatio;
  private shadowMapSize: number = CONFIG.renderer.shadowMapSize;

  private assets: AssetLibrary | null = null;
  private settings: GraphicsSettings | null = null;
  private theme: TrackTheme | null = null;
  /**
   * Bloom parameters of the current track look (M16); the default entry
   * applies until setTheme() installs a track-specific one.
   */
  private bloom: { strength: number; threshold: number };
  /** Light-space basis + shadow-map texel size for M-24 texel snapping. */
  private readonly sunBasis = {
    dir: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    texel: 1,
  };
  /** Scratch vectors for updateShadowTarget (no per-frame allocation). */
  private readonly snapTarget = new THREE.Vector3();
  /**
   * Live bloom pass (M16): setTheme retunes strength/threshold per track
   * without rebuilding the whole post-processing pipeline.
   */
  private bloomPass: UnrealBloomPass | null = null;
  private composer: EffectComposer | null = null;
  private fxaaPass: ShaderPass | null = null;
  /** M15 Phase D: Dune heat haze + boost radial blur (after OutputPass). */
  private hazePass: ShaderPass | null = null;
  private blurPass: ShaderPass | null = null;
  /** Elapsed seconds for the haze animation (advanced in render()). */
  private hazeTime = 0;
  /** True when WebGL runs on a software rasterizer (see constructor). */
  private readonly softwareGL: boolean = false;
  /**
   * Generation counter for async pipeline rebuilds (M18 M-25): a rebuild
   * that loses a race against a newer call (quality flip while the
   * post-processing chunk is still loading) aborts silently.
   */
  private pipelineGen = 0;

  constructor(container: HTMLElement, assets: AssetLibrary | null = null) {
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
    // M15: filmic tone mapping for the PBR look; the composer's OutputPass
    // applies the same mapping when post-processing is enabled.
    this.webgl.toneMapping = THREE.ACESFilmicToneMapping;
    // M16 colour pipeline: explicit sRGB output. Materials render linear
    // HDR into the composer's targets (three only tone-maps/encodes when
    // drawing to the canvas), and the OutputPass converts exactly once.
    this.webgl.outputColorSpace = THREE.SRGBColorSpace;
    const look = trackLookFor(undefined);
    this.webgl.toneMappingExposure = look.exposure;
    this.bloom = { strength: look.bloomStrength, threshold: look.bloomThreshold };
    this.updateSunBasis();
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

    // Software rasterizers (SwiftShader in headless tests, llvmpipe on
    // Linux VMs) run the medium/high presets at slideshow rates; callers
    // use this to default such machines to Low. A saved choice always
    // wins over the detected default.
    const gl = this.webgl.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const glRenderer = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    this.softwareGL = /swiftshader|software|llvmpipe|basic render/i.test(glRenderer);

    if (assets) this.attachAssets(assets);

    window.addEventListener('resize', this.onResize);
  }

  /** Provide the asset bundle (binds the WebGL context for KTX2/PMREM). */
  attachAssets(assets: AssetLibrary): void {
    this.assets = assets;
    assets.bind(this.webgl);
  }

  /** The active quality preset numbers (particles etc. read these). */
  get quality() {
    return qualityPreset(this.settings ?? { quality: CONFIG.graphics.defaultQuality });
  }

  /** True when the WebGL context is a software rasterizer. */
  get isSoftwareGL(): boolean {
    return this.softwareGL;
  }

  /**
   * Install a graphics preset (M15). Safe to call repeatedly; swaps the
   * post-processing pipeline and the shadow map when the preset changes.
   */
  applyQuality(settings: GraphicsSettings): void {
    this.settings = settings;
    const preset = qualityPreset(settings);

    if (preset.shadowMapSize !== this.shadowMapSize) {
      this.shadowMapSize = preset.shadowMapSize;
      // Resizing an existing shadow map is not supported; force a new one.
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
      this.sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
      this.updateSunBasis();
    }

    const newCap = Math.min(window.devicePixelRatio, preset.maxPixelRatio);
    this.pixelRatioCap = preset.maxPixelRatio;
    if (this.pixelRatio > newCap) {
      this.pixelRatio = Math.max(CONFIG.performance.minDpr, newCap);
      this.webgl.setPixelRatio(this.pixelRatio);
    }

    this.assets?.setAnisotropy(preset.anisotropy);
    void this.buildPipeline();
  }

  /**
   * (Re)build the EffectComposer chain. Called on quality changes and
   * theme changes (bloom strength differs between day and night tracks).
   * With post-processing off (Low) the composer is removed entirely.
   *
   * M18 M-25: the post-processing modules (EffectComposer, the passes,
   * FXAAShader, ./postFx) arrive via dynamic import so they stay out of
   * the boot bundle - the method is therefore async and callers fire it
   * and forget; the dispose above still happens synchronously, so a
   * switch to Low kills post-FX immediately. M18 M-22: a preset with
   * msaa > 0 renders into a multisampled HDR target and skips FXAA -
   * MSAA and FXAA never run together (High gets true MSAA, Medium keeps
   * the cheap FXAA over a plain target).
   */
  private async buildPipeline(): Promise<void> {
    const gen = ++this.pipelineGen;
    this.composer?.dispose();
    this.composer = null;
    this.fxaaPass = null;
    this.hazePass = null;
    this.blurPass = null;
    this.bloomPass = null;
    const preset = this.quality;
    if (!preset.postFx) return;

    const [{ EffectComposer }, { RenderPass }, { OutputPass }, postFx] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
      import('./postFx'),
    ]);
    const { createHeatHazePass, createRadialBlurPass } = postFx;
    if (gen !== this.pipelineGen) return;

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    // The composer's default HalfFloat target, optionally multisampled.
    const target = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: preset.msaa,
    });
    const composer = new EffectComposer(this.webgl, target);
    composer.setPixelRatio(this.pixelRatio);
    composer.setSize(width, height);
    composer.addPass(new RenderPass(this.scene, this.camera));

    if (preset.ssao) {
      const { GTAOPass } = await import('three/addons/postprocessing/GTAOPass.js');
      if (gen !== this.pipelineGen) return;
      const gtao = new GTAOPass(this.scene, this.camera, width, height);
      gtao.updateGtaoMaterial({ radius: CONFIG.graphics.ssaoRadius });
      composer.addPass(gtao);
    }

    if (preset.bloom) {
      const { UnrealBloomPass } = await import('three/addons/postprocessing/UnrealBloomPass.js');
      if (gen !== this.pipelineGen) return;
      // M16: strength and threshold come from the current track look;
      // the threshold sits at/above 1.0 on night tracks so only true
      // HDR emissives (neon edges, signs) bloom, not lit surfaces.
      const bloom = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        this.bloom.strength,
        0.4,
        this.bloom.threshold,
      );
      this.bloomPass = bloom;
      composer.addPass(bloom);
    }

    composer.addPass(new OutputPass());

    // Phase D per-track/boost effects run on the tone-mapped LDR image.
    if (this.theme?.heatHaze) {
      const haze = createHeatHazePass();
      this.hazePass = haze;
      composer.addPass(haze);
    }
    const blur = createRadialBlurPass();
    blur.enabled = false; // woken by setBoostBlur while the player boosts
    this.blurPass = blur;
    composer.addPass(blur);

    // FXAA runs on the final LDR image, so it goes after the OutputPass.
    // Skipped on MSAA presets (M-22 above).
    if (!preset.msaa) {
      const [{ ShaderPass }, { FXAAShader }] = await Promise.all([
        import('three/addons/postprocessing/ShaderPass.js'),
        import('three/addons/shaders/FXAAShader.js'),
      ]);
      if (gen !== this.pipelineGen) return;
      const fxaa = new ShaderPass(FXAAShader);
      this.refreshFxaaResolution(fxaa, width, height);
      this.fxaaPass = fxaa;
      composer.addPass(fxaa);
    }

    this.composer = composer;
  }

  private refreshFxaaResolution(fxaa: ShaderPass, width: number, height: number): void {
    const pr = this.webgl.getPixelRatio();
    fxaa.material.uniforms['resolution']!.value.set(1 / (width * pr), 1 / (height * pr));
  }

  /**
   * Apply a track theme: sky/fog colors, the day/night light rig and the
   * M15 HDRI environment (when the asset bundle is available).
   */
  setTheme(theme: TrackTheme, trackId?: string): void {
    this.theme = theme;
    this.scene.background = new THREE.Color(theme.skyColor);

    // M16 per-track colour grading: exposure and bloom follow the track,
    // not just the day/night split. The bloom pass persists across track
    // loads, so retune the live instance too (pipeline rebuilds only on
    // quality/resize changes).
    const look = trackLookFor(trackId);
    this.webgl.toneMappingExposure = look.exposure;
    this.bloom = { strength: look.bloomStrength, threshold: look.bloomThreshold };
    if (this.bloomPass) {
      this.bloomPass.strength = look.bloomStrength;
      this.bloomPass.threshold = look.bloomThreshold;
    }
    // Exponential fog (M15): density calibrated so the factor reaches ~95%
    // at the theme's fogFar, keeping the tuned per-track visibility range
    // while the falloff rolls off naturally into the horizon.
    this.scene.fog = new THREE.FogExp2(
      theme.skyColor,
      CONFIG.graphics.fogVisibility / theme.fogFar,
    );

    const env = (trackId ? this.assets?.environment(trackId) : null) ?? null;
    this.scene.environment = env;
    // The environment already contributes ambient light; dial the flat
    // fill lights back so the sum stays close to the tuned M13 look.
    // M16 surface look: a track carrying one (Neon Skyway) overrides the
    // environment intensity - the HDRI was lifting the dark asphalt.
    if (env) {
      this.scene.environmentIntensity =
        look.surface?.envMapIntensity ??
        (theme.night
          ? CONFIG.graphics.environmentIntensity.night
          : CONFIG.graphics.environmentIntensity.day);
    } else {
      this.scene.environmentIntensity = 1;
    }

    if (theme.night) {
      this.sun.intensity = 0.3;
      this.sun.color.set(0x8899ff);
      this.hemi.intensity = env ? 0.2 : 0.3;
      this.hemi.color.set(0x334466);
      this.ambient.intensity = env ? 0.35 : 0.55;
      this.ambient.color.set(0x8090c0);
      // M9: a soft accent-coloured light travels with the player so the
      // road ahead stays readable on night tracks. M16 surface look: a
      // track carrying one can dim it (Neon's was washing the road).
      this.followLight.color.set(theme.accentColor);
      this.followLight.intensity =
        look.surface?.followLightIntensity ?? CONFIG.renderer.followLightIntensity;
      this.followLight.visible = true;
    } else {
      this.sun.intensity = 1.4;
      this.sun.color.set(0xfff4e0);
      this.hemi.intensity = env ? 0.4 : 0.55;
      this.hemi.color.set(0xdff0ff);
      this.ambient.intensity = env ? 0.15 : 0.25;
      this.ambient.color.set(0xffffff);
      this.followLight.visible = false;
    }

    // Bloom strength and the Phase D haze pass both follow the theme;
    // track loads are rare, so just rebuild the chain.
    if (this.quality.postFx) void this.buildPipeline();
  }

  /**
   * Boost radial blur (M15 Phase D): `strength` is 0-1 (the race view
   * ramps it with the player's boost state); 0 disables the pass. No-op
   * without post-processing (Low preset).
   */
  setBoostBlur(strength: number): void {
    if (!this.blurPass) return;
    const clamped = Math.max(0, Math.min(1, strength));
    this.blurPass.uniforms['strength']!.value = clamped * CONFIG.graphics.boostBlur.maxStrength;
    this.blurPass.enabled = clamped > 0.003;
  }

  /**
   * Move the night player light behind/above the given kart position
   * (M9 readability). M20 glare fix: the light trails `followLightBack`
   * units behind the kart along its heading - straight above the kart,
   * its specular hotspot on the road landed dead centre in the driver's
   * view; behind the kart it falls under the chase camera.
   */
  updateFollowLight(x: number, y: number, z: number, heading: number): void {
    const back = CONFIG.renderer.followLightBack;
    this.followLight.position.set(
      x - Math.sin(heading) * back,
      y + CONFIG.renderer.followLightHeight,
      z - Math.cos(heading) * back,
    );
  }

  /**
   * Dev-only glare-test hook (tests/e2e/glare.spec.ts): read the final
   * framebuffer's pixels. Must run in the same task as the render() it
   * inspects - the drawing buffer is cleared on compositing because the
   * renderer does not use preserveDrawingBuffer. Rows are bottom-up
   * (WebGL origin), RGBA, one byte per channel.
   */
  readFramePixels(): { width: number; height: number; rgba: Uint8Array } {
    const gl = this.webgl.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const rgba = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return { width, height, rgba };
  }

  add(object: THREE.Object3D): void {
    this.scene.add(object);
  }

  remove(object: THREE.Object3D): void {
    this.scene.remove(object);
  }

  /**
   * Cache the light-space basis and shadow-map texel size used by
   * updateShadowTarget (REVIEW M-24). The sun offset is constant, so the
   * basis only changes with the shadow map size (quality presets).
   */
  private updateSunBasis(): void {
    const o = CONFIG.renderer.sunOffset;
    const dir = new THREE.Vector3(o.x, o.y, o.z).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
    // Guard a near-vertical sun (no tuned track has one).
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    else right.normalize();
    const up = new THREE.Vector3().crossVectors(dir, right).normalize();
    this.sunBasis.dir.copy(dir);
    this.sunBasis.right.copy(right);
    this.sunBasis.up.copy(up);
    this.sunBasis.texel = (CONFIG.renderer.shadowArea * 2) / this.shadowMapSize;
  }

  /**
   * Keep the shadow box centered on the player, snapped to whole
   * shadow-map texels in light space (REVIEW M-24): quantising the two
   * ortho-camera axes stops shadow edges from shimmering while the box
   * follows the kart. The component along the light direction is kept
   * exact so the near/far window does not drift.
   */
  updateShadowTarget(x: number, z: number): void {
    const b = this.sunBasis;
    const p = this.snapTarget.set(x, 0, z);
    const along = p.dot(b.dir);
    const a = Math.round(p.dot(b.right) / b.texel) * b.texel;
    const c = Math.round(p.dot(b.up) / b.texel) * b.texel;
    p.set(0, 0, 0)
      .addScaledVector(b.right, a)
      .addScaledVector(b.up, c)
      .addScaledVector(b.dir, along);
    const o = CONFIG.renderer.sunOffset;
    this.sun.position.set(p.x + o.x, p.y + o.y, p.z + o.z);
    this.sun.target.position.copy(p);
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
    const next = this.perf.recommendedDpr(this.pixelRatio, this.pixelRatioCap);
    if (next !== this.pixelRatio) {
      this.pixelRatio = next;
      this.webgl.setPixelRatio(next);
      this.composer?.setPixelRatio(next);
      if (this.fxaaPass) {
        this.refreshFxaaResolution(
          this.fxaaPass,
          Math.max(this.container.clientWidth, 1),
          Math.max(this.container.clientHeight, 1),
        );
      }
    }
  }

  render(frameDt = 0): void {
    if (this.composer) {
      if (this.hazePass) {
        this.hazeTime += frameDt;
        this.hazePass.uniforms['time']!.value = this.hazeTime;
      }
      this.composer.render();
    } else {
      this.webgl.render(this.scene, this.camera);
    }
  }

  resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
    this.webgl.setSize(width, height);
    if (this.composer) {
      this.composer.setSize(width, height);
      if (this.fxaaPass) this.refreshFxaaResolution(this.fxaaPass, width, height);
    }
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.composer?.dispose();
    this.composer = null;
    this.webgl.dispose();
    this.webgl.domElement.remove();
  }
}
