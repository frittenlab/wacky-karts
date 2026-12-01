/**
 * Rendering-side ("look") tuning (M20 split of the former src/config.ts):
 * sections consumed by render/ and ui/ only. The simulation sections and
 * the shared track-planner sections live in ./sim.ts; the composed
 * object is ./index.ts. Sim modules must not import this file (ESLint
 * no-restricted-imports, M20).
 */

/** Per-track colour grading (M16): ACES exposure + bloom tuning. */
export interface TrackLook {
  /** ACES-filmic tone-mapping exposure for this track. */
  exposure: number;
  /** UnrealBloomPass strength (0 = no visible bloom). */
  bloomStrength: number;
  /**
   * Bloom threshold on the linear HDR buffer: at/above 1.0 only true
   * HDR emissives (neon edges, signs) bloom, not lit surfaces.
   */
  bloomThreshold: number;
  /**
   * Per-track surface look (M16 play-test fix): overrides the theme's
   * road/wall materials and light rig. Absent on tracks that want the
   * plain theme colours.
   */
  surface?: TrackSurfaceLook;
}

/**
 * M16 play-test fix: Neon Skyway's road read as pale mint and its walls
 * as bright cyan sheets because the theme colours were tuned for the
 * flat M9 look (full-value albedo + whole-face wall emissive) and the
 * M15 HDRI environment lifted them further. A surface look pins the
 * deliberate values: near-black glossy asphalt so the neon markings
 * carry the contrast, walls lit only by a thin emissive edge strip, and
 * a dimmer environment/follow light so reflections stay subtle.
 */
export interface TrackSurfaceLook {
  /**
   * Road albedo override (theme.roadColor when absent). Sits below the
   * luminance the M16 test pins (< 0.12) on purpose.
   */
  roadAlbedo?: number;
  /**
   * Road roughness override. M20 glare fix: kept in the 0.6-0.75 band -
   * the M16 value of 0.35 read as wet-asphalt glare (a hard specular
   * hotspot plus an env-map sheen) once the HDRI pipeline landed.
   */
  roadRoughness?: number;
  /**
   * Road normal-map strength (M20 glare fix): 1.0 rippled like water
   * under the follow light; ~0.4 keeps the asphalt grain without the
   * shimmer. Applies only when the quality preset loads normal maps.
   */
  roadNormalScale?: number;
  /** Road metalness: 0 (dielectric asphalt) - metal roads mirror the sky. */
  roadMetalness?: number;
  /**
   * Off-road (runoff skirt + ground plane) albedo override
   * (theme.groundColor when absent). M16 Dune Canyon glare fix: the
   * white-lerped theme sand read as a glowing apron beside the road;
   * a look that sets this skips the lerp, exactly like roadAlbedo.
   */
  groundAlbedo?: number;
  /**
   * Off-road roughness override (1 = fully matte sand/dirt by default).
   */
  groundRoughness?: number;
  /** Wall albedo override (theme.wallColor when absent). */
  wallAlbedo?: number;
  /** Wall top-edge emissive strip color (theme accent by convention). */
  wallEdgeEmissive?: number;
  /** Wall strip emissive intensity; above the bloom threshold to glow. */
  wallEdgeIntensity?: number;
  /** scene.environmentIntensity override for this track. */
  envMapIntensity?: number;
  /** Night follow-light intensity override (CONFIG.renderer base). */
  followLightIntensity?: number;
}

/**
 * Per-track bounds of the headless glare test (see RENDER_CONFIG.glare).
 * The mean band applies to the road area (lower half) only; the p99 and
 * near-white caps apply to the road area, the full frame and the
 * off-road side strips (M16 whole-frame glare fix).
 */
export interface GlareTrackBounds {
  /** Lower-half mean luminance must stay at or above this (not dull). */
  meanMin: number;
  /** Lower-half mean luminance must stay at or below this (not washed). */
  meanMax: number;
  /** Lower-half 99th-percentile luminance cap (no blinding highlights). */
  p99Max: number;
  /** Full-frame 99th-percentile luminance cap (sky, sun, scenery). */
  fullP99Max: number;
  /** Full-frame near-white fraction cap. */
  fullNearWhiteMaxFrac: number;
  /** Off-road side-strip 99th-percentile luminance cap. */
  offroadP99Max: number;
  /** Off-road side-strip near-white fraction cap. */
  offroadNearWhiteMaxFrac: number;
}

