/**
 * Drift + mini-turbo charge (PLAN.md §4.2). Pure logic, no three.js.
 *
 * A drift starts when the drift key is held with enough steer and speed
 * (above CONFIG.drift thresholds, passed in by the owner). Charge builds
 * while the drift is held; releasing the key fires a boost whose duration
 * depends on the highest level reached. Thresholds are constructor
 * arguments so tests can use exact, hand-picked numbers.
 */

export type DriftLevel = 0 | 1 | 2 | 3;

/** Result of an ended drift: the level reached and the boost it grants. */
export interface DriftRelease {
  level: DriftLevel;
  /** Boost seconds; 0 when the drift ended below level 1. */
  boostSec: number;
}

export class DriftCharge {
  private charge = 0;
  private held = false;
  /** Locked drift direction at drift start: +1 right, -1 left, 0 none. */
  direction = 0;

  constructor(
    private readonly levelChargeSec: readonly [number, number, number],
    private readonly levelBoostSec: readonly [number, number, number],
    private readonly minSpeedRatio: number,
    private readonly minSteer: number,
  ) {}

  /** True while a drift is being held. */
  get active(): boolean {
    return this.held;
  }

  /** Highest mini-turbo level reached by the current charge. */
  get level(): DriftLevel {
    let level: DriftLevel = 0;
    // -epsilon: n ticks of 1/n s must count as a full second.
    for (const threshold of this.levelChargeSec) {
      if (this.charge >= threshold - 1e-9) level = (level + 1) as DriftLevel;
    }
    return level;
  }

  /** Charge progress towards level 3, clamped to [0, 1]. */
  get chargeFraction(): number {
    const max = this.levelChargeSec[2]!;
    return Math.max(0, Math.min(1, this.charge / max));
  }

  /**
   * Advance one tick. Returns a DriftRelease when a drift ended on this
   * tick (key released or speed dropped below the threshold), else null.
   */
  update(dt: number, driftHeld: boolean, steer: number, speedRatio: number): DriftRelease | null {
    if (this.held) {
      if (!driftHeld || speedRatio < this.minSpeedRatio) return this.end();
      this.charge += dt;
      return null;
    }
    if (driftHeld && Math.abs(steer) >= this.minSteer && speedRatio >= this.minSpeedRatio) {
      this.held = true;
      this.direction = Math.sign(steer);
      this.charge = 0;
    }
    return null;
  }

  /** Drop all state (kart reset); no boost is granted. */
  reset(): void {
    this.held = false;
    this.charge = 0;
    this.direction = 0;
  }

  private end(): DriftRelease {
    const level = this.level;
    const boostSec = level >= 1 ? this.levelBoostSec[level - 1]! : 0;
    this.held = false;
    this.charge = 0;
    this.direction = 0;
    return { level, boostSec };
  }
}
