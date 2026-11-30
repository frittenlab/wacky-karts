/**
 * Runtime asset library (PLAN.md §7 M15): loads the committed bundle
 * under public/media/ (built by scripts/process-assets.mjs, recorded in
 * ASSETS.md) and hands out clones to the render layer.
 *
 * Design rules:
 * - Nothing is ever fetched from outside the origin: the meshopt decoder
 *   and Basis transcoder are vendored into public/media/libs/.
 * - The whole bundle is optional. `preload()` probes a generated
 *   manifest.json; when it is missing (or any subsystem fails) the
 *   getters return null and callers keep the procedural graphics. The
 *   game must stay fully playable that way (M15 gate).
 * - Loading happens once at boot, in the background, so the title screen
 *   appears immediately. `ready` flips synchronously afterwards; track
 *   builds read it and never await.
 * - Templates (glTF scenes, PMREM env maps, KTX2 textures) are shared.
 *   Consumers receive clones and must mark them `userData.sharedGeometry`
 *   / `userData.sharedMaterial` if a disposer would otherwise traverse
 *   them (see raceView.disposeTrackVisuals).
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { clone as cloneForAnimation } from 'three/addons/utils/SkeletonUtils.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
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
      this.loadEnvironments().catch((err) => this.report('environments', err)),
    ]);
    log(
      `[assets] ready: ${this.models.size} models, ` +
        `${this.textureSets.size} texture sets, ${this.envByTrack.size} environments`,
    );
  }

  private report(subsystem: string, err: unknown): void {
    log(`[assets] ${subsystem} failed, falling back for those:`, err);
  }

  // --- Models ---------------------------------------------------------------

  private async loadModels(): Promise<void> {
    if (!this.manifest) return;
    // The meshopt decoder comes from the meshoptimizer npm package (MIT)
    // and is bundled by Vite, so no CDN or /public file is involved.
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const jobs: Promise<void>[] = [];
    const add = (key: string, url: string) => {
      jobs.push(
        loader
          .loadAsync(url)
          .then((gltf) => {
            gltf.scene.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                obj.castShadow = true;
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
    const base = CONFIG.assets.basePath;
    const loader = new KTX2Loader()
      .setTranscoderPath(`${base}/${CONFIG.assets.basisTranscoderPath}`)
      .detectSupport(this.webgl);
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

  private async loadEnvironments(): Promise<void> {
    if (!this.webgl) return;
    const base = CONFIG.assets.basePath;
    const loader = new RGBELoader();
    const pmrem = new THREE.PMREMGenerator(this.webgl);
    try {
      for (const [trackId, file] of Object.entries(CONFIG.assets.hdriByTrack)) {
        const equirect = await loader.loadAsync(`${base}/${file}`);
        const env = pmrem.fromEquirectangular(equirect).texture;
        equirect.dispose();
        this.envByTrack.set(trackId, env);
      }
    } finally {
      pmrem.dispose();
    }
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
