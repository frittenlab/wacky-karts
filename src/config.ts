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
    /** Fraction of speed lost on a wall hit. */
    wallSpeedCut: 0.4,
  },

  track: {
    samplesPerSegment: 24,
    /** Runoff distance between road edge and wall (u). */
    wallMargin: 7,
    wallHeight: 1.3,
    curbWidth: 0.7,
    groundSize: 600,
    /** Window (in samples) for hinted nearest-point searches. */
    nearestWindow: 40,
    /** Start grid: distance of slot 0 behind the line and per-slot spacing (u). */
    gridStartBack: 8,
    gridSlotSpacing: 4.5,
    gridLateralOffset: 2.4,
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
  },
} as const;
