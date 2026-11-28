/**
 * Central tuning file. Every gameplay/render/audio constant lives here;
 * nothing else in src/ may contain magic numbers (see PLAN.md §8).
 */

export const CONFIG = {
  /** Fixed simulation rate (Hz). Rendering runs on requestAnimationFrame. */
  tickRateHz: 60,

  /** Clamp for a single frame delta (seconds); guards against tab-switch spikes. */
  maxFrameDeltaSec: 0.1,

  /** Maximum catch-up ticks per rendered frame before time is dropped. */
  maxCatchUpTicks: 8,

  kart: {
    /** Forward top speed (units/s). */
    maxSpeed: 30,
    reverseMaxSpeed: 8,
    /** Engine acceleration at standstill (u/s^2); eases off near top speed. */
    engineAccel: 24,
    brakeDecel: 34,
    reverseAccel: 10,
    /** Rolling drag when coasting (u/s^2). */
    coastDrag: 7,
    /** Extra drag pulling speed down to the off-road maximum (u/s^2). */
    offroadDrag: 30,
    /** Turn rate at full steer, low speed (rad/s). */
    turnRate: 2.2,
    /** Speed at which full steering authority is reached (u/s). */
    steerSpeedRampup: 5,
    /** Higher values make full-speed turns wider (u/s). */
    turnDampSpeed: 60,
    /** Steer input smoothing (1/s). */
    steerResponse: 12,
    /** Sideways velocity decay (1/s). */
    lateralGrip: 6,
    wallRestitution: 0.35,
    /**
     * Fraction of speed lost on a near head-on wall hit (§4.2): impact
     * angle above `wallHeadOnAngle` off the wall plane.
     */
    wallSpeedCut: 0.4,
    /**
     * One-time speed cut on an angled (sliding) wall hit (§4.2), scaled
     * by the impact angle: grazing contact costs (almost) nothing, only
     * near head-on hits nearly stop the kart.
     */
    wallSlideSpeedLoss: 0.25,
    /** Impact angle off the wall plane (rad) that counts as head-on. */
    wallHeadOnAngle: (70 * Math.PI) / 180,
    /**
     * Cooldown between wall-hit speed cuts (s): a kart leaning on the
     * wall re-cuts at most this often, so grinding never brakes it to a
     * dead stop (M11 play-test fix).
     */
    wallHitCooldownSec: 0.45,
    /** Gravity while airborne (u/s^2; jump ramps, §4.4). */
    gravity: 22,
    /** Steering authority multiplier while airborne. */
    airSteerMul: 0.35,
  },

  drift: {
    /** Speed as a fraction of max needed to start and hold a drift (§4.2). */
    minSpeedRatio: 0.4,
    /** |steer| needed to start a drift. */
    minSteer: 0.25,
    /** Charge time (s) to reach mini-turbo level 1, 2 and 3. */
    levelChargeSec: [0.8, 1.8, 3.0],
    /** Boost duration (s) granted on release, per level. */
    levelBoostSec: [0.6, 1.0, 1.5],
    /** Turn-rate multiplier while drifting (tighter radius). */
    turnRateMul: 1.45,
    /** Lateral-grip multiplier while drifting (the slide). */
    lateralGripMul: 0.45,
    /** Spark colours per mini-turbo level 1-3 (cyan, amber, magenta). */
    sparkColors: [0x4dd8ff, 0xffb84d, 0xff4de0],
  },

  collision: {
    /** Kart-vs-kart circle radius (§4.2). */
    radius: 1.2,
    /** Fraction of speed each kart loses on contact. */
    speedLoss: 0.12,
  },

  player: {
    name: 'Player',
    /** Player kart body colour. Look data: consumed by render/ and ui/ only. */
    color: 0xe0503c,
    /** Colour choices on the setup screen (M6); index 0 is the default. */
    palette: [0xe0503c, 0x4d6bff, 0x9df26e, 0xffd23e, 0xff7ad9, 0x7dffb0, 0xff8c42, 0xf0f0f0],
  },

  items: {
    /** Radius (u) in which a kart picks up an item box. */
    boxPickupRadius: 1.7,
    /** Seconds until a taken box respawns (§4.3). */
    boxRespawnSec: 3,
    /** HUD roll animation length before the item is usable (§4.3). */
    rollDurationSec: 1,
    /** Spin-out length after a hit (§4.3). */
    spinOutSec: 1,
    /** Exponential speed decay per second while spinning out. */
    spinOutDrag: 2.2,
    /** Shield Bubble: duration (s); absorbs exactly one hit (§4.3). */
    shieldSec: 6,
    /** Storm Cloud: speed multiplier and duration for karts ahead (§4.3). */
    stormSlowFactor: 0.7,
    stormDurationSec: 3,
    /** Nitro Can: boost duration (§4.3); Triple Nitro has 3 uses. */
    nitroBoostSec: 1.2,
    tripleNitroUses: 3,
    /** Oil Slick: hit radius (u), lifetime, owner immunity window. */
    oilRadius: 1.6,
    oilLifetimeSec: 20,
    oilOwnerImmunitySec: 1.5,
    /** Bouncer Orb: speed (u/s), max wall bounces, lifetime (§4.3). */
    bouncerSpeed: 34,
    bouncerBounces: 3,
    bouncerLifetimeSec: 5,
    /** Seeker Orb: speed (u/s), spline-follow vs homing blend, lifetime. */
    seekerSpeed: 26,
    seekerHoming: 0.65,
    seekerLifetimeSec: 7,
    /** Projectile hit radius (u) and self-hit grace period after firing. */
    projectileHitRadius: 1.4,
    projectileSelfGraceSec: 0.4,
    /**
     * Position-dependent roll table (§4.3): the first band whose maxPosFrac
     * covers (position-1)/(karts-1) is used. Leaders get defensive items,
     * the back of the pack gets catch-up items; Storm Cloud is rare and
     * back-only.
     */
    rollTable: [
      {
        maxPosFrac: 0.25,
        weights: { oilSlick: 34, bouncer: 30, shield: 21, nitro: 15 },
      },
      {
        maxPosFrac: 0.6,
        weights: {
          nitro: 22,
          shield: 20,
          oilSlick: 15,
          bouncer: 15,
          tripleNitro: 16,
          seeker: 12,
        },
      },
      {
        maxPosFrac: 1.01,
        weights: {
          tripleNitro: 28,
          seeker: 24,
          nitro: 16,
          shield: 12,
          storm: 10,
          oilSlick: 5,
          bouncer: 5,
        },
      },
    ],
  },

  ai: {
    count: 7,
    /** Roster: original names and colours (§4.6). */
    roster: [
      { name: 'Volt', color: 0xffd23e },
      { name: 'Pepper', color: 0xff5a4d },
      { name: 'Rusty', color: 0xb0693a },
      { name: 'Mika', color: 0x4dd8ff },
      { name: 'Bolt', color: 0x9df26e },
      { name: 'Juniper', color: 0x3ecf8e },
      { name: 'Zed', color: 0xb08cff },
    ],
    /** The player's slot on the 8-slot starting grid (0-based). */
    playerGridSlot: 4,
    /** Pure-pursuit lookahead (u) at standstill and at top speed (§4.6). */
    lookaheadMin: 8,
    lookaheadMax: 15,
    /** Racing line: max lateral offset as a fraction of half road width. */
    lateralMax: 0.6,
    /** Fraction of half-width the AI pursuit target may reach (hairpins). */
    targetEdgeFrac: 0.8,
    /** Smooth line wobble: amplitude (fraction of lateralMax) and period (s). */
    wobbleAmp: 0.3,
    wobblePeriodSec: [7, 13],
    /** Steering gain towards the pursuit point. */
    steerGain: 1.6,
    /** Track curvature (rad/u) above which the AI drifts through a corner. */
    driftCurvature: 0.045,
    /** Rubber-band: AI max-speed scale range relative to the player (§4.6). */
    rubberBand: 0.08,
    /** Player lead (laps) at which the rubber band saturates. */
    rubberBandRange: 0.4,
    /** Throttle start delay during the countdown (s): in [1, 3) arms the
     *  start boost, earlier presses do not (same rule as the player). */
    startDelaySec: [0.4, 2.6],
    /** Item use: delay range after receiving an item (s). */
    itemUseDelaySec: [0.8, 2.5],
    /**
     * Route choice at forks (M11 §4.6): decision distance ahead of the
     * split (u); the chance of taking the risky shortcut itself comes from
     * the difficulty preset's `riskyRouteChance`.
     */
    forkDecisionAheadU: 30,
    /**
     * Hazard avoidance (M11 §4.6): hazards within this distance ahead of
     * the AI's line shift the racing line away, by up to this many units.
     */
    hazardLookaheadU: 16,
    hazardAvoidShiftU: 2.6,
    /** Difficulty presets (§4.6); selectable via defaultDifficulty. */
    difficulties: {
      easy: { speedMul: 0.86, steerGain: 1.3, driftCurvatureMul: 1.3, riskyRouteChance: 0.3 },
      normal: { speedMul: 0.94, steerGain: 1.6, driftCurvatureMul: 1.0, riskyRouteChance: 0.45 },
      hard: { speedMul: 1.0, steerGain: 1.9, driftCurvatureMul: 0.85, riskyRouteChance: 0.6 },
    },
    defaultDifficulty: 'normal',
  },

  track: {
    samplesPerSegment: 24,
    /**
     * Runoff distance between road edge and wall (u). M9: the off-road
     * strip past the curb must stay at most ~6u so karts cannot wander
     * into the landscape.
     */
    wallMargin: 6,
    wallHeight: 1.3,
    curbWidth: 0.7,
    groundSize: 600,
    /** Window (in samples) for hinted nearest-point searches. */
    nearestWindow: 40,
    /**
     * Continuity weight for full nearest rescans (M9): a candidate section
     * this many arc-ununits away per world unit of proximity is penalised,
     * so the search cannot jump to an opposite hairpin leg. Higher = more
     * conservative.
     */
    nearestContinuityWeight: 0.35,
    /**
     * A hinted search whose best window hit is farther than this (u) treats
     * the hint as garbage (the kart was teleported: spawn, respawn) and
     * falls back to a global scan (M9). Legitimate states stay within
     * runoff width + fall depth (~22u) of their nearest sample.
     */
    nearestStaleRadiusU: 30,
    /** Start grid: distance of slot 0 behind the line and per-slot spacing (u). */
    gridStartBack: 8,
    gridSlotSpacing: 4.5,
    gridLateralOffset: 2.4,
    /**
     * Drivable corner-radius floor (u, M11 §4.4): at full speed with a
     * drift the kart manages ~v / (turnRate * driftMul) = 30 / 3.19 ~ 9.4u;
     * layouts must keep every sampled corner above this limit + margin.
     */
    minCornerRadiusU: 11,
    /**
     * Banking sanity clamp (rad, M11): control-point `bank` values are
     * clamped to this before interpolation so a bad def cannot tilt the
     * road past the point where the surface function breaks down.
     */
    maxBankRad: 0.6,
    /**
     * Lateral slop (u, M11 route switching): when comparing the current
     * route against an overlapping alternative, a candidate whose nearest
     * point is farther than this behind the current one is ignored.
     */
    routeSwitchMarginU: 2.5,
    /**
     * Route hysteresis (M11): a kart only switches to an overlapping
     * alternative route when the alternative's on-road-ness (|lateral| /
     * half-width) is better than the current route's by this margin. Keeps
     * association stable at a fork where both roads overlap.
     */
    routeSwitchHysteresis: 0.3,
  },

  race: {
    /** Countdown length (s): "3" at 0, "2" at 1, "1" at 2, GO at 3. */
    countdownSec: 3,
    /** Countdown elapsed time when the start-boost window opens ("2"). */
    startBoostWindowOpenSec: 1,
    /** Boost granted by a well-timed accelerate press at the start (s). */
    startBoostDuration: 1.0,
    /** Max-speed multiplier while any boost is active (PLAN.md §4.2). */
    boostSpeedMultiplier: 1.35,
    /** Checkpoints per lap, evenly spaced along the spline (§4.5). */
    checkpointCount: 8,
    /** Heading against the spline tangent for this long shows WRONG WAY (s). */
    wrongWaySeconds: 1.5,
    /** How long the GO! and FINAL LAP banners stay visible (s). */
    goBannerSec: 1.0,
    finalLapBannerSec: 3.0,
  },

  gp: {
    /** Points for race places 1..N (PLAN.md §4.7). */
    pointsTable: [15, 12, 10, 8, 6, 4, 2, 1],
    /** Base RNG seed for the GP cup (grid shuffle, +1 per cup). */
    seedBase: 0xc0ffee,
  },

  /**
   * Track hazards (M11 §4.4): hay bales (static, slow on contact), sand
   * pits (slow patches), tumbleweeds (roll across the road, spin-out) and
   * timed gates (moving barriers / laser gates). See track/hazards.ts.
   */
  hazards: {
    /** Circle radius of a hay bale / gantry post / tumbleweed (u). */
    baleRadius: 1.1,
    postRadius: 0.7,
    tumbleweedRadius: 1.0,
    /** Speed multiplier kept after hitting a hay bale or gantry post. */
    baleSpeedCut: 0.45,
    /** Exponential drag per second while inside a bale contact (push-out). */
    baleCooldownSec: 0.8,
    /** Sand-pit speed factor (matches the desert off-road factor, §4.4). */
    sandSpeedFactor: 0.4,
    /** Sand-pit zone length along the track (u). */
    sandZoneLengthU: 14,
    /** Tumbleweed crossing: full sweep period (s) and lateral reach beyond
     *  the road edge (u). */
    tumbleweedPeriodSec: 5,
    tumbleweedReachU: 3,
    /** Timed gates: full cycle (s) and the fraction of it spent closed. */
    gatePeriodSec: 4,
    gateClosedFrac: 0.55,
    /** Gate trigger half-length along the track (u). */
    gateZoneHalfU: 1.2,
    /** Spin-out length after a tumbleweed or closed-gate hit (s, §4.4). */
    hazardSpinSec: 0.5,
  },

  /**
   * Start/finish gantry (M11 §4.4): themed arch over the start line, posts
   * outside the road with collision, checkered crossbar. Placement is pure
   * logic in track/gantry.ts; meshes in render/TrackBuilder.ts.
   */
  gantry: {
    /** Post centres this far beyond the road edge (u; inside the wall). */
    postOffsetU: 2.2,
    /** Crossbar height above the road (u). */
    crossbarHeightU: 5.2,
    /** Crossbar thickness (u, render look). */
    crossbarThicknessU: 0.8,
    /** Flag/cloth size on the crossbar (u, render look). */
    bannerSizeU: 2.2,
  },

  /**
   * Bridge under-structure (M11 §4.4): where the road runs this much above
   * the terrain, pillars and side girders appear. Pillars are solid
   * (collision circles via track/solids.ts, M11 play-test fix); the
   * drivable surface is the spline itself.
   */
  bridge: {
    /** Road height above the ground that counts as a bridge (u). */
    minClearanceU: 2.5,
    /** Pillar spacing along the bridge (u). */
    pillarSpacingU: 16,
    /** Pillar radius and girder height (u). */
    pillarRadiusU: 0.9,
    girderHeightU: 1.1,
  },

  /** Tunnel arches over the road (M11 §4.4, render look). */
  tunnel: {
    /** Arch inner radius beyond the road half-width (u). */
    wallOffsetU: 2.4,
    /** Arch height above the road (u). */
    heightU: 5.0,
  },

  /**
   * Solid-structure collision (M11 §4.9): bridge pillars, tunnel walls,
   * jump-ramp flanks and roadside scenery are planned as simple shapes
   * by track/solids.ts (physics-owned; the render meshes are look-only)
   * and applied by HazardSystem.
   */
  solids: {
    /** Thickness of the wall boxes (tunnel walls, ramp flanks) (u). */
    wallThicknessU: 0.6,
    /** Fraction of speed lost on hitting a solid structure. */
    speedCut: 0.45,
    /** Cooldown between solid-hit speed cuts (s). */
    cooldownSec: 0.8,
    /** Kart-centre tolerance above/below a shape's span (u). */
    verticalToleranceU: 1,
  },

  pads: {
    /** Boost seconds granted by a boost pad (§4.4). */
    boostSec: 1.0,
    /** Pad width as a fraction of the road width at its t (§4.4). */
    widthFrac: 0.6,
    /** Physics trigger-zone length along the track (u). */
    zoneLength: 4,
  },

  ramps: {
    /** Vertical launch speed = speed * factor, clamped (§4.4 jumps). */
    launchFactor: 0.32,
    minVy: 2.5,
    maxVy: 11,
    /**
     * Speed needed to launch at all (M9): below this the minVy clamp would
     * fake a jump out of a standstill or slow crawl. 2.5 / 0.32 ~ 7.8, so
     * at the threshold the clamp is already a no-op.
     */
    minLaunchSpeed: 8,
    /** Physics trigger-zone length along the track (u). */
    zoneLength: 4,
    /** Ramp width as a fraction of the road width. */
    widthFrac: 0.8,
    /** Visual height of the launch lip (u). */
    lipHeight: 0.9,
  },

  fall: {
    /**
     * Falling phase length before the rescue (s): the kart tumbles, the
     * camera looks down, controls are dead (M9).
     */
    rescueSec: 1.0,
    /**
     * Total time from falling off to driving again (s): rescue phase plus
     * the fade/placement beat (M9: "about 1.5 s in total").
     */
    totalSec: 1.5,
    /** Immediate rescue once this far below the road surface (u). */
    dropDepth: 15,
    /** Invulnerability after respawning (s): blinking, no item hits or
     *  collision pushes (M9). */
    invulnSec: 1.5,
    /** A kart this far past the road edge on a no-wall section falls (u). */
    edgeMargin: 1.5,
    /** Respawn is pulled back at least this far behind the fall point (u). */
    respawnPullbackU: 10,
    /** Respawn is nudged forward until clear of other karts by this radius (u). */
    respawnClearRadiusU: 2.6,
    /** Tumble rotation speed while falling (rad/s). */
    tumbleSpeed: 5,
    /** Respawn-invulnerability blink rate (Hz, M9). */
    blinkHz: 9,
    /** Speed kept after respawning (speed penalty, §4.4). */
    speedAfter: 0,
  },

  /**
   * Road-surface markings (M9 readability): dashed centre line, checkered
   * start line, night-time curb glow.
   */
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
    nightCurbGlow: 0.55,
    /** Emissive intensity of night-track walls. */
    nightWallGlow: 0.3,
  },

  /**
   * Visible barriers at the containment boundary (M9): tyre walls on
   * forest tracks, rock slabs in the desert; see track/barriers.ts.
   */
  barriers: {
    /** Spacing between barrier segments along the wall line (u). */
    spacingU: 3,
    /** Tyre-wall colours (forest tracks). */
    tyreColor: 0x1c1e22,
    tyreStacks: 2,
    /** Rock-slab scale range (desert tracks). */
    rockMinScale: 0.8,
    rockMaxScale: 1.4,
  },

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
    /** Upper bound for the (adaptive) device pixel ratio. */
    maxPixelRatio: 2,
    /** Player-following point light on night tracks (M9 readability). */
    followLightHeight: 12,
    followLightDistance: 55,
    followLightIntensity: 260,
    followLightDecay: 1.6,
  },

  /** Adaptive resolution + FPS readout (PLAN.md §7 M8 performance pass). */
  performance: {
    /** Frames averaged for the FPS readout and trend detection. */
    fpsWindowFrames: 60,
    /** Above this average frame time (ms) the pixel ratio steps down. */
    slowFrameMs: 20,
    /** Below this average frame time (ms) it may step back up. */
    fastFrameMs: 15,
    /** Seconds a trend must persist before the ratio changes. */
    trendSec: 2,
    /** Seconds after a change before another is considered. */
    coolDownSec: 4,
    /** Pixel-ratio step size and floor. */
    dprStep: 0.25,
    minDpr: 1,
    /** FPS readout refresh interval (s); 0 hides the readout. */
    hudFpsIntervalSec: 0.5,
  },

  /** Instanced roadside scenery (PLAN.md §7 M8; track/scenery.ts + render). */
  scenery: {
    /** Placement attempts per track (rejection-sampled to clear the road). */
    count: 150,
    /** Distance beyond the wall line where props may stand (u). */
    minClearance: 2,
    /**
     * A prop whose surface reaches within a kart body of the wall line
     * (the graze probe's band, M11) is placed only where the wall is
     * straighter than this curvature (1/u): a kart grinding the wall at
     * off-road speed cannot follow a bend's inside wall, and projected
     * lateral distances mislead on curves.
     */
    grazeBandMaxKappa: 1 / 60,
    /** Maximum lateral distance from the road centre-line (u). */
    maxLateral: 32,
    /** Scale range of a prop (uniform, per instance). */
    minScale: 0.7,
    maxScale: 1.5,
    /** Fixed prop colours; pylons/antennas take the track accent colour. */
    colors: {
      tree: 0x2e7d32,
      rock: 0x8d8d93,
      cactus: 0x3f8f4a,
    },
  },

  /** F4 debug overlay (PLAN.md §7 M9). Look data: render/ only. */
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

  audio: {
    /** Default volume settings for the options menu, persisted (M10). */
    defaultMasterVolume: 0.8,
    defaultMusicVolume: 0.7,
    defaultSfxVolume: 0.9,
    /** Engine putter: base pitch (Hz) and pitch range with speed (M10). */
    engineBaseHz: 34,
    engineRangeHz: 95,
    engineGain: 0.05,
    /** Tremolo/vibrato LFO rates keep the tone from ever sitting still. */
    engineTremoloHzBase: 9,
    engineTremoloHzRange: 26,
    /** Countdown beep frequency (Hz); the GO beep is one octave up. */
    beepHz: 440,
    goBeepHz: 880,
    music: {
      /** Overall music level; music sits below the SFX in the mix (§4.8). */
      gain: 0.42,
      /** Fade time when switching or stopping songs (s). */
      fadeSec: 0.6,
      /** How far ahead notes are scheduled on the audio clock (s). */
      lookaheadSec: 0.35,
      /** Countdown ducking (§4.8: beeps must stand out). */
      duckLevel: 0.4,
      duckFadeSec: 0.25,
      /** Final-lap playback speed multiplier (§4.8). */
      finalLapTempo: 1.1,
      /** Per-note envelope and vibrato. */
      attackSec: 0.005,
      releaseSec: 0.05,
      decaySec: 0.18,
      sustainLevel: 0.65,
      vibratoHz: 5.5,
    },
  },
} as const;
