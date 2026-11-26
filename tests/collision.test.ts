import { describe, expect, it } from 'vitest';
import { Kart, type TrackQuery } from '../src/kart/Kart';
import { Race } from '../src/race/Race';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';
import { CONFIG } from '../src/config';

/** Small flat oval, wide enough that walls never interfere here. */
function makeTrack(): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 40, y: 0, z: Math.sin(a) * 25, width: 20 });
  }
  const spline = new Spline(points, 16);
  const query = new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, spline);
  return Object.assign(query, { spline });
}

const DT = 1 / CONFIG.tickRateHz;
const NEUTRAL = { throttle: 0, steer: 0, drift: false, useItem: false };

describe('kart-vs-kart collision (PLAN.md §4.2)', () => {
  it('pushes two overlapping karts apart and slows both', () => {
    const track = makeTrack();
    const p = track.spline.getPointAt(0.25);
    const a = new Kart({ id: 0, name: 'A' });
    const b = new Kart({ id: 1, name: 'B' });
    a.resetTo(p.pos.x - 0.6, p.pos.y, p.pos.z, 0);
    b.resetTo(p.pos.x + 0.6, p.pos.y, p.pos.z, 0);
    a.speed = 20;
    b.speed = 20;

    const race = new Race([a, b], 3, [0.25, 0.25]);
    race.phase = 'racing'; // skip the countdown
    race.update(DT, [a, b], [NEUTRAL, NEUTRAL], track);

    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    // Pushed apart to exactly the collision diameter (2 x radius).
    expect(dist).toBeCloseTo(CONFIG.collision.radius * 2, 5);
    // Pushed symmetrically along the line between them.
    expect(dx).toBeGreaterThan(0);
    // Both lost speed (collision loss on top of a tick of coast drag).
    expect(a.speed).toBeLessThan(20);
    expect(b.speed).toBeLessThan(20);
    expect(a.speed).toBeCloseTo(b.speed, 5);
  });

  it('leaves karts alone when they are further apart than the diameter', () => {
    const track = makeTrack();
    const p = track.spline.getPointAt(0.25);
    const a = new Kart({ id: 0, name: 'A' });
    const b = new Kart({ id: 1, name: 'B' });
    const gap = CONFIG.collision.radius * 2 + 1;
    a.resetTo(p.pos.x - gap / 2, p.pos.y, p.pos.z, 0);
    b.resetTo(p.pos.x + gap / 2, p.pos.y, p.pos.z, 0);
    a.speed = 20;
    b.speed = 20;

    const race = new Race([a, b], 3, [0.25, 0.25]);
    race.phase = 'racing';
    race.update(DT, [a, b], [NEUTRAL, NEUTRAL], track);

    expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeCloseTo(gap, 3);
    // Only coast drag applied, no collision loss.
    expect(a.speed).toBeGreaterThan(20 - CONFIG.kart.coastDrag * DT * 2);
  });

  it('lets the leader accelerate while a trailing kart presses on its bumper', () => {
    // Regression: applying the flat speed loss every tick while two karts
    // stay overlapped pinned both at crawl speed forever (the trailing
    // kart cancelled the leader's throttle gain each tick). The loss must
    // apply only when the bump begins.
    const track = makeTrack();
    const p = track.spline.getPointAt(0.25);
    const t = track.nearest(p.pos.x, p.pos.z).tangent;
    const heading = Math.atan2(t.x, t.z);
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const leader = new Kart({ id: 0, name: 'L' });
    const follower = new Kart({ id: 1, name: 'F' });
    // Follower half a unit behind the leader: well inside the collision
    // diameter, so contact persists across many ticks.
    leader.resetTo(p.pos.x, p.pos.y, p.pos.z, heading);
    follower.resetTo(p.pos.x - fx * 0.5, p.pos.y, p.pos.z - fz * 0.5, heading);
    leader.speed = 2;
    follower.speed = 2;

    const race = new Race([leader, follower], 3, [0.25, 0.25]);
    race.phase = 'racing';
    const gas = { throttle: 1, steer: 0, drift: false, useItem: false };
    const ticks = Math.round(2 / DT);
    for (let i = 0; i < ticks; i++) {
      race.update(DT, [leader, follower], [gas, gas], track);
    }

    // With the per-tick loss bug this equilibrium sat at ~2.7 u/s.
    expect(leader.speed).toBeGreaterThan(10);
    expect(follower.speed).toBeGreaterThan(10);
  });
});
