import { CONFIG } from '../config/sim';

/**
 * Frame-time monitor and adaptive-resolution advisor (PLAN.md §7 M8).
 * Pure logic, no rendering: the frame loop feeds it per-frame deltas and
 * the renderer asks for the recommended device pixel ratio.
 *
 * The ratio only moves in discrete steps, after a sustained trend and with
 * a cool-down, so a single slow frame (tab switch, shader compile) never
 * makes resolution oscillate.
 */
export class FpsMonitor {
  /** Rolling frame-time window (seconds), oldest first. */
  private readonly window: number[] = [];
  private windowSum = 0;
  /** Seconds continuously above the slow threshold (resolution too high). */
  private slowFor = 0;
  /** Seconds continuously below the fast threshold (headroom available). */
  private fastFor = 0;
  /** Seconds until the ratio may change again. */
  private coolDown = 0;
  private lastFrameSec = 0;

  /** Record one rendered frame. `dt` is the real frame delta in seconds. */
  push(dt: number): void {
    if (this.window.length === CONFIG.performance.fpsWindowFrames) {
      this.windowSum -= this.window.shift()!;
    }
    this.window.push(dt);
    this.windowSum += dt;
    this.lastFrameSec = dt;

    if (this.coolDown > 0) {
      this.coolDown = Math.max(0, this.coolDown - dt);
      return;
    }
    // Trends are only evaluated once the window is full, so startup jank
    // (shader compilation, first texture uploads) is ignored.
    if (this.window.length < CONFIG.performance.fpsWindowFrames) return;

    const avgMs = this.avgFrameMs;
    if (avgMs > CONFIG.performance.slowFrameMs) {
      this.slowFor += dt;
      this.fastFor = 0;
    } else if (avgMs < CONFIG.performance.fastFrameMs) {
      this.fastFor += dt;
      this.slowFor = 0;
    } else {
      this.slowFor = 0;
      this.fastFor = 0;
    }
  }

  /** Mean frame time over the window (ms); 0 before the first frame. */
  get avgFrameMs(): number {
    if (this.window.length === 0) return 0;
    return (this.windowSum / this.window.length) * 1000;
  }

  /** Smoothed frames per second; 0 before the first frame. */
  get fps(): number {
    if (this.window.length === 0) return 0;
    return 1 / (this.windowSum / this.window.length);
  }

  /** Length of the last recorded frame (seconds). */
  get lastFrame(): number {
    return this.lastFrameSec;
  }

  /**
   * Recommended device pixel ratio for the next frames: steps down while
   * frames are consistently slow, back up towards `cap` when there is
   * headroom. Returns `current` when no change is warranted.
   */
  recommendedDpr(current: number, cap: number): number {
    if (this.coolDown > 0) return current;
    const { dprStep, minDpr, trendSec } = CONFIG.performance;
    if (this.slowFor >= trendSec && current > minDpr) {
      this.armCoolDown();
      return Math.max(minDpr, current - dprStep);
    }
    if (this.fastFor >= trendSec && current < cap) {
      this.armCoolDown();
      return Math.min(cap, current + dprStep);
    }
    return current;
  }

  private armCoolDown(): void {
    this.slowFor = 0;
    this.fastFor = 0;
    this.coolDown = CONFIG.performance.coolDownSec;
  }
}