export const RENDER_CONFIG = {
  markings: {
    /** Dash length and gap along the track (u). */
    dashLenU: 2.2,
    dashGapU: 3.4,
    /** Half-width of a centre-line dash (u). */
    dashHalfWidthU: 0.18,
    /** Height of markings above the road surface (u; avoids z-fighting). */
    yOffset: 0.02,
    /** Checkered start-line cell size (u, square cells). */
    startCellU: 1.1,
    /** Checkered start-line rows along the track. */
    startRows: 2,
    /** Emissive intensity of night-track curbs (0 = off on day tracks). */
    nightCurbGlow: 0.75,
    /**
     * Emissive intensity of night-track walls. Superseded by the
     * TrackSurfaceLook edge strip (thin neon cap) on tracks that carry
     * one; kept as the fallback for theme-only night tracks.
     */
    nightWallGlow: 0.3,
    /**
     * Width of the wall top-edge emissive strip (u, M16 surface look):
     * the only emissive part of a surface-look wall.
     */
    wallEdgeStripWidthU: 0.35,
  },

  /**
   * Visible barriers at the containment boundary (M9): tyre walls on
   * forest tracks, rock slabs in the desert; see track/barriers.ts.
   */
  camera: {
    boostFovMul: 1.1,
    distance: 7.5,
    height: 3.4,
    lookAheadDist: 7,
    lookAheadHeight: 1.2,
    /** Position smoothing (1/s). */
    smoothing: 6,
  },

  renderer: {
    fovDeg: 70,
    near: 0.1,
    far: 600,
    clearColor: 0x10141a,
    shadowMapSize: 2048,
    /** Half-extent of the shadow camera box around the player (u). */
    shadowArea: 45,
    /**
     * Instances per InstancedMesh chunk (M18 I-5): track-wide instanced
     * scenery, barriers, fences and banner legs are split into
     * Morton-ordered spatial chunks of at most this many instances so
     * frustum and shadow-camera culling can see inside them
     * (render/instancing.ts).
     */
    maxInstancesPerChunk: 48,
    /** Upper bound for the (adaptive) device pixel ratio. */
    maxPixelRatio: 2,
    /** Player-following point light on night tracks (M9 readability). */
    followLightHeight: 12,
    /**
     * M20 glare fix: the light trails this far behind the kart (along
     * -tangent) instead of hanging straight above it. A light directly
     * above the kart puts its specular hotspot on the road right in the
     * driver's view; behind the kart the hotspot falls under/behind the
     * chase camera. 20u (the chase camera sits 7.5u back, so the light
     * is ~12.5u behind it) is far enough that the road glint drops below
     * the frame entirely - the glare probe measured the near-white
     * fraction at the worst track position falling from 1.5% to 0.3%
     * (the residue is the neon signs at the horizon).
     */
    followLightBack: 20,
    followLightDistance: 55,
    followLightIntensity: 260,
    followLightDecay: 1.6,
    /**
     * World-space offset of the shadow-casting directional light from its
     * target (M13): the single source of truth for where light comes
     * from. The visible sun/moon disc in render/sky.ts is placed along
     * this exact direction so shadows always match the sky.
     */
    sunOffset: { x: 40, y: 80, z: 25 },
  },

  /** Adaptive resolution + FPS readout (PLAN.md §7 M8 performance pass). */
  graphics: {
    defaultQuality: 'medium',
    presets: {
      low: {
        postFx: false,
        ssao: false,
        bloom: false,
        msaa: 0,
        shadowMapSize: 1024,
        particleScale: 0.5,
        maxPixelRatio: 1.5,
        anisotropy: 1,
        /** Albedo maps only: no normal/roughness maps (software GL aid). */
        textureDetail: 'albedo',
      },
      medium: {
        postFx: true,
        ssao: false,
        bloom: true,
        /** M18 M-22: 0 = plain composer target, AA via FXAA. */
        msaa: 0,
        shadowMapSize: 2048,
        particleScale: 1,
        maxPixelRatio: 2,
        anisotropy: 4,
        textureDetail: 'full',
      },
      high: {
        postFx: true,
        ssao: true,
        bloom: true,
        /**
         * M18 M-22: High renders into a 4x multisampled composer target
         * (true MSAA) and skips FXAA - the two never run together.
         */
        msaa: 4,
        shadowMapSize: 2048,
        particleScale: 1,
        maxPixelRatio: 2,
        anisotropy: 8,
        textureDetail: 'full',
      },
    },
    /**
     * Per-track colour grading (M16): ACES-filmic tone-mapping exposure
     * plus UnrealBloom strength and luminance threshold, keyed by track
     * id. `default` covers tracks without their own entry (and the
     * pre-race state). The threshold works on the linear HDR buffer
     * before the OutputPass: keeping it at/above 1.0 restricts bloom to
     * emissive surfaces that exceed white (neon edges, signs, the sun)
     * instead of washing out whole lit surfaces. Neon Skyway keeps a
     * lower strength than the old global night value so its emissives
     * read as glowing lines rather than glare.
     */
    trackLook: {
      default: { exposure: 1.05, bloomStrength: 0.25, bloomThreshold: 0.95 },
      'meadow-loop': { exposure: 1.0, bloomStrength: 0.2, bloomThreshold: 0.95 },
      // M16 Dune Canyon glare fix (play-test): the sunlit sand apron
      // glowed near-white, the low sun bloomed hard behind billboards
      // and the whole scene sat under a sepia haze. Exposure and bloom
      // strength come down, the threshold rises above the brightest
      // sunlit sand (only true HDR pixels - the sun disc edge - bloom),
      // and the surface look drops the sand albedo and the environment
      // contribution. The road keeps its plain theme material.
      'dune-canyon': {
        exposure: 0.9,
        bloomStrength: 0.14,
        bloomThreshold: 1.25,
        surface: {
          groundAlbedo: 0x8f6b40,
          groundRoughness: 1,
          envMapIntensity: 0.75,
        },
      },
      'neon-skyway': {
        exposure: 1.0,
        // M20 glare fix: strength trimmed and the threshold raised above
        // 1.2 so only true HDR emissives bloom (wall strips at 1.4, neon
        // signs at ~1.3) while specular road highlights stay under it.
        bloomStrength: 0.4,
        bloomThreshold: 1.2,
        // M16 play-test fix: dark asphalt + edge-lit walls (see
        // TrackSurfaceLook). Albedo luminance ~0.07-0.10 by design; the
        // pink curbs and centre dashes carry the contrast now.
        // M20 glare fix: the M16 gloss (roughness 0.35, envMap 0.35,
        // full-strength normal map) blinded on the HDRI pipeline - the
        // road now reads as matte night asphalt with subtle reflections.
        surface: {
          roadAlbedo: 0x161b26,
          roadRoughness: 0.68,
          roadNormalScale: 0.4,
          roadMetalness: 0,
          wallAlbedo: 0x0d1119,
          wallEdgeEmissive: 0x4dffe0,
          wallEdgeIntensity: 1.4,
          envMapIntensity: 0.25,
          followLightIntensity: 70,
        },
      },
    } as Record<string, TrackLook>,
    /** GTAO radius/distance scale relative to world units. */
    ssaoRadius: 0.5,
    /**
     * Scene.environmentIntensity when an HDRI environment is active. The
     * flat hemi/ambient fill lights are dialed back in return (Renderer
     * setTheme), keeping the total close to the tuned M13 look.
     */
    environmentIntensity: { day: 0.9, night: 0.6 },
    /**
     * How far a surface tint is pulled toward white before multiplying
     * the texture albedo (M15): the flat theme colours are full-value,
     * textures are ~50% grey, so an untinted multiply would double-darken.
     */
    textureTintLerp: 0.55,
    /** Road texture tiles across the ribbon width (along = arc/4 in uv). */
    roadCrossTiles: 2,
    /** World units per ground-plane texture tile. */
    groundTileUnits: 12,
    /**
     * Exponential-fog calibration (M15): the density is chosen so the fog
     * factor reaches ~95% at each theme's fogFar (exp(-k²)=0.05).
     */
    fogVisibility: 1.73,
    /**
     * Heat haze (Dune Canyon, M15 Phase D): a subtle screen-space
     * distortion pass. Amplitude is in UV units, masked to the horizon
     * band where hot air would shimmer; frequency/velocity shape the
     * wobble. 0 amplitude disables the pass. M16 Dune glare fix: the
     * amplitude came down ~45% - at the old value the shimmer read as
     * part of the scene's heavy haze.
     */
    heatHaze: {
      amplitudeUv: 0.0009,
      frequency: 9,
      speed: 0.7,
      /** Vertical mask: full effect below this screen fraction. */
      maskTop: 0.55,
      maskFalloff: 0.25,
    },
    /**
     * Radial blur during a boost (M15 Phase D): samples are taken along
     * the screen-centre ray; strength ramps with the boost state (0-1)
     * managed by the race view, capped here.
     */
    boostBlur: {
      maxStrength: 0.55,
      samples: 8,
    },
  },

  /**
   * Chase-camera glare calibration (M20 play-test fix): bounds for the
   * headless luminance test, tests/e2e/glare.spec.ts. That test parks
   * the player kart at `sampleCount` fixed spline positions per track,
   * renders one chase-camera frame at each (real WebGL, medium preset
   * so bloom and normal maps are live) and checks the lower half of the
   * frame - the road the driver looks at. The bounds are measured, not
   * guessed: mean keeps day tracks from going dull and night tracks
   * from washing out, p99 and the near-white fraction catch specular
   * hotspots and bloom halos large enough to blind.
   */
  glare: {
    /** Fixed spline positions sampled per track (evenly spaced). */
    sampleCount: 10,
    /** Luminance (0-1) at which a pixel counts as near-white. */
    nearWhiteLuma: 0.92,
    /**
     * Largest allowed fraction of near-white pixels in the road area
     * (the lower half of the frame).
     */
    maxNearWhiteFrac: 0.01,
    /**
     * Off-road sample region (M16 whole-frame glare fix): the outer
     * `offroadSideFrac` of the columns on each side, down from the top
     * by `offroadBottomFrac` of the rows - the sand/grass/walls beside
     * the road, which the lower-half road probe cannot see.
     */
    offroadSideFrac: 0.25,
    offroadBottomFrac: 0.6,
    tracks: {
      // Calibrated from measured SwiftShader runs (the console.table in
      // tests/e2e/glare.spec.ts) with ~10-25% headroom.
      //
      // Road area: meadow min mean 0.147 / max mean 0.464 / max p99
      // 0.898, dune 0.124 / 0.271 / 0.765 (the M16 Dune retune darkened
      // the sand apron and trimmed exposure, so both the mean band and
      // p99 came down), neon 0.025 / 0.339 / 0.886 (dark start
      // straight, bright final curve; the p99 tail is the bloomed
      // wall-edge strips, by design).
      //
      // Whole-frame / off-road (M16): meadow max fullP99 0.792,
      // fullWhite 0.0027, offP99 0.749, offWhite 0.0015; dune 0.800 /
      // 0.0013 / 0.831 / 0.0000; neon 0.878 / 0.0018 / 0.882 / 0.0052
      // (the neon off-road tail is the bloomed wall-edge strips again).
      'meadow-loop': {
        meanMin: 0.1,
        meanMax: 0.5,
        p99Max: 0.95,
        fullP99Max: 0.88,
        fullNearWhiteMaxFrac: 0.006,
        offroadP99Max: 0.85,
        offroadNearWhiteMaxFrac: 0.004,
      },
      'dune-canyon': {
        meanMin: 0.1,
        meanMax: 0.33,
        p99Max: 0.88,
        fullP99Max: 0.9,
        fullNearWhiteMaxFrac: 0.004,
        offroadP99Max: 0.93,
        offroadNearWhiteMaxFrac: 0.004,
      },
      'neon-skyway': {
        meanMin: 0.015,
        meanMax: 0.4,
        p99Max: 0.91,
        fullP99Max: 0.97,
        fullNearWhiteMaxFrac: 0.005,
        offroadP99Max: 0.97,
        offroadNearWhiteMaxFrac: 0.01,
      },
    } as Record<string, GlareTrackBounds>,
  },

  /**
   * Ambient particle systems (M15 Phase D, PLAN.md §7 M15): off-road
   * dust behind karts, boost exhaust flames, and ambient sand drifting
   * in the air on the desert track. All rates/counts are halved on the
   * Low preset via the quality preset's particleScale.
   */
  particles: {
    /**
     * Off-road dust: emission rate per second per kart while off-road.
     * dustPoolPerKart/flamePoolPerKart size the per-kart billboard pools
     * (the M16 particle test pins the batches to these limits).
     */
    dustRatePerSec: 55,
    dustPoolPerKart: 28,
    /** Dust particle lifetime (s) and rise speed (u/s). */
    dustLifeSec: 0.9,
    dustRiseSpeed: 1.1,
    /** Dust billboards grow from start to end scale (u) over their life. */
    dustStartScale: 0.5,
    dustEndScale: 2.1,
    /** Dust opacity at spawn (fades to 0 with life). */
    dustOpacity: 0.4,
    /** Dust tint per scenery style; styles without an entry emit none. */
    dustColors: {
      forest: 0x8a6f4a,
      desert: 0xd8b878,
    },
    /** Boost exhaust flames: rate per second while boosting. */
    flameRatePerSec: 90,
    /** Flame particle lifetime (s), backwards speed (u/s) and pool size. */
    flameLifeSec: 0.28,
    flameSpeed: 6,
    flamePoolPerKart: 20,
    /** Flame billboard scale (u) and colour (tinted toward the livery). */
    flameScale: 0.55,
    flameColor: 0xffa040,
    /**
     * Hard cap on any particle's point size (px), whatever its world
     * scale and distance to the camera (M16 particle fix).
     */
    maxPointPx: 128,
    /**
     * Ambient sand (desert): M16 particle fix - the old field was 220
     * untextured 1.6 u squares on a 55 u radius, which read as floating
     * translucent boxes. Now: far fewer, grain-sized soft sprites that
     * only exist near the camera (radius) and fade out over the outer
     * half of the field. 0 count disables.
     */
    ambientSandCount: 90,
    ambientSandRadius: 24,
    ambientSandHeight: 7,
    /** Ambient sand drift direction/speed (u/s) and grain size (u). */
    ambientSandSpeed: 5,
    ambientSandSize: 0.18,
    /** Ambient sand sprite opacity and point-size cap (px). */
    ambientSandOpacity: 0.32,
    ambientSandMaxPx: 26,
  },

  /**
   * Level of detail (M15 Phase D): big landmark props swap to a flat
   * impostor box beyond `near` units from the camera; scenery/flora stay
   * instanced with frustum culling instead (documented in DECISIONS.md).
   */
  lod: {
    /** Distance (u) at which landmark impostors take over. */
    landmarkNear: 170,
  },

  /**
   * Heightmap terrain around ground tracks (PLAN.md §7 M15). Terrain is
   * flat within `flatRadius` of every route's centre line - beyond the
   * reach of props, flora, landmarks and bridge pillars, so every M8-M13
   * placement seam stays valid - and rises into hills beyond it. Deck
   * tracks (Neon Skyway) keep their flat plane far below the skyway.
   */
  assets: {
    basePath: 'media',
    /**
     * Wheel radius of the committed Kenney car-kit karts (measured on the
     * processed GLBs). The glTF body path scales each kart so its wheels
     * match the primitive spec's tuned radius, keeping ride height.
     */
    kartWheelRadius: 0.2098,
    /** Per-track environment HDRIs (PMREM input). */
    hdriByTrack: {
      'meadow-loop': 'hdri/meadow-loop.hdr',
      'dune-canyon': 'hdri/dune-canyon.hdr',
      'neon-skyway': 'hdri/neon-skyway.hdr',
    },
    /** Surface texture sets by material name (see render/materials.ts). */
    textureSets: ['asphalt', 'grass', 'sand', 'rock', 'concrete', 'snow'],
    /**
     * Weight of the idle clip blended over the `drive` pose while racing
     * (the Kenney drive clip is a two-keyframe hold, not a loop).
     */
    driverIdleBlend: 0.35,
  },

  /** Instanced roadside scenery (PLAN.md §7 M8; track/scenery.ts + render). */
  debug: {
    /** Centre line, road edges, wall boundary line colors. */
    centerColor: 0xffe066,
    edgeColor: 0x4dd8ff,
    wallColor: 0xff4de0,
    /** Checkpoint rings and the start/finish ring. */
    checkpointColor: 0x7dffb0,
    startColor: 0xffffff,
    /** Sim-position marker colors (AI / player). */
    markerColor: 0xffa02e,
    playerMarkerColor: 0xff3030,
    /** Height of the drawn lines above the road surface (u). */
    lineHeight: 0.15,
    /** Size of the kart sim-position markers and height above the kart (u). */
    markerSize: 0.55,
    markerHeight: 2.2,
    /** Checkpoint ring radii (u); the start ring is larger. */
    checkpointRingInner: 0.8,
    checkpointRingOuter: 1.3,
    startRingInner: 1.6,
    startRingOuter: 2.3,
    /** DOM readout placement and font size (px). */
    readoutInsetPx: 12,
    readoutFontPx: 13,
  },
} as const;

/**
 * Colour grading of a track (M16): the track's own entry when it has
 * one, else the `default` look. noUncheckedIndexedAccess makes direct
 * indexing return `| undefined`, so the fallback lives here once.
 */
export function trackLookFor(trackId: string | undefined): TrackLook {
  const looks = RENDER_CONFIG.graphics.trackLook;
  return (trackId !== undefined ? looks[trackId] : undefined) ?? looks.default!;
}
