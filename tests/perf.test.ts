import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { FpsMonitor } from '../src/core/perf';

/**
 * FpsMonitor + adaptive resolution (PLAN.md §7 M8). All numbers come from
 * CONFIG.performance, so the tests follow whatever is tuned there.
 */

function pushFrames(monitor: FpsMonitor, frameMs: number, count: number): void {
  for (let i = 0; i < count; i++) monitor.push(frameMs / 1000);
}

/** Frames needed to fill the averaging window. */
const WINDOW = CONFIG.performance.fpsWindowFrames;

describe('FpsMonitor (M8)', () => {
  it('reports 0 fps before the first frame and the mean afterwards', () => {
    const monitor = new FpsMonitor();
    expect(monitor.fps).toBe(0);
    expect(monitor.avgFrameMs).toBe(0);

    pushFrames(monitor, 10, WINDOW);
    expect(monitor.avgFrameMs).toBeCloseTo(10, 5);
    expect(monitor.fps).toBeCloseTo(100, 3);
  });

  it('never changes resolution before the window is full (startup jank)', () => {
    const monitor = new FpsMonitor();
    // Pathological first frames: shader compiles, texture uploads.
    pushFrames(monitor, 500, WINDOW - 1);
    expect(monitor.recommendedDpr(2, 2)).toBe(2);
  });

  it('steps the pixel ratio down after a sustained slow trend', () => {
    const monitor = new FpsMonitor();
    const frameMs = CONFIG.performance.slowFrameMs + 5; // clearly slow
    const trendFrames = Math.ceil(CONFIG.performance.trendSec / (frameMs / 1000));
    pushFrames(monitor, frameMs, WINDOW + trendFrames);

    const next = monitor.recommendedDpr(2, 2);
    expect(next).toBeCloseTo(2 - CONFIG.performance.dprStep, 5);
    expect(next).toBeGreaterThanOrEqual(CONFIG.performance.minDpr);
  });

  it('steps back up towards the cap when there is headroom', () => {
    const monitor = new FpsMonitor();
    const frameMs = CONFIG.performance.fastFrameMs - 5; // clearly fast
    const trendFrames = Math.ceil(CONFIG.performance.trendSec / (frameMs / 1000));
    pushFrames(monitor, frameMs, WINDOW + trendFrames);

    expect(monitor.recommendedDpr(1.5, 2)).toBeCloseTo(1.5 + CONFIG.performance.dprStep, 5);
    // Already at the cap: stays there.
    expect(monitor.recommendedDpr(2, 2)).toBe(2);
  });

  it('respects the cool-down: no second change immediately after one', () => {
    const monitor = new FpsMonitor();
    const frameMs = CONFIG.performance.slowFrameMs + 5;
    const trendFrames = Math.ceil(CONFIG.performance.trendSec / (frameMs / 1000));
    pushFrames(monitor, frameMs, WINDOW + trendFrames);
    const first = monitor.recommendedDpr(2, 2);
    expect(first).toBeLessThan(2);

    // Still slow, but inside the cool-down window: ratio holds.
    pushFrames(monitor, frameMs, 10);
    expect(monitor.recommendedDpr(first, 2)).toBe(first);
  });

  it('holds the ratio steady between the fast and slow thresholds', () => {
    const monitor = new FpsMonitor();
    // 60 fps exactly: above fast, below slow - the dead band.
    const frameMs = (CONFIG.performance.fastFrameMs + CONFIG.performance.slowFrameMs) / 2;
    pushFrames(monitor, frameMs, WINDOW * 4);
    expect(monitor.recommendedDpr(1.75, 2)).toBe(1.75);
  });

  it('never drops below the configured floor', () => {
    const monitor = new FpsMonitor();
    const frameMs = CONFIG.performance.slowFrameMs * 4; // catastrophic
    // Fill + trend + enough cool-downs to walk all the way down.
    for (let round = 0; round < 10; round++) {
      const trendFrames = Math.ceil(CONFIG.performance.trendSec / (frameMs / 1000));
      pushFrames(monitor, frameMs, WINDOW + trendFrames);
      // Burn the cool-down with more slow frames.
      pushFrames(monitor, frameMs, Math.ceil(CONFIG.performance.coolDownSec / (frameMs / 1000)));
    }
    const next = monitor.recommendedDpr(CONFIG.performance.minDpr, 2);
    expect(next).toBe(CONFIG.performance.minDpr);
  });
});
