import { CONFIG } from '../config';
import type { Kart, KartInput, TrackQuery } from '../kart/Kart';
import { surfaceHeightAt } from '../track/surface';
import { LapTracker, type LapEvents } from './lapTracker';

/** One race from countdown to the last kart finishing (PLAN.md §4.5, §4.7). */

/** x mod 1, always in [0,1). */
function mod1(x: number): number {
  return ((x % 1) + 1) % 1;
}

/** Signed shortest circular distance from a to b, in (-0.5, 0.5]. */
function circularDelta(a: number, b: number): number {
  const d = mod1(b - a);
  return d > 0.5 ? d - 1 : d;
}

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

  // --- Containment self-check (M9) ------------------------------------------
  // Invariant violations counted every tick, read by the tests and the
  // F4 smoke checks. Falling / respawning karts are exempt: they are
  // outside the boundary by design while tumbling or being rescued.

  private escapeTicks = 0;
  private worstOvershootU = 0;
  private surfaceTicks = 0;
  private worstSurfaceGapU = 0;

  /** Ticks any kart spent beyond the wall boundary on a walled section. */
  get containmentEscapes(): number {
    return this.escapeTicks;
  }

  /** Worst lateral overshoot beyond the boundary seen (u). */
  get containmentWorstOvershoot(): number {
    return this.worstOvershootU;
  }

  /** Ticks any grounded kart's wheels were > 0.5 u off the drivable surface. */
  get containmentSurfaceErrors(): number {
    return this.surfaceTicks;
  }

  /** Worst wheels-to-surface gap seen while grounded (u). */
  get containmentWorstSurfaceGap(): number {
    return this.worstSurfaceGapU;
  }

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
      this.updateKartState(dt, kart, state, karts, track);
      if (!state.tracker.finished) allFinished = false;
    }

    this.resolveCollisions(karts);

    // Kart-vs-kart pushes can shove a kart across a wall line; re-clamp
    // after collision resolution so containment holds (M9).
    for (const kart of karts) {
      kart.enforceWalls(track);
    }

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
        // Falling / frozen / blink-invulnerable karts do not collide (M9).
        if (a.falling || a.respawning || a.invulnerable) continue;
        if (b.falling || b.respawning || b.invulnerable) continue;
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
        // Weight-weighted share (M14): the heavier kart moves less. The
        // shares are momentum splits and always sum to 2, so the pair
        // still separates by exactly (diameter - dist).
        const wA = a.stats.weightMul;
        const wB = b.stats.weightMul;
        const shareA = (2 * wB) / (wA + wB);
        const shareB = (2 * wA) / (wA + wB);
        a.x -= nx * push * shareA;
        a.z -= nz * push * shareA;
        b.x += nx * push * shareB;
        b.z += nz * push * shareB;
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

  private updateKartState(
    dt: number,
    kart: Kart,
    state: KartRaceState,
    karts: readonly Kart[],
    track: TrackQuery,
  ): void {
    // A fresh fall: plan the respawn point now, from the checkpoint state
    // only Race knows about (M9). The kart tumbles for ~1 s meanwhile.
    if (kart.justFell) this.planRespawn(kart, state, karts, track);

    // Height matters on bridge tracks (M11): without it a kart on the upper
    // road could re-associate with the lower road at the crossing.
    const nearest = track.nearest(kart.x, kart.z, state.nearestHint, kart.y);
    state.nearestHint = nearest.index;

    // Containment self-check (M9, see getters above). Dev/test builds only:
    // Vite statically replaces import.meta.env.DEV / MODE, so esbuild's
    // minifier dead-code eliminates the block from production bundles
    // (vitest runs with MODE === 'test', the Playwright dev server with
    // DEV). Falling / respawning karts are exempt: they are outside the
    // boundary by design while tumbling or being rescued.
    if (
      (import.meta.env.DEV || import.meta.env.MODE === 'test') &&
      !kart.falling &&
      !kart.respawning
    ) {
      const boundary = nearest.width / 2 + CONFIG.track.wallMargin;
      if (track.wallAt(nearest.t, nearest.route) && Math.abs(nearest.lateral) > boundary + 0.5) {
        this.escapeTicks++;
        this.worstOvershootU = Math.max(this.worstOvershootU, Math.abs(nearest.lateral) - boundary);
      }
      if (!kart.airborne) {
        let gap = Math.abs(kart.y - surfaceHeightAt(track.offroadSurface, nearest));
        if (gap > 0.5) {
          // The drivable surface is piecewise - one patch per spline
          // sample. Where a steep off-road blend meets tight curvature,
          // adjacent patches differ by more than the tolerance and a
          // kart crossing the patch boundary matches either side for a
          // tick (M11 upper switchbacks; M12 dune ledge descent), with
          // the ground clamp's y feedback dithering the sample choice
          // exactly on the cost-equidistant boundary. Accept the near
          // flank patches on both sides; only a kart standing on no
          // nearby patch is off the surface. At a fork overlap the kart
          // can stand on the OTHER route's road - branches sit a hair
          // above the main road at the seam (M11) - while this
          // association still reads the main loop, so accept any
          // route's nearest patch too (M12).
          for (const step of [-2, -1, 1, 2]) {
            const patchY = track.patchSurfaceAt(nearest, kart.x, kart.z, step);
            if (patchY !== null) gap = Math.min(gap, Math.abs(kart.y - patchY));
          }
          gap = Math.min(gap, track.nearestRoutePatchGapU(kart.x, kart.z, kart.y));
        }
        if (gap > 0.5) {
          this.surfaceTicks++;
          this.worstSurfaceGapU = Math.max(this.worstSurfaceGapU, gap);
        }
      }
    }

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

  /**
   * Respawn planning (M9, M11): the kart reappears on the centre line of the
   * last checkpoint segment it passed, at least `respawnPullbackU` behind the
   * fall point, nudged forward until it does not overlap another kart. Because
   * the LapTracker only advances on signed forward movement, falling can never
   * have advanced a checkpoint or lap.
   *
   * M11: a kart that fell on a branch respawns on that branch - the pull-back
   * runs along the branch, and the main-loop checkpoint candidate is skipped
   * (its arc position is main-loop geometry, which need not even be inside
   * the join window).
   */
  private planRespawn(
    kart: Kart,
    state: KartRaceState,
    karts: readonly Kart[],
    track: TrackQuery,
  ): void {
    const n = state.tracker.checkpointCount;
    const lastCp = (state.tracker.nextCheckpoint - 1 + n) % n;
    const cpT = lastCp / n;
    const back = track.pullBack(kart.fallT, kart.routeIndex, CONFIG.fall.respawnPullbackU);
    let t: number;
    let route: number;
    if (kart.routeIndex > 0) {
      t = back.t;
      route = back.route;
    } else {
      const pullbackT = back.t;
      // Whichever candidate sits further behind the fall point wins.
      t = circularDelta(cpT, kart.fallT) >= circularDelta(pullbackT, kart.fallT) ? cpT : pullbackT;
      route = 0;
    }

    const step = CONFIG.fall.respawnClearRadiusU / track.lengthU;
    let respawnT = t;
    for (let i = 0; i < 20 && this.respawnOverlaps(respawnT, route, karts, kart, track); i++) {
      respawnT = mod1(respawnT + step);
    }

    const p = track.pointAt(respawnT, route);
    const heading = Math.atan2(p.tangent.x, p.tangent.z);
    // The respawn point can sit half a lap from the kart's hint, so the
    // hinted search would discard it as stale and go global - ask for the
    // global nearest directly, with height so crossing sections resolve.
    const nearest = track.nearest(p.pos.x, p.pos.z, undefined, p.pos.y);
    kart.setRespawnPoint(p.pos.x, p.pos.y, p.pos.z, heading, nearest.index, nearest.route);
  }

  /** True when a kart would spawn on top of the point at arc position t. */
  private respawnOverlaps(
    t: number,
    route: number,
    karts: readonly Kart[],
    self: Kart,
    track: TrackQuery,
  ): boolean {
    const p = track.pointAt(t, route);
    const r = CONFIG.fall.respawnClearRadiusU;
    for (const other of karts) {
      if (other === self || other.respawning) continue;
      const dx = other.x - p.pos.x;
      const dz = other.z - p.pos.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }
}
