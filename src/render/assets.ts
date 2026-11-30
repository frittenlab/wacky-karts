/**
 * Runtime asset library (PLAN.md §7 M15): loads the committed bundle
 * under public/media/ (built by scripts/process-assets.mjs, recorded in
 * ASSETS.md) and hands out clones to the render layer.
 *
 * Design rules:
 * - Nothing is ever fetched from outside the origin: the meshopt decoder
 *   is bundled from the meshoptimizer npm package and the Basis
 *   transcoder resolves to Vite-emitted same-origin assets (M18 M-6;
 *   three's KTX2Loader built-in URLs - no vendored public/ copy).
 * - The whole bundle is optional. `preload()` probes a generated
 *   manifest.json; when it is missing (or any subsystem fails) the
 *   getters return null and callers keep the procedural graphics. The
 *   game must stay fully playable that way (M15 gate).
 * - Loading happens once at boot, in the background, so the title screen
 *   appears immediately. `ready` flips synchronously afterwards; track
 *   builds read it and never await. Exception (M18 I-4): HDRI
 *   environments load per track on select (loadEnvironment) and only
 *   the selected track's env stays resident.
 * - Templates (glTF scenes, PMREM env maps, KTX2 textures) are shared.
 *   Consumers receive clones and must mark them `userData.sharedGeometry`
 *   / `userData.sharedMaterial` if a disposer would otherwise traverse
 *   them (see raceView.disposeTrackVisuals).
 */

import * as THREE from 'three';
import { clone as cloneForAnimation } from 'three/addons/utils/SkeletonUtils.js';
import { CONFIG } from '../config';
import { log } from '../core/log';

/** One PBR surface set (albedo/normal/roughness), KTX2-compressed. */
export interface SurfaceTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

/**
 * Colour-space tagging for a loaded PBR surface set (M16 colour
 * pipeline): the albedo map is sRGB colour data; normal and roughness
 * maps are data and must stay linear (NoColorSpace). Extracted as a
 * function so tests can pin the contract.
 */
export function tagSurfaceSetColorSpaces(set: SurfaceTextureSet): void {
  set.map.colorSpace = THREE.SRGBColorSpace;
  set.normalMap.colorSpace = THREE.NoColorSpace;
  set.roughnessMap.colorSpace = THREE.NoColorSpace;
}

/** A glTF template plus its (shareable) animation clips. */
export interface ModelAsset {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
}

/** Subset of the generated manifest (scripts/process-assets.mjs). */
interface AssetManifest {
  version: number;
  models: {
    characters: string[];
    karts: string[];
    scenery: Record<string, string[]>;
  };
}

export class AssetLibrary {
  private webgl: THREE.WebGLRenderer | null = null;
  private manifest: AssetManifest | null = null;
  private readonly envByTrack = new Map<string, THREE.Texture>();
  private readonly models = new Map<string, ModelAsset>();
  private readonly textureSets = new Map<string, SurfaceTextureSet>();
  private loadPromise: Promise<void> | null = null;

  /** True once the manifest was fetched and subsystems attempted. */
  get ready(): boolean {
    return this.manifest !== null;
  }

  /** Number of usable model templates (0 = procedural characters/karts). */
  get modelCount(): number {
    return this.models.size;
  }

  /**
   * Provide the WebGL context. Needed before preload() for KTX2 format
   * detection and PMREM env generation; called by the Renderer.
   */
  bind(webgl: THREE.WebGLRenderer): void {
    this.webgl = webgl;
  }

  /**
   * Probe + load the bundle. Idempotent; resolves even when the bundle is
   * missing (the game then runs on procedural graphics).
   */
  preload(): Promise<void> {
    this.loadPromise ??= this.run();
    return this.loadPromise;
  }

