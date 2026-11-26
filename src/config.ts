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

  renderer: {
    fovDeg: 70,
    near: 0.1,
    far: 600,
    clearColor: 0x10141a,
    /** M1 demo cube spin speeds (rad/s). */
    demoCubeSpinX: 0.6,
    demoCubeSpinY: 0.9,
  },
} as const;
