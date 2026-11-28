import { describe, expect, it } from 'vitest';
import { LapTracker, type LapEvents } from '../src/race/lapTracker';

const TOTAL_LAPS = 3;
const CHECKPOINTS = 8; // checkpoints at t = k/8

function noEvents(): LapEvents {
  return { passedCheckpoint: false, lapStarted: false, lapCompleted: false, finished: false };
}

/**
 * A tiny position simulator with continuity: holds the current normalized
 * arc position t and feeds the tracker one step per move, like a kart tick.
 * Starting at t = 0.97 (a grid slot), each full lap of distance crosses the
 * start line 0.03 into the drive and ends back at t = 0.97.
 */
function makeSim(startT: number, totalLaps = TOTAL_LAPS) {
  const tracker = new LapTracker(totalLaps, CHECKPOINTS, startT);
  const sim = {
    tracker,
    t: startT,
    /** Drive `steps` ticks of `delta` (negative = reversing); returns the
     *  union of all events that fired along the way. */
    drive(delta: number, steps: number): LapEvents {
      const fired = noEvents();
      for (let i = 0; i < steps; i++) {
        sim.t = (((sim.t + delta) % 1) + 1) % 1;
        const events = tracker.update(sim.t);
        fired.passedCheckpoint ||= events.passedCheckpoint;
        fired.lapStarted ||= events.lapStarted;
        fired.lapCompleted ||= events.lapCompleted;
        fired.finished ||= events.finished;
      }
      return fired;
    },
    /** Drive exactly once around the track (back to the same t). */
    driveLap(): LapEvents {
      return sim.drive(0.004, 250);
    },
  };
  return sim;
}

