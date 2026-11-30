/**
 * Central tuning file. Every gameplay/render/audio constant lives here;
 * nothing else in src/ may contain magic numbers (see PLAN.md §8).
 */

/**
 * The game's display name (M13): the single source of truth for the UI,
 * the browser tab title, and every banner and billboard.
 */
export const GAME_TITLE = 'Wacky Karts';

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
  roadAlbedo: number;
  /** Road roughness override; low reads as glossy (wet) asphalt. */
  roadRoughness: number;
  /** Wall albedo override (theme.wallColor when absent). */
  wallAlbedo: number;
  /** Wall top-edge emissive strip color (theme accent by convention). */
  wallEdgeEmissive: number;
  /** Wall strip emissive intensity; above the bloom threshold to glow. */
  wallEdgeIntensity: number;
  /** scene.environmentIntensity override for this track. */
  envMapIntensity: number;
  /** Night follow-light intensity override (CONFIG.renderer base). */
  followLightIntensity: number;
}

/**
 * Colour grading of a track (M16): the track's own entry when it has
 * one, else the `default` look. noUncheckedIndexedAccess makes direct
 * indexing return `| undefined`, so the fallback lives here once.
 */
export function trackLookFor(trackId: string | undefined): TrackLook {
  const looks = CONFIG.graphics.trackLook;
  return (trackId !== undefined ? looks[trackId] : undefined) ?? looks.default!;
}

/** Difficulty preset shape (§4.6, M12); one per menu difficulty. */
export interface AiDifficultyPreset {
  /** AI max-speed multiplier (M12: 0.88 / 0.97 / 1.06). */
  speedMul: number;
  /** Steering gain towards the pursuit point. */
  steerGain: number;
  /** Multiplier on the drift curvature threshold (lower = drifts more). */
  driftCurvatureMul: number;
  /** Chance of taking a risky shortcut at a fork. */
  riskyRouteChance: number;
  /** Mini-turbo level the AI charges to before releasing (0 = never). */
  driftMaxLevel: number;
  /** Re-arm time after releasing a drift (s). */
  driftReArmSec: number;
  /** Multiplier on the line wobble amplitude. */
  wobbleMul: number;
  /** Multiplier on the racing line's max lateral offset. */
  lateralMul: number;
  /** Item usage smarts (M12): random / sensible / tactical. */
  itemIQ: 'random' | 'sensible' | 'tactical';
  /** Base aggression level (blocking/squeezing strength). */
  aggression: number;
  /** Per-encounter chance to cover an overtaking chaser. */
  blockEngage: number;
  /** Ram initiation chance per second (before personality scaling). */
  ramChancePerSec: number;
  /** Rubber band: how much a leading AI is slowed (Hard never). */
  rubberBandAhead: number;
  /** Rubber band: how much a trailing AI is boosted (Easy never). */
  rubberBandBehind: number;
  /**
   * Throttle start delay during the countdown (s) (M12): a press inside
   * [1, 3) arms the start boost, earlier presses do not (same rule as the
   * player). Easy is dozy, Normal and Hard react like skilled opponents -
   * most of their delays fall inside the boost window.
   */
  startDelaySec: readonly [number, number];
  /**
   * Expected rams per 3-lap 8-kart race, all AI summed (M12 test). The
   * floor is low on purpose: tracks with branching routes (dune-canyon)
   * split the field, and a spread-out pack has few ram opportunities.
   */
  ramPerRaceRange: readonly [number, number];
}

/** Character weight class (M14): small stat modifier on the kart's stats. */
export type WeightClass = 'light' | 'medium' | 'heavy';

/** Kart body id (M14): the four selectable chassis. */
export type KartBodyId = 'classic' | 'dart' | 'bruiser' | 'drifter';

/** One AI character (M14): the roster entry grown by kart preferences. */
export interface AiRosterEntry {
  name: string;
  color: number;
  /** Personality multiplier on the difficulty's aggression (M12). */
  aggression: number;
  weightClass: WeightClass;
  /** The kart this character drives when the AI field is built (M14). */
  preferredKart: KartBodyId;
}

/**
 * M14 stat tuning. Kart bodies carry four stats (speed / acceleration /
 * handling / weight, 1-5, centre 3); the character's weight class applies
 * a small modifier; each point above/below centre then scales one physics
 * value by `slope`. The slopes are tuned so the lap-time spread between
 * the fastest and slowest character+kart combination stays within about
 * 5% (PLAN.md M14 balance bound) - the binding constraint, tighter than
 * the +-8% speed band the plan allows.
 */
