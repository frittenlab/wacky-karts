import { describe, expect, it } from 'vitest';
import { Kart, type KartInput, type TrackQuery } from '../src/kart/Kart';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { angleDelta, clamp } from '../src/core/math';
import { CONFIG } from '../src/config';

/** Small oval track (rx=40, rz=25, width 12, flat). */
function makeTrack(): SplineTrackQuery & { spline: Spline } {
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

function kartOnStartLine(): { kart: Kart; track: ReturnType<typeof makeTrack> } {
  const track = makeTrack();
  const grid = track.spline.gridPosition(0, 1);
  const kart = new Kart({ id: 0, name: 'P', color: 0xff0000 });
  kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
  return { kart, track };
}

/** Steer input that keeps the kart on the centerline (a simple autopilot). */
function followSteer(kart: Kart, track: TrackQuery): number {
  const n = track.nearest(kart.x, kart.z);
  const trackHeading = Math.atan2(n.tangent.x, n.tangent.z);
  const headingErr = angleDelta(kart.heading, trackHeading); // + = track is to the left
  const lateralErr = n.lateral; // + = left of the centerline
  // Turn towards the track direction (left when headingErr is positive) and
  // back towards the centerline (right when left of it).
  return clamp(-headingErr * 1.2 + lateralErr * 0.06, -1, 1);
}

function run(
  kart: Kart,
  track: ReturnType<typeof makeTrack>,
  input: KartInput,
  ticks: number,
  follow = false,
): void {
  for (let i = 0; i < ticks; i++) {
    const steer = follow ? followSteer(kart, track) : input.steer;
    kart.update(DT, { ...input, steer }, track);
  }
}

describe('Kart physics', () => {
  it('accelerates towards but never past top speed', () => {
    const { kart, track } = kartOnStartLine();
    run(kart, track, { ...NEUTRAL, throttle: 1 }, 600, true); // 10 s of lapping
    expect(kart.speed).toBeGreaterThan(25);
    expect(kart.speed).toBeLessThanOrEqual(CONFIG.kart.maxSpeed);
  });

  it('brakes to a stop and then reverses, capped at reverse max', () => {
    const { kart, track } = kartOnStartLine();
    run(kart, track, { ...NEUTRAL, throttle: 1 }, 300, true);
    expect(kart.speed).toBeGreaterThan(20);
    run(kart, track, { ...NEUTRAL, throttle: -1 }, 300, true);
    expect(kart.speed).toBeGreaterThanOrEqual(-CONFIG.kart.reverseMaxSpeed - 1e-6);
    expect(kart.speed).toBeLessThan(0);
  });

  it('steering changes heading at speed but not at standstill', () => {
    const { kart, track } = kartOnStartLine();
    const heading0 = kart.heading;
    run(kart, track, { ...NEUTRAL, steer: 1 }, 60); // standstill
    expect(kart.heading).toBe(heading0);

    run(kart, track, { ...NEUTRAL, throttle: 1 }, 150, true); // build speed
    const speedBefore = kart.speed;
    expect(speedBefore).toBeGreaterThan(12);
    const heading1 = kart.heading;
    run(kart, track, { ...NEUTRAL, throttle: 1, steer: 1 }, 36);
    // Steer right (+1) must decrease heading (positive yaw = left).
    expect(kart.heading).toBeLessThan(heading1 - 0.4);
  });

  it('slows down off-road to surface factor * top speed', () => {
    const { kart, track } = kartOnStartLine();
    // Place the kart on the runoff (off-road, inside the walls), at speed.
    const p = track.spline.getPointAt(0.25);
    const offRoadLateral = p.width / 2 + 3;
    kart.resetTo(
      p.pos.x + p.normal.x * offRoadLateral,
      0,
      p.pos.z + p.normal.z * offRoadLateral,
      Math.atan2(p.tangent.x, p.tangent.z),
    );
    kart.speed = CONFIG.kart.maxSpeed;
    run(kart, track, { ...NEUTRAL, throttle: 1 }, 60); // 1 s
    expect(kart.offRoad).toBe(true);
    const effMax = CONFIG.kart.maxSpeed * track.offroadSpeedFactor;
    expect(kart.speed).toBeLessThanOrEqual(effMax + 1.0);
  });

  it('walls push the kart back inside and cut speed', () => {
    const { kart, track } = kartOnStartLine();
    // Place the kart beyond the wall boundary, driving along the track.
    const p = track.spline.getPointAt(0.25);
    const boundary = p.width / 2 + CONFIG.track.wallMargin;
    const beyond = boundary + 5;
    kart.resetTo(
      p.pos.x + p.normal.x * beyond,
      0,
      p.pos.z + p.normal.z * beyond,
      Math.atan2(p.tangent.x, p.tangent.z),
    );
    kart.speed = 20;
    kart.update(DT, { ...NEUTRAL, throttle: 1 }, track);
    const n = track.nearest(kart.x, kart.z);
    expect(Math.abs(n.lateral)).toBeLessThanOrEqual(boundary + 0.1);
    expect(kart.speed).toBeLessThan(20);
  });

  it('coasting decays speed to zero', () => {
    const { kart, track } = kartOnStartLine();
    run(kart, track, { ...NEUTRAL, throttle: 1 }, 120, true);
    run(kart, track, NEUTRAL, 600, true);
    expect(Math.abs(kart.speed)).toBeLessThan(0.01);
  });

  it('renderState interpolates between ticks', () => {
    const { kart, track } = kartOnStartLine();
    const before = kart.renderState(0);
    run(kart, track, { ...NEUTRAL, throttle: 1 }, 1);
    const after = kart.renderState(1);
    const mid = kart.renderState(0.5);
    expect(mid.x).toBeCloseTo((before.x + after.x) / 2, 5);
    expect(mid.z).toBeCloseTo((before.z + after.z) / 2, 5);
  });
});
