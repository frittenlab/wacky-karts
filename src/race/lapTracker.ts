/**
 * Checkpoint and lap tracking for one kart (PLAN.md §4.5). Pure logic.
 *
 * Checkpoints are evenly spaced normalized arc positions t = k/N along the
 * closed track spline; checkpoint 0 is the start line. A checkpoint counts
 * as passed only when the kart's arc position wraps past it in the forward
 * direction, and checkpoints must be passed in order - so cutting, reversing
 * over the line or wobbling back and forth cannot inflate the lap count.
 */

/** Events produced by one tracker update. */
export interface LapEvents {
  /** A checkpoint was passed (including the start line). */
  passedCheckpoint: boolean;
  /** The start line was crossed for the first time (lap 1 began). */
  lapStarted: boolean;
  /** A full lap was completed (all checkpoints passed, line crossed). */
  lapCompleted: boolean;
  /** The final lap was completed; the tracker is now finished. */
  finished: boolean;
}

const NO_EVENTS: LapEvents = {
  passedCheckpoint: false,
  lapStarted: false,
  lapCompleted: false,
  finished: false,
};

/** x mod 1, always in [0,1). */
function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}

/** Signed shortest circular distance from a to b, in (-0.5, 0.5]. */
function circularDelta(a: number, b: number): number {
  const d = mod1(b - a);
  return d > 0.5 ? d - 1 : d;
}

export class LapTracker {
  readonly totalLaps: number;
  readonly checkpointCount: number;

  /** Laps fully completed. */
  lapsCompleted = 0;
  /** Checkpoint index that must be passed next. */
  nextCheckpoint = 0;
  /** True once the final lap has been completed. */
  finished = false;

  /**
   * Forward arc progress in laps, relative to the start line: negative while
   * behind the line (grid slots), 0 at the line, +1 per lap completed.
   * Increases while driving forward, decreases while reversing - unlike
   * `lap + t` it never jumps when the kart reverses across the start line,
   * and it makes grid-order standings correct before the race starts.
   */
  progress = 0;

  /** Times the start line was crossed forward (first one starts lap 1). */
  private crossings = 0;
  /** Previous position relative to the next checkpoint, in [0,1). */
  private prevU = 0;
  private lastT = 0;

  constructor(totalLaps: number, checkpointCount: number, initialT = 0) {
    if (totalLaps < 1) throw new Error('LapTracker needs at least 1 lap');
    if (checkpointCount < 2) throw new Error('LapTracker needs at least 2 checkpoints');
    this.totalLaps = totalLaps;
    this.checkpointCount = checkpointCount;
    this.lastT = initialT;
    this.prevU = mod1(initialT);
    // Line-relative seed: a kart at t=0.97 is 0.03 behind the line.
    this.progress = circularDelta(0, initialT);
  }

  /** Lap number for HUD display, 1-based and clamped to [1, totalLaps]. */
  get currentLap(): number {
    return Math.max(1, Math.min(this.crossings, this.totalLaps));
  }

  /** True during the last lap of the race. */
  get onFinalLap(): boolean {
    return !this.finished && this.crossings === this.totalLaps;
  }

  /**
   * Advance the tracker. `t` is the kart's normalized arc position [0,1).
   * Call once per simulation tick with a freshly queried position.
   */
  update(t: number): LapEvents {
    if (this.finished) {
      this.lastT = t;
      return { ...NO_EVENTS };
    }

    // Accumulate signed progress (handles the 1->0 wrap correctly).
    const du = circularDelta(this.lastT, t);
    this.progress += du;
    this.lastT = t;

    // Detect a forward pass of the next checkpoint: the position relative
    // to the checkpoint wraps from just below 1 to just above 0. The
    // movement must be forward - a backward step (reversing, or the M9
    // respawn teleport behind the fall point) crossing the point half a
    // lap from the checkpoint produces the same wrap and must not count.
    const u = mod1(t - this.nextCheckpoint / this.checkpointCount);
    const events = { ...NO_EVENTS };
    if (du >= 0 && this.prevU > 0.5 && u <= 0.5) {
      this.passCheckpoint(t, events);
    }
    this.prevU = u;
    return events;
  }

  private passCheckpoint(t: number, events: LapEvents): void {
    events.passedCheckpoint = true;

    if (this.nextCheckpoint === 0) {
      this.crossings++;
      if (this.crossings === 1) {
        events.lapStarted = true;
      } else {
        this.lapsCompleted = this.crossings - 1;
        events.lapCompleted = true;
        if (this.lapsCompleted >= this.totalLaps) {
          this.finished = true;
          events.finished = true;
        }
      }
    }

    this.nextCheckpoint = (this.nextCheckpoint + 1) % this.checkpointCount;
    // Recompute the relative position for the new next checkpoint so a
    // freshly armed checkpoint does not mis-detect a wrap on the next tick.
    this.prevU = mod1(t - this.nextCheckpoint / this.checkpointCount);
  }
}