const STATS_TUNING = {
  /**
   * Speed stat -> max-speed multiplier. The M17 drift retune flattened
   * this a notch: meadow's drift-pass spread is almost pure top-speed
   * spread (Bruiser's speed-5/6 combos win every momentum track, Dart's
   * speed-2 loses them), and the yaw lift that fixed dune drift left
   * meadow drift a hair over the 5% balance bound. One point of slope
   * buys ~0.4% there while staying inside the plan's +/-8% stat band.
   */
  speedSlope: 0.021,
  /** Acceleration stat -> engine-acceleration multiplier. */
  accelSlope: 0.07,
  /**
   * Handling stat -> turn-rate multiplier. The M17 dune drift retune
   * raises the base turnRate and flattens this slope together, pinning
   * the top-handling yaw (Drifter) while lifting the low-handling floor
   * (Bruiser, Classic): yaw-starved bodies lose most of their dune
   * drift deficit to wide running between drifts, not to drift itself.
   */
  turnSlope: 0.0139,
  /** Handling stat -> drift-charge-rate multiplier (faster charging). */
  driftChargeSlope: 0.09,
  /** Weight stat -> relative mass (collision push share, item slow). */
  weightSlope: 0.11,
  /** Weight-class stat modifiers, applied before the slope mapping. */
  weightClassMods: {
    light: { speed: 0, accel: 1, weight: -1 },
    medium: { speed: 0, accel: 0, weight: 0 },
    heavy: { speed: 1, accel: 0, weight: 1 },
  } as Record<WeightClass, { speed: number; accel: number; weight: number }>,
} as const;

/**
 * The 7 AI characters (M14 PLAN table). Order matches the roster ids 1-7.
 * Preferred karts are mixed on purpose so a race fields all four chassis.
 */
const AI_ROSTER: readonly AiRosterEntry[] = [
  {
    name: 'Volt',
    color: 0xffd23e,
    aggression: 1.0,
    weightClass: 'light',
    preferredKart: 'dart',
  },
  {
    name: 'Pepper',
    color: 0xff5a4d,
    aggression: 1.1,
    weightClass: 'light',
    preferredKart: 'classic',
  },
  {
    name: 'Rusty',
    color: 0xb0693a,
    aggression: 1.35,
    weightClass: 'heavy',
    preferredKart: 'bruiser',
  },
  {
    name: 'Mika',
    color: 0x4dd8ff,
    aggression: 0.55,
    weightClass: 'light',
    preferredKart: 'drifter',
  },
  {
    name: 'Bolt',
    color: 0x9df26e,
    aggression: 1.35,
    weightClass: 'medium',
    preferredKart: 'classic',
  },
  {
    name: 'Juniper',
    color: 0x3ecf8e,
    aggression: 0.6,
    weightClass: 'medium',
    preferredKart: 'bruiser',
  },
  {
    name: 'Zed',
    color: 0xb08cff,
    aggression: 0.95,
    weightClass: 'medium',
    preferredKart: 'drifter',
  },
];

const AI_DIFFICULTY_PRESETS: Record<'easy' | 'normal' | 'hard', AiDifficultyPreset> = {
  easy: {
    speedMul: 0.88,
    steerGain: 1.35,
    driftCurvatureMul: 1.5,
    riskyRouteChance: 0,
    driftMaxLevel: 1,
    driftReArmSec: 2.5,
    wobbleMul: 1.7,
    lateralMul: 1.0,
    itemIQ: 'random',
    aggression: 0.2,
    blockEngage: 0.15,
    ramChancePerSec: 0.01,
    rubberBandAhead: 0.08,
    rubberBandBehind: 0,
    startDelaySec: [0.5, 2.8],
    ramPerRaceRange: [0, 5],
  },
  normal: {
    // M14 play-test retune (0.97 -> 0.963): the elevated-deck rule
    // keeps wide-running AI on deck-level shoulders beside elevated
    // road, removing the fall-and-respawn disasters from their laps on
    // meadow-loop's hills (~0.4 s/lap on best laps). The pace give-back
    // restores the M12 normal-vs-hard >= 6% lap spread and the clean
    // reference's 3rd-5th position band; Easy and Hard are untouched.
    // M17 retune (0.963 -> 0.944): the grounded 2D nearest-point
    // association (I-3) leaves solo AI pace unchanged but shifts
    // congested-race traffic - the reference autopilot loses ~0.9 s/lap
    // to extra contacts on meadow-loop (rams 5.4 -> 8 per race). The
    // give-back restores the reference's 3rd-5th band and the dune
    // normal-vs-hard spread; solo laps are bit-identical to pre-M17.
    speedMul: 0.944,
    steerGain: 1.75,
    driftCurvatureMul: 0.9,
    // Route commitment (M12): Normal hesitates at the risky shortcut -
    // about a third of the field stays on the safe main loop, paying
    // the longer way around fork tracks (dune-canyon's cliff ledge,
    // meadow's diagonal). That route caution is a visible difficulty
    // tell and most of the remaining normal-vs-hard lap spread; Hard
    // and the reference autopilot commit every time.
    riskyRouteChance: 0.65,
    driftMaxLevel: 2,
    driftReArmSec: 1.2,
    // A visibly less tidy line than Hard (M12): the wobble costs a few
    // tenths a lap, which is exactly the normal-vs-hard pace gap the
    // spread assertions measure, and it drops the mid-pack starts that
    // put a clean player 3rd-5th instead of 1st-2nd.
    wobbleMul: 1.0,
    lateralMul: 0.65,
    itemIQ: 'sensible',
    aggression: 0.55,
    blockEngage: 0.85,
    ramChancePerSec: 0.04,
    rubberBandAhead: 0.06,
    rubberBandBehind: 0.06,
    // Mediocre starters (M12): a wide, late delay range. The rocket-start
    // window opens at 1 s, so every Normal AI still arms the boost, but
    // the average grid loses ~0.5 s to the reference's 1.05 s press -
    // enough to sit mid-pack without touching lap pace.
    startDelaySec: [1.0, 2.2],
    ramPerRaceRange: [1, 16],
  },
  hard: {
    speedMul: 1.06,
    steerGain: 1.9,
    driftCurvatureMul: 0.74,
    riskyRouteChance: 0.9,
    driftMaxLevel: 3,
    driftReArmSec: 0.3,
    wobbleMul: 0.4,
    lateralMul: 0.5,
    itemIQ: 'tactical',
    aggression: 1.0,
    blockEngage: 1.0,
    ramChancePerSec: 0.25,
    rubberBandAhead: 0,
    // PLAN difficulty table (M12): "up to +12% when behind, never slows
    // when leading". The tow only ever applies to karts behind the
    // player and scales with the gap (full +12% at rubberBandRange), so
    // Hard's outright pace is untouched - but a clean breakaway is
    // still contested, which is the point of the mastery test.
    rubberBandBehind: 0.12,
    startDelaySec: [1.0, 1.4],
    ramPerRaceRange: [4, 50],
  },
};