  private async run(): Promise<void> {
    const base = CONFIG.assets.basePath;
    try {
      const res = await fetch(`${base}/manifest.json`);
      if (!res.ok) throw new Error(`manifest.json -> HTTP ${res.status}`);
      this.manifest = (await res.json()) as AssetManifest;
    } catch (err) {
      log('[assets] bundle unavailable, staying procedural:', err);
      return;
    }
    await Promise.all([
      this.loadModels().catch((err) => this.report('models', err)),
      this.loadTextures().catch((err) => this.report('textures', err)),
    ]);
    // M18 I-4: HDRI environments are NOT loaded here - each track's
    // env loads on track select (loadEnvironment), so first load
    // transfers one 1K .hdr instead of three 2K ones.
    log(`[assets] ready: ${this.models.size} models, ` + `${this.textureSets.size} texture sets`);
  }

  private report(subsystem: string, err: unknown): void {
    log(`[assets] ${subsystem} failed, falling back for those:`, err);
  }

  // --- Models ---------------------------------------------------------------

  private async loadModels(): Promise<void> {
    if (!this.manifest) return;
    // M18 M-25: the loaders (and the meshopt decoder from the
    // meshoptimizer npm package, bundled by Vite - no CDN or /public
    // file involved) arrive via dynamic import so they stay out of the
    // boot bundle.
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('meshoptimizer/decoder'),
    ]);
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const jobs: Promise<void>[] = [];
    const add = (key: string, url: string) => {
      jobs.push(
        loader
          .loadAsync(url)
          .then((gltf) => {
            // M18 I-5: the skinned drivers skip shadow casting - the
            // kart body's shadow is enough, and a casting skinned mesh
            // is redrawn into every shadow pass.
            const isCharacter = key.startsWith('characters/');
            gltf.scene.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                obj.castShadow = !isCharacter;
                obj.receiveShadow = true;
              }
            });
            this.models.set(key, { scene: gltf.scene, animations: gltf.animations });
          })
          .catch((err) => {
            log(`[assets] model ${key} failed, skipping:`, err);
          }),
      );
    };
    for (const id of this.manifest.models.characters) {
      add(`characters/${id}`, `${CONFIG.assets.basePath}/models/characters/${id}.glb`);
    }
    for (const id of this.manifest.models.karts) {
      add(`karts/${id}`, `${CONFIG.assets.basePath}/models/karts/${id}.glb`);
    }
    for (const [theme, names] of Object.entries(this.manifest.models.scenery)) {
      for (const name of names) {
        add(
          `scenery/${theme}/${name}`,
          `${CONFIG.assets.basePath}/models/scenery/${theme}/${name}.glb`,
        );
      }
    }
    await Promise.all(jobs);
  }

  private clone(key: string): ModelAsset | null {
    const template = this.models.get(key);
    if (!template) return null;
    // SkeletonUtils.clone also handles skinned meshes and keeps node
    // names, so animation clips rebind to the clone by name.
    const scene = cloneForAnimation(template.scene);
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        // Geometry and materials stay shared with the template.
        obj.userData.sharedGeometry = true;
        obj.userData.sharedMaterial = true;
      }
    });
    return { scene, animations: template.animations };
  }

  /** Driver model by character id (volt, pepper, ...), or null. */
  cloneCharacter(id: string): ModelAsset | null {
    return this.clone(`characters/${id}`);
  }

  /** Kart body by chassis id (classic, dart, bruiser, drifter), or null. */
  cloneKart(id: string): ModelAsset | null {
    return this.clone(`karts/${id}`);
  }

  /** Scenery prop by theme directory + file stem, or null. */
  cloneScenery(theme: string, name: string): ModelAsset | null {
    return this.clone(`scenery/${theme}/${name}`);
  }

  // --- Surface textures -----------------------------------------------------

  private async loadTextures(): Promise<void> {
    if (!this.webgl || !this.manifest) return;
    // M18 M-25: dynamic import (boot-bundle split, see loadModels). The
    // Basis transcoder the KTX2Loader fetches resolves to Vite-emitted
    // same-origin assets (M-6).
    const { KTX2Loader } = await import('three/addons/loaders/KTX2Loader.js');
    const base = CONFIG.assets.basePath;
    const loader = new KTX2Loader().detectSupport(this.webgl);
    try {
      const jobs = CONFIG.assets.textureSets.map(async (name) => {
        const [map, normalMap, roughnessMap] = await Promise.all([
          loader.loadAsync(`${base}/textures/${name}-color.ktx2`),
          loader.loadAsync(`${base}/textures/${name}-normal.ktx2`),
          loader.loadAsync(`${base}/textures/${name}-roughness.ktx2`),
        ]);
        const set: SurfaceTextureSet = { map, normalMap, roughnessMap };
        tagSurfaceSetColorSpaces(set);
        for (const tex of [map, normalMap, roughnessMap]) {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
        }
        this.textureSets.set(name, set);
      });
      await Promise.all(jobs);
    } finally {
      loader.dispose();
    }
  }

  /** PBR surface set by name (asphalt, grass, ...), or null. */
  textureSet(name: string): SurfaceTextureSet | null {
    return this.textureSets.get(name) ?? null;
  }

  /** Update anisotropic filtering after a quality change. */
  setAnisotropy(anisotropy: number): void {
    for (const set of this.textureSets.values()) {
      for (const tex of [set.map, set.normalMap, set.roughnessMap]) {
        tex.anisotropy = anisotropy;
        tex.needsUpdate = true;
      }
    }
  }

  // --- Environments ---------------------------------------------------------

  /** In-flight per-track environment loads (dedupes concurrent callers). */
  private readonly envLoads = new Map<string, Promise<THREE.Texture | null>>();

  /**
   * Load and PMREM-process one track's HDRI on demand (M18 I-4): the
   * caller is track select. At most one environment stays resident -
   * the other tracks' are disposed - and the RGBELoader arrives via
   * dynamic import (M18 M-25) so it is absent from the boot bundle.
   * Resolves to null (never rejects) when the bundle or WebGL is
   * unavailable; callers keep the procedural lighting.
   */
  loadEnvironment(trackId: string): Promise<THREE.Texture | null> {
    const cached = this.envByTrack.get(trackId);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.envLoads.get(trackId);
    if (inFlight) return inFlight;
    const file = CONFIG.assets.hdriByTrack[trackId as keyof typeof CONFIG.assets.hdriByTrack];
    if (!file) return Promise.resolve(null);
    const load = (async () => {
      if (!this.webgl) return null;
      const { RGBELoader } = await import('three/addons/loaders/RGBELoader.js');
      const equirect = await new RGBELoader().loadAsync(`${CONFIG.assets.basePath}/${file}`);
      const pmrem = new THREE.PMREMGenerator(this.webgl);
      try {
        const env = pmrem.fromEquirectangular(equirect).texture;
        equirect.dispose();
        for (const [id, tex] of this.envByTrack) {
          if (id !== trackId) {
            tex.dispose();
            this.envByTrack.delete(id);
          }
        }
        this.envByTrack.set(trackId, env);
        return env;
      } finally {
        pmrem.dispose();
      }
    })()
      .catch((err) => {
        this.report(`environment ${trackId}`, err);
        return null;
      })
      .finally(() => {
        this.envLoads.delete(trackId);
      });
    this.envLoads.set(trackId, load);
    return load;
  }

  /** PMREM environment for a track id, or null (procedural lighting). */
  environment(trackId: string): THREE.Texture | null {
    return this.envByTrack.get(trackId) ?? null;
  }

  dispose(): void {
    for (const env of this.envByTrack.values()) env.dispose();
    this.envByTrack.clear();
    for (const set of this.textureSets.values()) {
      set.map.dispose();
      set.normalMap.dispose();
      set.roughnessMap.dispose();
    }
    this.textureSets.clear();
    for (const template of this.models.values()) {
      template.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const mat = obj.material;
          for (const m of Array.isArray(mat) ? mat : [mat]) {
            m.map?.dispose();
            m.dispose();
          }
        }
      });
    }
    this.models.clear();
    this.manifest = null;
  }
}
