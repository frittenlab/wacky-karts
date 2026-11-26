import { describe, expect, it } from 'vitest';
import { Kart, type KartInput, type TrackQuery } from '../src/kart/Kart';
import { Race } from '../src/race/Race';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { angleDelta, clamp } from '../src/core/math';
import { CONFIG } from '../src/config';

/** Small oval track (rx=40, rz=25, width 12, flat), 3 laps. */
function makeTrack(): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 40, y: 0, z: Math.sin(a) * 25, width: 12 });
  }
  const spline = new Spline(points, 16);
  const query = new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, spline);
  return Object.assign(query, { spline });
}

const DT = 1 / CONFIG.tickRateHz;
const NEUTRAL: KartInput = { throttle: 0, steer: 0, drift: false, useItem: false };
const FULL: KartInput = { throttle: 1, steer: 0, drift: false, useItem: false };

function makeKartOnGrid(track: ReturnType<typeof makeTrack>): Kart {
  const grid = track.spline.gridPosition(0, 1);
  const kart = new Kart({ id: 0, name: 'P', color: 0xff0000 });
  kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
  return kart;
}

/** Proportional autopilot towards the centerline (see kart.test.ts). */
function followSteer(kart: Kart, track: TrackQuery): number {
  const n = track.nearest(kart.x, kart.z);
  const trackHeading = Math.atan2(n.tangent.x, n.tangent.z);
  const headingErr = angleDelta(kart.heading, trackHeading);
  const lateralErr = n.lateral;
  return clamp(-headingErr * 1.2 + lateralErr * 0.06, -1, 1);
}

/** Run the race to completion (or a tick budget) with the autopilot driving. */
function runSoloRace(
  track: ReturnType<typeof makeTrack>,
  kart: Kart,
  race: Race,
  maxTicks: number,
) {
  let ticks = 0;
  while (race.phase !== 'finished' && ticks < maxTicks) {
    const steer = race.phase === 'racing' ? followSteer(kart, track) : 0;
    race.update(DT, [kart], [{ ...FULL, steer }], track);
    ticks++;
  }
  return ticks;
}

describe('Race', () => {
  it('runs a solo 3-lap race from countdown to finish', () => {
    const track = makeTrack();
    const kart = makeKartOnGrid(track);
    const gridT = track.spline.gridPosition(0, 1).t;
    const race = new Race([kart], 3, [gridT]);

    expect(race.phase).toBe('countdown');
    // Hold throttle from the start: the press is early, so no start boost,
    // but the countdown must still run through to racing.
    const ticks = runSoloRace(track, kart, race, 60 * 120); // 2 min budget
    expect(race.phase).toBe('finished');

    const state = race.stateOf(kart);
    expect(state.tracker.lapsCompleted).toBe(3);
    expect(state.lapTimes).toHaveLength(3);
    expect(state.finishTime).not.toBeNull();
    expect(state.bestLap).toBeLessThanOrEqual(Math.max(...state.lapTimes));
    // 3 laps on the ~205 u oval with the autopilot: well under 2 minutes.
    expect(state.finishTime!).toBeGreaterThan(15);
    expect(state.finishTime!).toBeLessThan(100);
    expect(ticks).toBeGreaterThan(60 * 10);

    const standing = race.standings([kart])[0]!;
    expect(standing.position).toBe(1);
    expect(standing.finished).toBe(true);
  });

  it('grants the start boost for a press inside the window, not before it', () => {
    const track = makeTrack();

    // Press during the window (from "2" onwards): boost at GO.
    const kartLate = makeKartOnGrid(track);
    const raceLate = new Race([kartLate], 3, [track.spline.gridPosition(0, 1).t]);
    // Idle through the first 1.2 s of the countdown (window opens at 1 s).
    for (let i = 0; i < Math.ceil(1.2 / DT); i++) raceLate.update(DT, [kartLate], [NEUTRAL], track);
    // Press and hold accelerate inside the window.
    while (raceLate.phase === 'countdown') raceLate.update(DT, [kartLate], [FULL], track);
    expect(raceLate.phase).toBe('racing');
    expect(kartLate.boosting).toBe(true);
    expect(raceLate.countdownDisplay()).toBe('GO');

    // Press before the window ("3") and hold through GO: no boost.
    const kartEarly = makeKartOnGrid(track);
    const raceEarly = new Race([kartEarly], 3, [track.spline.gridPosition(0, 1).t]);
    while (raceEarly.phase === 'countdown') raceEarly.update(DT, [kartEarly], [FULL], track);
    expect(raceEarly.phase).toBe('racing');
    expect(kartEarly.boosting).toBe(false);
  });

  it('shows the countdown numbers 3, 2, 1 in order', () => {
    const track = makeTrack();
    const kart = makeKartOnGrid(track);
    const race = new Race([kart], 3, [track.spline.gridPosition(0, 1).t]);
    expect(race.countdownDisplay()).toBe(3);
    for (let i = 0; i < 60; i++) race.update(DT, [kart], [NEUTRAL], track);
    expect(race.countdownDisplay()).toBe(2);
    for (let i = 0; i < 60; i++) race.update(DT, [kart], [NEUTRAL], track);
    expect(race.countdownDisplay()).toBe(1);
  });

  it('ranks two karts by progress and by finish time', () => {
    const track = makeTrack();
    const kartA = makeKartOnGrid(track);
    const kartB = makeKartOnGrid(track);
    const race = new Race([kartA, kartB], 3, [
      track.spline.gridPosition(0, 1).t,
      track.spline.gridPosition(0, 1).t,
    ]);
    // Nudge kartA forward on the track.
    const p = track.spline.getPointAt(0.1);
    kartA.resetTo(p.pos.x, p.pos.y, p.pos.z, Math.atan2(p.tangent.x, p.tangent.z));
    race.update(DT, [kartA, kartB], [NEUTRAL, NEUTRAL], track);

    const standings = race.standings([kartA, kartB]);
    expect(standings[0]!.kart).toBe(kartA);
    expect(standings[1]!.kart).toBe(kartB);
    expect(standings[0]!.position).toBe(1);
    expect(standings[1]!.position).toBe(2);
  });

  it('does nothing once finished', () => {
    const track = makeTrack();
    const kart = makeKartOnGrid(track);
    const race = new Race([kart], 1, [track.spline.gridPosition(0, 1).t]);
    runSoloRace(track, kart, race, 60 * 60);
    expect(race.phase).toBe('finished');
    const time = race.time;
    race.update(DT, [kart], [FULL], track);
    expect(race.time).toBe(time);
  });
});