describe('LapTracker', () => {
  it('starts lap 1 on the first line crossing without completing a lap', () => {
    const sim = makeSim(0.97); // grid slot behind the start line
    const events = sim.driveLap();
    expect(events.lapStarted).toBe(true);
    expect(events.lapCompleted).toBe(false);
    expect(sim.tracker.lapsCompleted).toBe(0);
    expect(sim.tracker.currentLap).toBe(1);
    expect(sim.tracker.nextCheckpoint).toBe(0); // waiting for the line again
    expect(sim.tracker.progress).toBeCloseTo(0.97, 2); // one lap from 0.03 behind
  });

  it('counts a lap only when the line is crossed with all checkpoints passed', () => {
    const sim = makeSim(0.97);
    sim.driveLap(); // start lap 1; ends at t=0.97, just behind the line
    expect(sim.tracker.lapsCompleted).toBe(0);
    expect(sim.tracker.nextCheckpoint).toBe(0);

    // Cross the line: lap 1 completes (every checkpoint was passed).
    const events = sim.drive(0.004, 10);
    expect(events.lapCompleted).toBe(true);
    expect(sim.tracker.lapsCompleted).toBe(1);
    expect(sim.tracker.currentLap).toBe(2);
  });

  it('finishes after exactly totalLaps completed laps', () => {
    const sim = makeSim(0.97);
    sim.driveLap(); // start lap 1
    expect(sim.tracker.finished).toBe(false);

    sim.driveLap(); // lap 1
    expect(sim.tracker.lapsCompleted).toBe(1);
    expect(sim.tracker.onFinalLap).toBe(false);

    sim.driveLap(); // lap 2
    expect(sim.tracker.onFinalLap).toBe(true);

    const events = sim.driveLap(); // lap 3
    expect(events.finished).toBe(true);
    expect(sim.tracker.lapsCompleted).toBe(3);
    expect(sim.tracker.finished).toBe(true);
    expect(sim.tracker.currentLap).toBe(3);

    // Further updates are no-ops.
    const after = sim.tracker.update(0.5);
    expect(after.finished).toBe(false);
    expect(sim.tracker.lapsCompleted).toBe(3);
  });

  it('reversing over the line and driving forward again grants no extra lap', () => {
    const sim = makeSim(0.97);
    sim.driveLap(); // start lap 1
    sim.drive(0.004, 10); // cross the line: lap 1 completed, t ~ 0.01
    expect(sim.tracker.lapsCompleted).toBe(1);

    // Reverse back over the start line (t wraps below 0 -> ~0.97).
    sim.drive(-0.004, 10);
    expect(sim.tracker.lapsCompleted).toBe(1);

    // Drive forward over the line again - the exploit attempt. The line is
    // ignored because the checkpoint sequence restarted at cp 1.
    sim.drive(0.004, 20);
    expect(sim.tracker.lapsCompleted).toBe(1);
    expect(sim.tracker.nextCheckpoint).toBe(1);

    // Drive almost a full lap: checkpoints 1-7 pass, but no lap yet.
    sim.drive(0.004, 230);
    expect(sim.tracker.lapsCompleted).toBe(1);
    expect(sim.tracker.nextCheckpoint).toBe(0);

    // Only the proper line crossing after the full sequence counts lap 2.
    sim.drive(0.004, 10);
    expect(sim.tracker.lapsCompleted).toBe(2);
  });

  it('a backward step across the half-lap point does not pass a checkpoint (M9)', () => {
    // Kart whose next checkpoint is the start line (t=0); the point half a
    // lap from it is t=0.5. The M9 respawn teleport lands the kart a few
    // units behind its fall point - crossing t=0.5 backwards must not be
    // mistaken for a forward line crossing.
    const sim = makeSim(0.51);
    sim.drive(-0.013, 1);
    expect(sim.tracker.nextCheckpoint).toBe(0);
    expect(sim.tracker.lapsCompleted).toBe(0);
    expect(sim.tracker.currentLap).toBe(1);

    // Repeated small backwards steps never advance the checkpoint either.
    sim.drive(-0.004, 20);
    expect(sim.tracker.nextCheckpoint).toBe(0);

    // Driving forward across t=0.5 again is also not a line crossing.
    sim.drive(0.004, 10);
    expect(sim.tracker.nextCheckpoint).toBe(0);
    expect(sim.tracker.lapsCompleted).toBe(0);
  });

  it('progress is line-relative: it increases forward and decreases when reversing', () => {
    const sim = makeSim(0.5);
    expect(sim.tracker.progress).toBeCloseTo(0.5, 5); // halfway around
    sim.drive(0.004, 100);
    expect(sim.tracker.progress).toBeCloseTo(0.9, 5);

    sim.drive(-0.004, 50);
    expect(sim.tracker.progress).toBeCloseTo(0.7, 5);

    // Reversing across the line must not inflate progress.
    const sim2 = makeSim(0.01);
    sim2.drive(-0.004, 10); // back over the line
    expect(sim2.tracker.progress).toBeCloseTo(-0.03, 5);
  });

  it('starts with negative progress behind the start line (grid order)', () => {
    // A grid slot 0.03 behind the line: pole seeds ahead of deeper slots.
    const pole = new LapTracker(3, 8, 0.99);
    const last = new LapTracker(3, 8, 0.94);
    expect(pole.progress).toBeCloseTo(-0.01, 5);
    expect(last.progress).toBeCloseTo(-0.06, 5);
    expect(pole.progress).toBeGreaterThan(last.progress);
  });

  it('advances at most one checkpoint per tick, even when cutting', () => {
    const sim = makeSim(0.97);
    sim.driveLap(); // start lap 1
    sim.drive(0.004, 10); // cross the line; nextCheckpoint = 1
    expect(sim.tracker.nextCheckpoint).toBe(1);

    // "Teleport" 0.3 forward, jumping over several checkpoints.
    sim.drive(0.3, 1);
    expect(sim.tracker.nextCheckpoint).toBe(2); // advanced by exactly one

    // Continuing normally does not let the skipped checkpoints count.
    sim.drive(0.004, 10);
    expect(sim.tracker.nextCheckpoint).toBe(2);
  });

  it('rejects invalid constructor arguments', () => {
    expect(() => new LapTracker(0, 8)).toThrow();
    expect(() => new LapTracker(3, 1)).toThrow();
  });
});
