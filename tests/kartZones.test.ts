import { describe, expect, it } from 'vitest';
import { Kart, type KartInput, type TrackQuery } from '../src/kart/Kart';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery, tInRange } from '../src/track/TrackQuery';
import { CONFIG } from '../src/config';

/**
 * Jump ramps, boost pads and no-wall fall-off sections (PLAN.md §4.4),
 * tested on a flat oval with one of each feature.
 */

const DT = 1 / CONFIG.tickRateHz;
const NEUTRAL: KartInput = { throttle: 0, steer: 0, drift: false, useItem: false };
const FULL: KartInput = { throttle: 1, steer: 0, drift: false, useItem: false };

const RAMP_T = 0.25;
const PAD_T = 0.5;
const NO_WALL: { from: number; to: number } = { from: 0.7, to: 0.9 };

function makeTrack(): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * 60, y: 0, z: Math.sin(a) * 40, width: 12 });
  }
  const spline = new Spline(points, 16);
  const query = new SplineTrackQuery(
    {
      offroadSpeedFactor: 0.5,
      boostPads: [{ t: PAD_T }],
      jumpRamps: [{ t: RAMP_T }],
      noWallRanges: [NO_WALL],
    },
    spline,
  );
  return Object.assign(query, { spline });
}

function kartAt(track: TrackQuery & { spline: Spline }, t: number, lateral = 0, speed = 0): Kart {
  const kart = new Kart({ id: 0, name: 'test' });
  const p = track.spline.getPointAt(t);
  kart.resetTo(
    p.pos.x + p.normal.x * lateral,
    p.pos.y,
    p.pos.z + p.normal.z * lateral,
    Math.atan2(p.tangent.x, p.tangent.z),
  );
  kart.speed = speed;
  return kart;
}

describe('tInRange (wrap-aware arc ranges)', () => {
  it('handles normal and wrapping ranges', () => {
    expect(tInRange(0.5, { from: 0.4, to: 0.6 })).toBe(true);
    expect(tInRange(0.7, { from: 0.4, to: 0.6 })).toBe(false);
    expect(tInRange(0.95, { from: 0.9, to: 0.1 })).toBe(true);
    expect(tInRange(0.05, { from: 0.9, to: 0.1 })).toBe(true);
    expect(tInRange(0.5, { from: 0.9, to: 0.1 })).toBe(false);
  });
});

describe('SplineTrackQuery zones (§4.4)', () => {
  it('reports pads, ramps and wall gaps', () => {
    const track = makeTrack();
    expect(track.boostPadAt(PAD_T)).toBe(true);
    expect(track.boostPadAt(PAD_T + 0.05)).toBe(false);
    expect(track.jumpRampAt(RAMP_T)).toBe(true);
    expect(track.jumpRampAt(RAMP_T + 0.05)).toBe(false);
    expect(track.wallAt(0.5)).toBe(true);
    expect(track.wallAt(0.8)).toBe(false);
  });

  it('defaults to no pads, ramps or gaps', () => {
    const points: SplineControlPoint[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      points.push({ x: Math.cos(a) * 30, y: 0, z: Math.sin(a) * 30, width: 10 });
    }
    const track = new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, new Spline(points, 8));
    expect(track.boostPadAt(0.5)).toBe(false);
    expect(track.jumpRampAt(0.5)).toBe(false);
    expect(track.wallAt(0.5)).toBe(true);
  });
});

describe('boost pads (§4.4)', () => {
  it('grant a speed boost while driving over the pad', () => {
    const track = makeTrack();
    const kart = kartAt(track, PAD_T, 0, 15);
    kart.update(DT, FULL, track);
    expect(kart.boosting).toBe(true);
    expect(kart.justBoosted).toBe(true);
  });

  it('do nothing when the kart misses the pad laterally', () => {
    const track = makeTrack();
    // Pad covers the central 60% of a 12-wide road: |lateral| <= 3.6.
    const kart = kartAt(track, PAD_T, 5, 15);
    kart.update(DT, FULL, track);
    expect(kart.boosting).toBe(false);
  });
});