export const CONFIG = {
  /** Fixed simulation rate (Hz). Rendering runs on requestAnimationFrame. */
  tickRateHz: 60,

  /** Clamp for a single frame delta (seconds); guards against tab-switch spikes. */
  maxFrameDeltaSec: 0.1,

  /** Maximum catch-up ticks per rendered frame before time is dropped. */
  maxCatchUpTicks: 8,

  kart: {
    /**
     * Forward top speed (units/s). M12: raised 30 -> 33 with acceleration
     * scaled to match, making the whole game ~10% faster. The player and
     * the AI share this base speed.
     */
    maxSpeed: 33,
    reverseMaxSpeed: 8,
    /** Engine acceleration at standstill (u/s^2); eases off near top speed. */
    engineAccel: 26.4,
    brakeDecel: 34,
    reverseAccel: 10,
    /** Rolling drag when coasting (u/s^2). */
    coastDrag: 7,
    /** Extra drag pulling speed down to the off-road maximum (u/s^2). */
    offroadDrag: 30,
    /** Turn rate at full steer, low speed (rad/s). */
    turnRate: 2.33,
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
    turnRateMul: 1.6,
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

  /** M14 character/kart stat tuning (see STATS_TUNING above). */
  stats: STATS_TUNING,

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
    /**
     * Roster: the 7 AI characters (§4.6, M14 PLAN table). `aggression` is
     * the per-racer personality multiplier on the difficulty's aggression
     * (M12): Rusty and Bolt are rough, Mika and Juniper race clean.
     * `weightClass` and `preferredKart` drive the M14 stat system.
     */
    roster: AI_ROSTER,
    /**
     * The player's slot on the 8-slot starting grid (0-based). Row 3: the
     * player starts mid-pack, so Easy is still comfortable to win from and
     * Normal traffic has to be raced through (M12 position targets).
     */
    playerGridSlot: 5,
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
    /**
     * Player lead (laps) at which the rubber band saturates. Tight on
     * purpose (M12): the band is a close-racing catchup, not a tractor
     * beam - a leader more than a few seconds clear has earned the gap,
     * and a skilled player who breaks away can hold it.
     */
    rubberBandRange: 0.15,
    /**
     * Euclidean range (u) within which rival karts count for traffic
     * aggression and item tactics (M12): close-quarters systems only, so
     * a kart on a far section of the loop is never mistaken for a chaser.
     */
    scanRangeU: 50,
    /**
     * Moving-hazard anticipation (M12): how far ahead (u) AI read timed
     * gates to time their arrival. Easy AI (itemIQ 'random') do not
     * anticipate at all - they blunder through like the player who has
     * not learned the track yet.
     */
    gateLookaheadU: 150,
    /**
     * Gate-timing comfort margin (s, M17): a timed gate's contact zone
     * starts gateZoneHalfU before the gate plane, and the brake/coast
     * cap oscillates around its target speed - so "arrives just after
     * the open" still means arriving at the closed zone. Both the
     * skip-guard and the brake target in AIController gateThrottle use
     * this margin; before M17 the guard compared arrival against the
     * bare open time, letting razor-thin arrivals spin on the zone.
     */
    gateArriveMarginSec: 0.4,
    /**
     * When the M12 reference autopilot presses throttle during the
     * countdown: just inside the start-boost window, i.e. the perfectly
     * timed rocket start of a skilled player.
     */
    referenceStartPressSec: 1.05,
    /**
     * Reference autopilot tuning (M12 difficulty checks). The reference
     * is a skilled player stand-in at a fixed reference speed scale - no
     * rubber band, no difficulty multiplier - so these shape only HOW it
     * drives:
     * steering authority and drift entry. They moved into config (M17)
     * because the corner-authority retune shifted the reference's
     * relative pace per track: a tight-cornered track (neon-skyway's
     * spiral) amplifies steering and drift-entry differences that
     * flowing sweepers (dune-canyon) barely notice, and rebalancing the
     * m12 position/win targets is tuning work (PLAN §8).
     */
    reference: {
      /**
       * Effective speed multiplier of the drifting reference. On paper the
       * reference drives at base speed (1.0); in practice a drifting,
       * Nitro-chaining expert extracts more from the same kart, and the
       * M17 corner-authority retune widened that gap for the AI field
       * more than for the reference (whose tight line was already
       * corner-saturated: steer-gain and drift-entry knobs move its lap
       * by ~0). This restores the M16 equilibrium where the drift
       * reference was ~0.5 s/lap faster than the Hard field's mean and
       * the m12 'can win on Hard' target was a matter of incidents.
       */
      driftSpeedMul: 1.03,
      /**
       * Steering gain of the drifting reference: near-alien tracking of
       * the pursuit point through corners.
       */
      driftSteerGain: 2.5,
      /**
       * Line-sloppiness multipliers of the clean reference (wobble and
       * lateral offset): a clean-line driver who is good but not an
       * alien. These cost more lap time the tighter the track, so they
       * are the per-track divergence lever for the m12 position targets
       * (M17): neon-skyway's spiral punishes a wandering line far more
       * than dune-canyon's sweepers.
       */
      cleanWobbleMul: 1.25,
      cleanLateralMul: 0.85,
      /**
       * Steering gain of the clean reference (no drift, no items):
       * deliberately a touch under an alien - the m12 targets place this
       * driver 3rd-5th against Normal AI. Very sensitive (M17 probe):
       * 0.04 either way moves the m12 position medians by 2+ places on
       * meadow-loop and neon-skyway.
       */
      cleanSteerGain: 1.68,
      /**
       * Drift-entry curvature multiplier of the drifting reference: a
       * skilled drifter charges mini-turbos through real corners. Not
       * so low as to slide flowy sweepers (dune-canyon), where the wide
       * line costs more than the turbo pays.
       */
      driftCurvatureMul: 0.65,
    },
    /** Item use: delay range after receiving an item (s). */
    itemUseDelaySec: [0.8, 2.5],
    /**
     * Item tactics (M12): ranges the sensible/tactical item rules use.
     * 'random' (Easy) ignores them and fires when the delay ends.
     */
    itemTactics: {
      /** Oil Slick: drop when a chaser is this close behind (u). */
      oilChaserRangeU: 12,
      /** Orbs: fire when a kart is within this range ahead (u). */
      orbRangeU: 45,
      /** Shield Bubble: raise when a chaser is this close behind (u). */
      shieldDangerRangeU: 20,
      /** Hold any item at most this long before using it anyway (s). */
      staleSec: 12,
    },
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
    hazardLookaheadU: 30,
    /**
     * Static-hazard dodge engagement margin beyond the contact radius
     * (u, M12): the pursuit path swings a few units inside/outside the
     * nominal line through corners, so hazards slightly beyond contact
     * range of the line are still engaged preventively (meadow bales).
     */
    hazardSwingU: 3.0,
    /**
     * Sweeper arrival window (s, M12): the tumbleweed band dodge covers
     * the weed positions between arrival minus and plus this window. A
     * kart is only within contact range of the anchor for ~0.15 s, so a
     * wide window covers the whole sweeping road and degenerates the
     * dodge into a coin flip between the edges; it must stay just above
     * the arrival-estimate error.
     */
    sweeperWindowSec: 0.35,
    /**
     * Extra clearance (u, M12) a sweeper crossing window must hold
     * beyond contact range before the timing brake trusts it as clean:
     * the arrival estimate carries ~0.5 s of error (boost endings,
     * deceleration ramps), which at sweep speed is several units of
     * weed phase.
     */
    sweeperPlanMarginU: 2.2,
    hazardAvoidShiftU: 2.6,
    /**
     * Suppress drifting while dodging a hazard closer than this (u): a
     * sliding kart (lateral grip halved) cannot hold a precision line, so
     * skilled drivers straighten up to thread obstacles (M12). Kept short
     * on purpose: on a sweeper-dense track (dune-canyon) a long
     * drift-free zone per approach costs the drifter more in lost
     * mini-turbos than the dodge saves - a road-spanning sweeper is
     * dodged with a wide line, which a drift slides into anyway.
     */
    hazardDodgeDriftFreeU: 12,
    /**
     * Distance (u) over which the racing line actually shifts for a
     * road-spanning sweeper (M12). The band is PREDICTED from
     * gateLookaheadU out, but holding a shifted (wide) line through the
     * whole approach wrecks the racing line through sweepers - so the
     * shift itself only ramps in over the last ~1.5 s, the same lane
     * change time a human commits to.
     */
    sweeperShiftU: 50,
    /**
     * Sand-strip dodge (u, M12): strips within this distance ahead of
     * the line shift the line off the patch, clearing it by
     * sandMarginU. The strips sit across the middle of the road; a
     * centre-line kart rolls through at the sand cap (~1 s per strip on
     * dune-canyon), and the cap also breaks the sweeper arrival
     * prediction - a capped kart arrives ~0.6 s later than planned.
     */
    sandLookaheadU: 40,
    sandMarginU: 1.2,
    /**
     * Traffic aggression (M12): blocking, squeezing and ramming. All
     * aggression is expressed as lateral shifts of the racing line,
     * rate-limited (beatable with a feint) and clamped inside the road:
     * the AI never leaves the track or drives into hazards to attack.
     */
    aggression: {
      /** No blocking, squeezing or ramming before this long after GO (s). */
      fairnessStartSec: 3,
      /** A chaser within this range behind that has moved out to overtake
       *  is covered (M12 blocking). */
      blockRangeU: 12,
      /** Lateral separation (u) at which a chaser reads as "moved out". */
      blockOvertakeLateralU: 1.2,
      /** Rate limit for aggression-driven line shifts (u/s). */
      shiftRateU: 3,
      /** Rate limit while ramming (u/s): the lunge is a sharper move. */
      ramShiftRateU: 5,
      /** Max magnitude of an aggression line shift (u). */
      maxShiftU: 3.2,
      /** Along-track distance (u) within which a kart counts as alongside. */
      squeezeAlongU: 3.5,
      /** Squeeze shift towards an alongside kart (u), scaled by the
       *  effective aggression (difficulty x personality). */
      squeezeShiftU: 1.5,
      /** Ram target search range (u, alongside to slightly ahead/behind). */
      ramRangeU: 7,
      /** Ram maneuver length (s). */
      ramDurationSec: [0.5, 0.9],
      /** Cooldown after a ram that connected (s). */
      ramCooldownSec: [4, 8],
      /** Cooldown after a missed/dodged ram (s): a feint beats the lunge. */
      ramMissCooldownSec: [1.5, 3],
      /** A ram claim not renewed for this long (s) may be taken over. */
      ramClaimTtlSec: 1.5,
      /**
       * Open-edge safety (u): Easy and Normal never ram when the target
       * (or the rammer itself) is on a no-wall section, or within this
       * distance ahead of one - the bump could not push the target off.
       * Hard may ram there (M12), but still never leaves the road itself.
       */
      openEdgeMarginU: 10,
    },
    /**
     * Difficulty presets (§4.6, M12), one per menu difficulty: see
     * AiDifficultyPreset above for the fields. The rubber band is per
     * preset: Easy only slows leading AI (never boosts the chasers),
     * Normal is symmetric, Hard boosts chasers by up to +12% and never
     * slows the leader.
     */
    difficulties: AI_DIFFICULTY_PRESETS,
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
    /**
     * Wall-overshoot tolerance (M17 I-3): how far past the wall boundary a
     * kart may sit before it counts as an escape. The clamp pins the kart
     * exactly on the wall line of the sample that clamped it, but a fresh
     * (no-hint) observer query can resolve a neighbouring sample whose
     * normal is tilted on curves, reading up to ~0.5 u beyond. One kart
     * half-width of slack; anything past that is a real escape. Shared by
     * the runtime self-check (Race) and the observer-side tests.
     */
    wallToleranceU: 0.75,
    /**
     * Surface-gap tolerance (M17 I-3): how far a grounded kart's y may sit
     * from its associated route's drivable patch (own sample or either ±1
     * neighbour) before the containment self-check counts it as wheels off
     * the surface.
     */
    surfaceGapToleranceU: 0.5,
    /**
     * Road height above the terrain past which the runoff stops blending
     * down and holds deck level instead (M14 play-test fix): a road this
     * clearly elevated has no drivable off-road strip beside it - leaving
     * the deck means the wall or the fall, never a cruise down the
     * embankment to the floor and back. Deliberately equal to
     * bridge.minClearanceU so the deck shoulder and the bridge
     * under-structure (pillars, girders) always appear together.
     */
    elevatedDeckU: 2.5,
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
     * drift the kart manages ~v / (turnRate * driftMul) = 30 / 3.73 ~ 8.0u;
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
    /** Timed gates: full cycle (s) and the fraction of it spent closed.
     *  Kept under a half cycle (M12): 'tactical' drivers brake for closed
     *  gates, so a longer closed fraction taxes Hard more than Normal and
     *  compresses the pace spread instead of widening it. */
    gatePeriodSec: 4,
    gateClosedFrac: 0.45,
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
    /**
     * World-space offset of the shadow-casting directional light from its
     * target (M13): the single source of truth for where light comes
     * from. The visible sun/moon disc in render/sky.ts is placed along
     * this exact direction so shadows always match the sky.
     */
    sunOffset: { x: 40, y: 80, z: 25 },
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

  /**
   * Graphics quality presets (PLAN.md §7 M15): Low drops post-processing,
   * SSAO and half the particles and uses small shadow maps; Medium keeps
   * post-processing without SSAO; High adds SSAO. The choice persists via
   * render/graphicsSettings.ts.
   */
  graphics: {
    defaultQuality: 'medium',
    presets: {
      low: {
        postFx: false,
        ssao: false,
        bloom: false,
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
      'dune-canyon': { exposure: 1.05, bloomStrength: 0.25, bloomThreshold: 0.95 },
      'neon-skyway': {
        exposure: 1.0,
        bloomStrength: 0.45,
        bloomThreshold: 1.05,
        // M16 play-test fix: dark glossy asphalt + edge-lit walls (see
        // TrackSurfaceLook). Albedo luminance ~0.07-0.10 by design; the
        // pink curbs and centre dashes carry the contrast now.
        surface: {
          roadAlbedo: 0x161b26,
          roadRoughness: 0.35,
          wallAlbedo: 0x0d1119,
          wallEdgeEmissive: 0x4dffe0,
          wallEdgeIntensity: 1.4,
          envMapIntensity: 0.35,
          followLightIntensity: 120,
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
     * wobble. 0 amplitude disables the pass.
     */
    heatHaze: {
      amplitudeUv: 0.0016,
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
   * Ambient particle systems (M15 Phase D, PLAN.md §7 M15): off-road
   * dust behind karts, boost exhaust flames, and ambient sand drifting
   * in the air on the desert track. All rates/counts are halved on the
   * Low preset via the quality preset's particleScale.
   */
  particles: {
    /** Off-road dust: emission rate per second per kart while off-road. */
    dustRatePerSec: 55,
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
    /** Flame particle lifetime (s) and backwards speed (u/s). */
    flameLifeSec: 0.28,
    flameSpeed: 6,
    /** Flame billboard scale (u) and colour (tinted toward the livery). */
    flameScale: 0.55,
    flameColor: 0xffa040,
    /**
     * Ambient sand (desert): particle count in the drifting field and
     * its extents (u) around the camera. 0 count disables.
     */
    ambientSandCount: 220,
    ambientSandRadius: 55,
    ambientSandHeight: 14,
    /** Ambient sand drift direction/speed (u/s) and particle size (px). */
    ambientSandSpeed: 7,
    ambientSandSize: 1.6,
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
  terrain: {
    /** Plane subdivisions per side (grid is groundSize x groundSize). */
    segments: 128,
    /** Flat half-width around every centre line (units of lateral distance). */
    flatRadius: 46,
    /** Distance over which hills ramp up after the flat band. */
    rampUnits: 34,
    /** Distance over which the far-field amplitude cap lifts. */
    farUnits: 160,
    /** Peak hill height by scenery style (before the soft cap). */
    amplitude: { forest: 18, desert: 26 },
    /** Width of the dusty shoulder blend at the flat band's inner edge. */
    shoulderWidth: 20,
    /** Terrain normal.y thresholds where rock takes over from the base set
     *  (flat -> steep); slopes steeper than the second value are all rock. */
    rockSlope: [0.94, 0.72],
    /** Altitude (fraction of the amplitude) where rock starts appearing. */
    rockAltitude: 0.6,
  },

  /**
   * Committed asset bundle (PLAN.md §7 M15): everything under
   * public/media/, built by scripts/process-assets.mjs and recorded in
   * ASSETS.md. Paths are relative to the document base; the library in
   * render/assets.ts probes manifest.json and falls back to the
   * procedural graphics when any of this is missing.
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
    /** Vendored Basis transcoder (no runtime internet access; the meshopt
     *  decoder is bundled from the meshoptimizer npm package instead). */
    basisTranscoderPath: 'libs/basis/',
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

  /**
   * M13 flora (PLAN.md §7 M13): the second scenery wave - tree variety,
   * bushes, flowers and grass. Planned by a separate seeded pass
   * (track/scenery.ts planFlora) that never touches the M8 planScenery
   * stream: M12 race outcomes are pinned by tests, and the M8 props are
   * the AI's solid world, so flora sits entirely beyond kart reach and
   * carries no collision.
   */
  flora: {
    /**
     * Surface gap between any flora instance and the wall line (u):
     * beyond a grinding kart's body reach (collision radius 1.2), so
     * flora never needs collision and never enters the AI's world. The
     * planner measures from each instance's own footprint radius.
     */
    surfaceGap: 1.6,
    /** Maximum lateral distance from the road centre-line (u). */
    maxLateral: 40,
    /**
     * Lateral distribution exponent (>1 biases towards the road, so far
     * scenery thins out per the M13 performance note).
     */
    lateralBias: 1.7,
    /** Scale range of a flora instance (uniform, per instance). */
    minScale: 0.7,
    maxScale: 1.4,
    /** Target instances per flora kind, per scenery style. */
    counts: {
      forest: { leafy: 22, birch: 14, bush: 26, flower: 80, grass: 200 },
      desert: { deadTree: 10, shrub: 34, pile: 12 },
      neon: {},
    },
    /** Per-kind base colours; render varies them per instance. */
    colors: {
      leafy: 0x4f9e3f,
      birch: 0x8fbf5a,
      bush: 0x3c7a34,
      flower: 0xf2d44d,
      grass: 0x6fae4e,
      deadTree: 0x7a6248,
      shrub: 0x9a8a52,
      pile: 0x8a6a3c,
    },
    /** Flower petal tints cycled per instance. */
    flowerColors: [0xf2d44d, 0xe86a92, 0xe0704a, 0xb98ce0, 0xf0f0f0],
    /**
     * Wind sway (foliage): amplitude in radians of the lean around the
     * base and cycles per second, per kind. Kinds absent from the table
     * do not sway.
     */
    sway: {
      leafy: { amplitudeRad: 0.045, hz: 0.5 },
      birch: { amplitudeRad: 0.06, hz: 0.62 },
      bush: { amplitudeRad: 0.05, hz: 0.8 },
      flower: { amplitudeRad: 0.09, hz: 1.1 },
      grass: { amplitudeRad: 0.12, hz: 1.3 },
      deadTree: { amplitudeRad: 0.02, hz: 0.4 },
    },
  },

  /**
   * M13 landmarks (PLAN.md §7 M13): per-track set pieces - the meadow
   * farm and grandstand, the desert water tower, mine and rock arches,
   * the neon floating platforms. Planned pure in track/landmarks.ts;
   * large pieces register solid circles (unreachable from the road, so
   * they never disturb the AI or M12 outcomes).
   */
  landmarks: {
    /** Grandstand: tiers, rows per tier, seats per row, sizing (u). */
    grandstand: {
      tiers: 3,
      rowsPerTier: 2,
      seatsPerRow: 22,
      rowRise: 0.55,
      rowDepth: 1.1,
      /** Solid footprint radius of the whole stand (u). */
      radius: 14,
      /** Crowd figure height (u); bodies are instanced and wave. */
      crowdHeight: 0.95,
      crowdColors: [0xe05050, 0x50b0e0, 0xe0c050, 0x70c070, 0xd080d0, 0xf0f0f0],
    },
    /** Farm cluster (meadow): barn, windmill and pond sizing (u). */
    farm: {
      barnWidth: 7,
      barnDepth: 5,
      barnHeight: 4.2,
      windmillHeight: 9,
      windmillBladeLength: 3.4,
      /** Blade revolutions per second. */
      windmillSpinHz: 0.45,
      pondRadius: 5.5,
      /** Solid footprint radii (u). */
      barnRadius: 4.5,
      windmillRadius: 1.2,
    },
    /** Water tower (desert), sizing in u. */
    waterTower: {
      legHeight: 7,
      tankRadius: 2.4,
      tankHeight: 3.2,
      radius: 2.6,
    },
    /** Mine entrance (desert): frame and rail sizing in u. */
    mine: {
      width: 4.5,
      height: 3.4,
      depth: 5,
      railLength: 9,
      radius: 2.8,
    },
    /** Rock arches (desert): count, span and thickness (u). */
    arch: {
      count: 3,
      span: 12,
      thickness: 2.2,
    },
    /** Floating platforms (neon): count and sizing (u). */
    platform: {
      count: 6,
      size: 9,
      thickness: 1.2,
      /** Bob amplitude (u) and cycles per second. */
      bobAmplitude: 0.8,
      bobHz: 0.22,
    },
    /**
     * Lateral distance from the centre-line where landmark clusters
     * stand (u): far beyond the boundary, facing the road.
     */
    lateral: 24,
  },

  /**
   * M13 trackside banners (PLAN.md §7 M13): the game's own logo and
   * slogans plus fictional in-world sponsors, as canvas textures built
   * from this list (no real brands, §1 rule 1). Placed pure in
   * track/banners.ts; always beyond kart reach or above it, so no
   * banner carries collision.
   */
  banners: {
    /** Banner texts; the logo entry renders the WACKY KARTS logo. */
    texts: [
      { kind: 'logo', text: 'WACKY KARTS' },
      { kind: 'slogan', text: 'Drift it like you mean it!' },
      { kind: 'slogan', text: 'Grab the Nitro!' },
      { kind: 'sponsor', text: 'Nitro Can Energy' },
      { kind: 'sponsor', text: "Pepper's Pit Stop" },
      { kind: 'sponsor', text: "Rusty's Repairs" },
      { kind: 'sponsor', text: "Zed's Galactic Tyres" },
      { kind: 'sponsor', text: 'Volt Batteries' },
      { kind: 'sponsor', text: "Mika's Ice Cream" },
    ],
    /** Roadside banner boards per track, on the main straights. */
    roadsideCount: 10,
    /** Board size (u) and stand legs. */
    boardWidthU: 7,
    boardHeightU: 2.4,
    /** Board centre distance beyond the wall line (u; past kart reach). */
    standoffU: 3,
    /** Board centre height above the local road surface (u). */
    boardCenterHeightU: 2.2,
    /**
     * Height above the road for wall/bridge-mounted boards (u): above
     * the 2.5 u reach ceiling the hazard/graze probes use, so elevated
     * boards need no collision by the same standard as the gantry.
     */
    elevatedHeightU: 3.4,
    /** Meadow fence: post spacing (u) and height (u). */
    fencePostSpacingU: 2.4,
    fenceHeightU: 1.1,
    /** Fence line distance beyond the wall line (u; past kart reach). */
    fenceStandoffU: 1.7,
    /** Maximum fence posts per track (straights only, capped for draw budget). */
    fenceMaxPosts: 240,
    /** Neon billboard panels on the skyline (count) and their size (u). */
    skylineBillboardCount: 5,
    skylineBillboardWidthU: 26,
    skylineBillboardHeightU: 12,
    /** Scrolling speed of animated neon textures (texture units/sec). */
    neonScrollSpeed: 0.07,
    /** Blink rate of neon borders (Hz). */
    neonBlinkHz: 1.6,
    /** Per-style board base colours (wood / faded rock / neon panel). */
    colors: {
      wood: 0x9a6a38,
      woodText: 0xf5ecd8,
      rock: 0xb08050,
      rockText: 0x3a2c1e,
      neonPanel: 0x0b0d18,
    },
  },

  /**
   * M13 sky (PLAN.md §7 M13): gradient dome, sun/moon and stars,
   * drifting clouds, distant layers and the neon city's moving lights.
   * Built by render/sky.ts; everything is camera-dome or far-world
   * decoration with no gameplay presence.
   */
  sky: {
    /** Dome radius (u); must stay inside the camera far plane (600). */
    domeRadiusU: 520,
    /** Sun/moon disc and halo radii (u, at dome distance). */
    sunDiscRadiusU: 24,
    sunHaloRadiusU: 58,
    moonDiscRadiusU: 17,
    /** Star points on the upper hemisphere. */
    starCount: 380,
    /** Zenith colour of the gradient per scenery style; the horizon always matches the theme fog colour for a seamless blend. */
    zenithColors: {
      forest: 0x3f7fce,
      desert: 0xc98d52,
      neon: 0x02030a,
    },
    /** Gradient steepness (shader exponent). */
    gradientExponent: 0.9,
    /** Cloud clusters per style and their drift (full turns per second around the world y axis; negative = clockwise). */
    cloudsPerStyle: { forest: 10, desert: 6, neon: 8 },
    cloudDriftTurnsPerSec: 0.0035,
    /** Cloud cluster sizing: blob count and radius range (u). */
    cloudBlobCount: 4,
    cloudRadiusMinU: 7,
    cloudRadiusMaxU: 16,
    /** Cloud band: height range and distance from the world origin (u). */
    cloudHeightMinU: 95,
    cloudHeightMaxU: 165,
    cloudDistanceU: 260,
    /** Distant layers: instance counts, ring radius range and size ranges (u). */
    hillCount: 26,
    hillRadiusMinU: 370,
    hillRadiusMaxU: 440,
    hillHeightMinU: 35,
    hillHeightMaxU: 95,
    hillWidthMinU: 60,
    hillWidthMaxU: 150,
    mesaCount: 20,
    mesaRadiusMinU: 310,
    mesaRadiusMaxU: 380,
    mesaHeightMinU: 22,
    mesaHeightMaxU: 60,
    mesaWidthMinU: 30,
    mesaWidthMaxU: 80,
    skylineCount: 46,
    skylineRadiusMinU: 250,
    skylineRadiusMaxU: 310,
    /**
     * M16 drive-through fix: far shapes (skyline towers, mesas, hills)
     * that would intersect a route's corridor are pushed radially
     * outward by this step until clear. Tracks whose road extends past
     * the ring (Neon's outer legs, Dune's back straight) need a few
     * steps; the loop gives up after farPushMaxU and drops the shape.
     */
    farPushStepU: 12,
    farPushMaxU: 300,
    skylineHeightMinU: 30,
    skylineHeightMaxU: 140,
    skylineWidthMinU: 14,
    skylineWidthMaxU: 34,
    /** Window grid on skyline towers (cells across x up). */
    skylineWindowCols: 6,
    skylineWindowRows: 18,
    /** Fraction of windows lit. */
    skylineLitFraction: 0.55,
    /** Searchlight beams sweeping the neon sky. */
    searchlightCount: 3,
    searchlightLengthU: 110,
    searchlightBaseRadiusU: 1.2,
    searchlightTipRadiusU: 9,
    /** Sweep: half-angle (rad), tilt from vertical (rad), cycles per second. */
    searchlightSweepRad: 0.7,
    searchlightTiltRad: 0.45,
    searchlightSweepHz: 0.09,
    /** Flying cars: count, height band and orbit speeds (u, u/sec). */
    flyingCarCount: 6,
    flyingCarHeightMinU: 55,
    flyingCarHeightMaxU: 115,
    flyingCarRadiusU: 210,
    flyingCarSpeedU: 26,
    /** Desert birds circling overhead: count, radius and height (u). */
    birdCount: 5,
    birdCircleRadiusU: 34,
    birdCircleHeightU: 26,
    /** Circling speed (turns per second) and wing-flap rate (Hz). */
    birdTurnsPerSec: 0.08,
    birdFlapHz: 2.2,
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
