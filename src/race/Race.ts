import { CONFIG } from '../config';
import type { Kart, KartInput, TrackQuery } from '../kart/Kart';
import { LapTracker, type LapEvents } from './lapTracker';

/** One race from countdown to the last kart finishing (PLAN.md §4.5, §4.7). */

export type RacePhase = 'countdown' | 'racing' | 'finished';

/** Per-kart race state used for timing, standings and the HUD. */
export interface KartRaceState {
  readonly kart: Kart;
  readonly tracker: LapTracker;
  /** Nearest-sample hint for this kart's track queries. */
  nearestHint: number;
  /** Race time when the current lap started (s since GO). */
  lapStartTime: number;
  /** Best completed lap time (s), or null before the first lap is done. */
  bestLap: number | null;
  /** Total race time at finish (s), or null while racing. */
  finishTime: number | null;
  /** Seconds spent pointing against the track direction (wrong-way timer). */
  wrongWayFor: number;
  /** Lap times of completed laps, for the results screen. */
  readonly lapTimes: number[];
  /** Throttle state on the previous tick, for start-boost edge detection. */
  prevThrottle: number;
  /** Armed by a well-timed accelerate press during the countdown. */
  startBoostArmed: boolean;
}

/** A row in the standings, sorted best first. */
export interface Standing {
  readonly kart: Kart;
  position: number;
  lap: number;
  progress: number;
  finished: boolean;
  finishTime: number | null;
  bestLap: number | null;
}

/** Sort key extracted from a kart's race state; pure, unit-testable. */
export interface StandingKey {
  finished: boolean;
  finishTime: number | null;
  progress: number;
}

/**
 * Race position rule (PLAN.md §4.5): finished karts first, ordered by finish
 * time; then everyone else by forward arc progress, descending.
 */
export function compareStandings(a: StandingKey, b: StandingKey): number {
  if (a.finished && b.finished) {
    return (a.finishTime ?? 0) - (b.finishTime ?? 0);
  }
  if (a.finished !== b.finished) return a.finished ? -1 : 1;
  return b.progress - a.progress;
}

export class Race {
  phase: RacePhase = 'countdown';
  /** Elapsed countdown time (s); the race itself starts at GO. */
  countdownElapsed = 0;
  /** Race time since GO (s). */
  time = 0;
  /** Seconds since GO became visible, for the GO! banner. */
  goBannerFor = 0;

  private readonly states = new Map<number, KartRaceState>();

  /** Kart-id pairs overlapping after the last collision pass ("a:b", a < b). */
  private touchingPairs = new Set<string>();