describe('jump ramps (§4.4)', () => {
  it('launches the kart airborne and it lands back on the road', () => {
    const track = makeTrack();
    const kart = kartAt(track, RAMP_T - 0.03, 0, 20);

    let launched = false;
    let landed = false;
    for (let i = 0; i < 240 && !landed; i++) {
      kart.update(DT, FULL, track);
      if (kart.justLaunched) launched = true;
      if (launched && kart.justLanded) landed = true;
      if (launched && !landed) expect(kart.airborne).toBe(true);
    }

    expect(launched).toBe(true);
    expect(landed).toBe(true);
    expect(kart.airborne).toBe(false);
    // Back on the road surface (flat oval: y = 0).
    expect(Math.abs(kart.y)).toBeLessThan(0.01);
  });

  it('does not launch from a standstill on the lip (M9 min launch speed)', () => {
    const track = makeTrack();
    const kart = kartAt(track, RAMP_T, 0, 0);
    kart.update(DT, NEUTRAL, track);
    expect(kart.justLaunched).toBe(false);
    expect(kart.airborne).toBe(false);
    // Stays on the road surface (flat oval: y = 0).
    expect(Math.abs(kart.y)).toBeLessThan(0.01);
  });

  it('does not launch after entering the zone below the launch speed', () => {
    const track = makeTrack();
    const kart = kartAt(track, RAMP_T, 0, 5); // inside the zone, too slow
    kart.update(DT, NEUTRAL, track);
    expect(kart.justLaunched).toBe(false);
    // Fast enough now, but the zone entry already latched: no launch
    // while the kart remains inside the zone.
    kart.speed = 20;
    kart.update(DT, NEUTRAL, track);
    expect(kart.justLaunched).toBe(false);
    expect(kart.airborne).toBe(false);
  });
});

describe('no-wall fall-off (§4.4)', () => {
  it('falls off, waits out the respawn delay and reappears on the line', () => {
    const track = makeTrack();
    const roadHalf = track.spline.getPointAt(0.8).width / 2;
    const kart = kartAt(
      track,
      0.8,
      roadHalf + CONFIG.track.wallMargin + 1.5, // past the road edge
      10,
    );

    // 1. Drives off the edge.
    let fell = false;
    for (let i = 0; i < 10 && !fell; i++) {
      kart.update(DT, FULL, track);
      if (kart.justFell) fell = true;
    }
    expect(fell).toBe(true);
    expect(kart.falling).toBe(true);

    // 2. Sinks below the road and the respawn timer starts.
    let respawning = false;
    for (let i = 0; i < 120 && !respawning; i++) {
      kart.update(DT, FULL, track);
      respawning = kart.respawning;
    }
    expect(respawning).toBe(true);

    // 3. Frozen while waiting: input has no effect.
    const frozenX = kart.x;
    kart.update(DT, FULL, track);
    expect(kart.x).toBe(frozenX);

    // 4. After the delay: back on the centerline, stopped, with the event.
    let respawned = false;
    for (let i = 0; i < 240 && !respawned; i++) {
      kart.update(DT, FULL, track);
      respawned = kart.justRespawned;
    }
    expect(respawned).toBe(true);
    expect(kart.respawning).toBe(false);
    expect(kart.speed).toBe(CONFIG.fall.speedAfter);
    const n = track.nearest(kart.x, kart.z);
    expect(Math.abs(n.lateral)).toBeLessThan(0.5);
  });

  it('keeps walls active outside the gap', () => {
    const track = makeTrack();
    const roadHalf = track.spline.getPointAt(0.5).width / 2;
    const kart = kartAt(track, 0.5, roadHalf + CONFIG.track.wallMargin + 1.5, 10);
    // Walled section: the kart is pushed back inside, never falls.
    for (let i = 0; i < 240; i++) {
      kart.update(DT, FULL, track);
      expect(kart.falling).toBe(false);
    }
  });
});