  constructor(
    karts: readonly Kart[],
    totalLaps: number,
    /** Starting arc position of each kart (grid slot), aligned with `karts`. */
    initialT: readonly number[],
  ) {
    if (initialT.length !== karts.length) {
      throw new Error('Race: karts and initialT must have the same length');
    }
    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      this.states.set(kart.id, {
        kart,
        tracker: new LapTracker(totalLaps, CONFIG.race.checkpointCount, initialT[i]!),
        nearestHint: 0,
        lapStartTime: 0,
        bestLap: null,
        finishTime: null,
        wrongWayFor: 0,
        lapTimes: [],
        prevThrottle: 0,
        startBoostArmed: false,
      });
    }
  }

  /** Race state of one kart (positions, laps, timing). */
  stateOf(kart: Kart): KartRaceState {
    const state = this.states.get(kart.id);
    if (!state) throw new Error(`Race: unknown kart id ${kart.id}`);
    return state;
  }

  /**
   * What the HUD countdown should show: 3/2/1 during the countdown, 'GO'
   * for a moment after the start, then null.
   */
  countdownDisplay(): number | 'GO' | null {
    if (this.phase === 'countdown') {
      // +epsilon guards against 60 x (1/60) accumulating to 0.999...9.
      const shown = CONFIG.race.countdownSec - Math.floor(this.countdownElapsed + 1e-9);
      return Math.max(1, shown);
    }
    if (this.goBannerFor < CONFIG.race.goBannerSec) return 'GO';
    return null;
  }

  /**
   * Advance the race by one fixed tick. `inputs[i]` drives `karts[i]`.
   * Lap timing, finish detection and wrong-way state update as side effects.
   */
  update(
    dt: number,
    karts: readonly Kart[],
    inputs: readonly KartInput[],
    track: TrackQuery,
  ): void {
    if (this.phase === 'finished') return;

    if (this.phase === 'countdown') {
      this.updateCountdown(dt, karts, inputs);
      return;
    }

    this.time += dt;
    if (this.goBannerFor < CONFIG.race.goBannerSec) this.goBannerFor += dt;

    let allFinished = true;
    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      const input = inputs[i] ?? { throttle: 0, steer: 0, drift: false, useItem: false };
      const state = this.stateOf(kart);

      if (state.tracker.finished) {
        // Finished karts coast to a stop (AI/player control is released).
        kart.update(dt, { throttle: 0, steer: 0, drift: false, useItem: false }, track);
        continue;
      }

      kart.update(dt, input, track);
      this.updateKartState(dt, kart, state, track);
      if (!state.tracker.finished) allFinished = false;
    }

    this.resolveCollisions(karts);

    if (allFinished) this.phase = 'finished';
  }

  /**
   * Kart-vs-kart collision (PLAN.md §4.2): circles of CONFIG.collision.radius,
   * both karts pushed apart by half the overlap, both lose a fraction of
   * speed. O(n^2) is fine for 8 karts.
   *
   * The speed loss applies only when a bump *begins* (the pair was not
   * touching after the previous tick). Sapping a flat fraction every tick
   * while overlapped creates a lock: a trailing kart pressing the leader
   * cancels the leader's throttle gain each tick, pinning both at crawl
   * speed indefinitely. With entry-only loss, sustained contact instead
   * behaves like bump-drafting: the push-apart transfers position, and
   * both karts keep accelerating.
   */
  private resolveCollisions(karts: readonly Kart[]): void {
    const diameter = CONFIG.collision.radius * 2;
    const touchingNow = new Set<string>();
    for (let i = 0; i < karts.length; i++) {
      for (let j = i + 1; j < karts.length; j++) {
        const a = karts[i]!;
        const b = karts[j]!;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const distSq = dx * dx + dz * dz;
        if (distSq >= diameter * diameter || distSq === 0) continue;
        const key = `${a.id}:${b.id}`;
        touchingNow.add(key);
        const dist = Math.sqrt(distSq);
        const push = (diameter - dist) / 2;
        const nx = dx / dist;
        const nz = dz / dist;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
        if (!this.touchingPairs.has(key)) {
          const loss = 1 - CONFIG.collision.speedLoss;
          a.speed *= loss;
          b.speed *= loss;
        }
      }
    }
    this.touchingPairs = touchingNow;
  }

  /** Standings, best first (position 1 = leader). */
  standings(karts: readonly Kart[]): Standing[] {
    const rows: Standing[] = karts.map((kart) => {
      const state = this.stateOf(kart);
      return {
        kart,
        position: 0,
        lap: state.tracker.currentLap,
        progress: state.tracker.progress,
        finished: state.tracker.finished,
        finishTime: state.finishTime,
        bestLap: state.bestLap,
      };
    });
    rows.sort((a, b) =>
      compareStandings(
        { finished: a.finished, finishTime: a.finishTime, progress: a.progress },
        { finished: b.finished, finishTime: b.finishTime, progress: b.progress },
      ),
    );
    rows.forEach((row, i) => {
      row.position = i + 1;
    });
    return rows;
  }

  /** True while the kart with this state is driving the wrong way. */
  wrongWay(state: KartRaceState): boolean {
    return state.wrongWayFor >= CONFIG.race.wrongWaySeconds;
  }

  private updateCountdown(dt: number, karts: readonly Kart[], inputs: readonly KartInput[]): void {
    this.countdownElapsed += dt;
    const windowOpen = this.countdownElapsed >= CONFIG.race.startBoostWindowOpenSec;

    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      const input = inputs[i];
      const state = this.stateOf(kart);
      if (!input) continue;

      // Rising edge of throttle during the countdown arms the start boost -
      // but only if the press happens inside the window (from "2" onwards).
      // Pressing early does nothing, even if the key is still held (§4.2).
      if (state.prevThrottle <= 0 && input.throttle > 0) {
        if (windowOpen) state.startBoostArmed = true;
      }
      state.prevThrottle = input.throttle;
    }

    if (this.countdownElapsed >= CONFIG.race.countdownSec) {
      this.phase = 'racing';
      this.time = 0;
      this.goBannerFor = 0;
      for (const kart of karts) {
        const state = this.stateOf(kart);
        if (state.startBoostArmed) kart.boost(CONFIG.race.startBoostDuration);
      }
    }
  }

  private updateKartState(dt: number, kart: Kart, state: KartRaceState, track: TrackQuery): void {
    const nearest = track.nearest(kart.x, kart.z, state.nearestHint);
    state.nearestHint = nearest.index;

    const events: LapEvents = state.tracker.update(nearest.t);
    if (events.lapStarted) {
      // Lap 1 is timed from GO, not from the line (the grid sits behind it).
      state.lapStartTime = this.time;
    }
    if (events.lapCompleted) {
      const lapTime = this.time - state.lapStartTime;
      state.lapTimes.push(lapTime);
      state.bestLap = state.bestLap === null ? lapTime : Math.min(state.bestLap, lapTime);
      state.lapStartTime = this.time;
    }
    if (events.finished) {
      state.finishTime = this.time;
    }

    // Wrong-way detection: heading vs spline tangent (§4.5).
    const fx = Math.sin(kart.heading);
    const fz = Math.cos(kart.heading);
    const aligned = fx * nearest.tangent.x + fz * nearest.tangent.z;
    if (aligned < 0 && Math.abs(kart.speed) > 0.5) {
      state.wrongWayFor += dt;
    } else {
      state.wrongWayFor = 0;
    }
  }
}
