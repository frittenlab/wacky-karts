import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { Rng } from '../src/core/rng';
import { Kart, type TrackQuery } from '../src/kart/Kart';
import { ItemSystem } from '../src/items/ItemSystem';
import { ITEM_TYPES, rollTableWeights, rollItem, type ItemType } from '../src/items/rollTable';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';

/** Oval test track; radii parametrizable so projectile tests can use a
 *  near-straight section (PLAN.md §6). */
function makeTrack(rx = 40, rz = 25): TrackQuery & { spline: Spline } {
  const points: SplineControlPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    points.push({ x: Math.cos(a) * rx, y: 0, z: Math.sin(a) * rz, width: 12 });
  }
  const spline = new Spline(points, 16);
  const query = new SplineTrackQuery({ offroadSpeedFactor: 0.5 }, spline);
  return Object.assign(query, { spline });
}

const DT = 1 / CONFIG.tickRateHz;

const IDLE = { throttle: 0, steer: 0, drift: false, useItem: false };

/** Heading whose forward vector (sin h, cos h) equals the sample tangent. */
function tangentHeading(sample: { tangent: { x: number; z: number } }): number {
  return Math.atan2(sample.tangent.x, sample.tangent.z);
}

describe('item roll table (PLAN.md §4.3 / §6)', () => {
  it('is deterministic for a given seed', () => {
    const a = new Rng(1234);
    const b = new Rng(1234);
    for (let i = 0; i < 50; i++) {
      expect(rollItem(a, 4, 8)).toBe(rollItem(b, 4, 8));
    }
  });

  it('uses only known item types across many rolls', () => {
    const rng = new Rng(99);
    for (let i = 0; i < 500; i++) {
      expect(ITEM_TYPES).toContain(rollItem(rng, 1 + (i % 8), 8));
    }
  });

  it('gives leaders defensive items only (no storm / triple nitro / seeker)', () => {
    const rng = new Rng(5);
    for (let i = 0; i < 400; i++) {
      const item = rollItem(rng, 1, 8);
      expect(['storm', 'tripleNitro', 'seeker']).not.toContain(item);
    }
  });

  it('never rolls catch-up-only items for a single kart', () => {
    const rng = new Rng(6);
    for (let i = 0; i < 100; i++) {
      expect(['storm', 'tripleNitro', 'seeker']).not.toContain(rollItem(rng, 1, 1));
    }
  });

  it('gives the back of the pack storm (rare) and catch-up items', () => {
    const rng = new Rng(7);
    const seen = new Set<ItemType>();
    for (let i = 0; i < 400; i++) seen.add(rollItem(rng, 8, 8));
    expect(seen.has('storm')).toBe(true);
    expect(seen.has('tripleNitro')).toBe(true);
    expect(seen.has('seeker')).toBe(true);
  });

  it('matches the configured weights for a mid-field kart', () => {
    const rng = new Rng(8);
    const rolls = 4000;
    const counts = new Map<ItemType, number>();
    for (let i = 0; i < rolls; i++) {
      const item = rollItem(rng, 4, 8);
      counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    const weights = rollTableWeights(4, 8);
    const total = [...weights.values()].reduce((s, w) => s + w, 0);
    for (const [item, weight] of weights) {
      const expected = (weight / total) * rolls;
      const actual = counts.get(item) ?? 0;
      // 5 percentage points of slack: plenty at 4000 rolls.
      expect(Math.abs(actual - expected)).toBeLessThan(rolls * 0.05);
    }
  });
});

describe('item boxes (PLAN.md §4.3)', () => {
  it('arm the roll on pickup, deactivate and respawn after 3 s', () => {
    const track = makeTrack();
    const items = new ItemSystem([{ t: 0.25, count: 3 }], track.spline, new Rng(11));
    const kart = new Kart({ id: 0, name: 'P' });
    const box = items.renderState.boxes[0]!;
    kart.resetTo(box.x, box.y, box.z, 0);
    const positions = new Map([[0, 1]]);

    items.update(DT, [kart], [IDLE], track, positions);
    expect(kart.itemRollTimer).toBeGreaterThan(0);
    expect(items.renderState.boxes[0]!.active).toBe(false);

    // The 1 s roll animation completes into a granted item.
    for (let i = 0; i < 70; i++) items.update(DT, [kart], [IDLE], track, positions);
    expect(kart.item).not.toBeNull();
    expect(kart.itemRollTimer).toBe(0);

    // The box comes back after the configured respawn time.
    for (let i = 0; i < 200; i++) items.update(DT, [kart], [IDLE], track, positions);
    expect(items.renderState.boxes[0]!.active).toBe(true);
  });

  it('spread a row across the road at the configured t', () => {
    const track = makeTrack();
    const items = new ItemSystem([{ t: 0.5, count: 3 }], track.spline, new Rng(1));
    const boxes = items.renderState.boxes;
    expect(boxes).toHaveLength(3);
    const sample = track.spline.getPointAt(0.5);
    for (const box of boxes) {
      // On the row's cross-section: no offset along the tangent, spread
      // along the normal within the road.
      const ox = box.x - sample.pos.x;
      const oz = box.z - sample.pos.z;
      const along = ox * sample.tangent.x + oz * sample.tangent.z;
      const across = ox * sample.normal.x + oz * sample.normal.z;
      expect(along).toBeCloseTo(0, 5);
      expect(Math.abs(across)).toBeLessThanOrEqual((sample.width / 2) * 0.7 + 1e-9);
    }
    // Actually spread: the row covers more than one position.
    const positions = new Set(
      boxes.map((b) =>
        Math.round((b.x - sample.pos.x) * sample.normal.x + (b.z - sample.pos.z) * sample.normal.z),
      ),
    );
    expect(positions.size).toBe(3);
  });
});

describe('nitro items', () => {
  it('Triple Nitro grants three boost uses before it is spent', () => {
    const track = makeTrack();
    const items = new ItemSystem([], track.spline, new Rng(1));
    const kart = new Kart({ id: 0, name: 'P' });
    const s = track.spline.getPointAt(0);
    kart.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    const use = { ...IDLE, useItem: true };
    const positions = new Map([[0, 1]]);

    kart.item = 'tripleNitro';
    kart.itemUses = CONFIG.items.tripleNitroUses;
    items.update(DT, [kart], [use], track, positions);
    expect(kart.boosting).toBe(true);
    expect(kart.item).toBe('tripleNitro');
    expect(kart.itemUses).toBe(2);

    items.update(DT, [kart], [use], track, positions);
    expect(kart.itemUses).toBe(1);
    items.update(DT, [kart], [use], track, positions);
    expect(kart.item).toBeNull();
    expect(kart.itemUses).toBe(0);
  });
});

describe('oil slick (PLAN.md §4.3)', () => {
  function setup(): {
    items: ItemSystem;
    track: TrackQuery & { spline: Spline };
    owner: Kart;
    victim: Kart;
    positions: Map<number, number>;
  } {
    const track = makeTrack();
    const items = new ItemSystem([], track.spline, new Rng(1));
    const owner = new Kart({ id: 0, name: 'A' });
    const victim = new Kart({ id: 1, name: 'B' });
    const s = track.spline.getPointAt(0);
    owner.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    return {
      items,
      track,
      owner,
      victim,
      positions: new Map([
        [0, 2],
        [1, 1],
      ]),
    };
  }

  it('drops behind the kart and spins out whoever hits it', () => {
    const { items, track, owner, victim, positions } = setup();
    owner.item = 'oilSlick';
    owner.itemUses = 1;
    items.update(DT, [owner, victim], [{ ...IDLE, useItem: true }, IDLE], track, positions);
    expect(owner.item).toBeNull();
    expect(items.renderState.slicks).toHaveLength(1);

    const slick = items.renderState.slicks[0]!;
    victim.resetTo(slick.x, slick.y, slick.z, 0);
    items.update(DT, [owner, victim], [IDLE, IDLE], track, positions);
    expect(victim.spinning).toBe(true);
    expect(items.renderState.slicks).toHaveLength(0);
  });

  it('grants the owner a short immunity window', () => {
    const { items, track, owner, positions } = setup();
    owner.item = 'oilSlick';
    owner.itemUses = 1;
    items.update(DT, [owner], [{ ...IDLE, useItem: true }], track, positions);
    const slick = items.renderState.slicks[0]!;

    // Immediately: immune to the fresh slick.
    owner.resetTo(slick.x, slick.y, slick.z, owner.heading);
    items.update(DT, [owner], [IDLE], track, positions);
    expect(owner.spinning).toBe(false);
    expect(items.renderState.slicks).toHaveLength(1);

    // After the window expires the owner can spin on it too.
    owner.resetTo(slick.x + 50, slick.y, slick.z, owner.heading);
    for (let i = 0; i < 120; i++) items.update(DT, [owner], [IDLE], track, positions);
    owner.resetTo(slick.x, slick.y, slick.z, owner.heading);
    items.update(DT, [owner], [IDLE], track, positions);
    expect(owner.spinning).toBe(true);
  });
});

describe('shield bubble (PLAN.md §4.3)', () => {
  it('absorbs exactly one hit', () => {
    const track = makeTrack();
    const items = new ItemSystem([], track.spline, new Rng(1));
    const owner = new Kart({ id: 0, name: 'A' });
    const victim = new Kart({ id: 1, name: 'B' });
    const s = track.spline.getPointAt(0);
    owner.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    const positions = new Map([
      [0, 2],
      [1, 1],
    ]);
    const drop = (): void => {
      owner.item = 'oilSlick';
      owner.itemUses = 1;
      items.update(DT, [owner, victim], [{ ...IDLE, useItem: true }, IDLE], track, positions);
    };

    drop();
    const first = items.renderState.slicks[0]!;
    // resetTo wipes effect timers (grid reset), so shield after placing.
    victim.resetTo(first.x, first.y, first.z, 0);
    victim.activateShield();
    expect(victim.shielded).toBe(true);
    items.update(DT, [owner, victim], [IDLE, IDLE], track, positions);
    expect(victim.spinning).toBe(false);
    expect(victim.shielded).toBe(false);

    // Second hit lands: the shield is gone. (Move the victim clear first:
    // the fresh slick drops where the victim stood, and owner-immunity
    // does not apply to other karts.)
    victim.resetTo(s.pos.x + 50, s.pos.y, s.pos.z, 0);
    drop();
    const second = items.renderState.slicks[0]!;
    victim.resetTo(second.x, second.y, second.z, 0);
    items.update(DT, [owner, victim], [IDLE, IDLE], track, positions);
    expect(victim.spinning).toBe(true);
  });
});

describe('bouncer orb (PLAN.md §4.3)', () => {
  it('flies straight ahead and spins out the kart it hits', () => {
    const track = makeTrack(200, 200);
    const items = new ItemSystem([], track.spline, new Rng(1));
    const shooter = new Kart({ id: 0, name: 'A' });
    const target = new Kart({ id: 1, name: 'B' });
    const s = track.spline.getPointAt(0);
    const h = tangentHeading(s);
    shooter.resetTo(s.pos.x, s.pos.y, s.pos.z, h);
    target.resetTo(s.pos.x + s.tangent.x * 10, s.pos.y, s.pos.z + s.tangent.z * 10, h);
    const positions = new Map([
      [0, 2],
      [1, 1],
    ]);

    shooter.item = 'bouncer';
    shooter.itemUses = 1;
    items.update(DT, [shooter, target], [{ ...IDLE, useItem: true }, IDLE], track, positions);
    expect(items.renderState.projectiles).toHaveLength(1);

    for (let i = 0; i < 60 && !target.spinning; i++) {
      items.update(DT, [shooter, target], [IDLE, IDLE], track, positions);
    }
    expect(target.spinning).toBe(true);
    expect(items.renderState.projectiles).toHaveLength(0);
  });

  it('bounces off walls up to three times, then despawns', () => {
    const track = makeTrack(200, 200);
    const items = new ItemSystem([], track.spline, new Rng(1));
    const shooter = new Kart({ id: 0, name: 'A' });
    const s = track.spline.getPointAt(0);
    // Fire perpendicular to the road, straight at the wall.
    shooter.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s) + Math.PI / 2);
    const positions = new Map([[0, 1]]);

    shooter.item = 'bouncer';
    shooter.itemUses = 1;
    items.update(DT, [shooter], [{ ...IDLE, useItem: true }], track, positions);

    // Still airborne after two wall contacts (0.5 s in).
    for (let i = 0; i < 30; i++) items.update(DT, [shooter], [IDLE], track, positions);
    expect(items.renderState.projectiles).toHaveLength(1);

    // Bounces exhausted well before the 5 s lifetime.
    for (let i = 0; i < 90; i++) items.update(DT, [shooter], [IDLE], track, positions);
    expect(items.renderState.projectiles).toHaveLength(0);
  });
});

describe('seeker orb (PLAN.md §4.3)', () => {
  it('homes in on the kart one position ahead', () => {
    const track = makeTrack(200, 200);
    const items = new ItemSystem([], track.spline, new Rng(1));
    const shooter = new Kart({ id: 0, name: 'A' });
    const leader = new Kart({ id: 1, name: 'B' });
    const s = track.spline.getPointAt(0);
    const h = tangentHeading(s);
    shooter.resetTo(s.pos.x, s.pos.y, s.pos.z, h);
    // The leader is around the bend, off the direct line, so only homing
    // along the spline can reach it.
    const ahead = track.spline.getPointAt(0.02);
    leader.resetTo(
      ahead.pos.x + ahead.normal.x * 4,
      ahead.pos.y,
      ahead.pos.z + ahead.normal.z * 4,
      h,
    );
    const positions = new Map([
      [0, 2],
      [1, 1],
    ]);

    shooter.item = 'seeker';
    shooter.itemUses = 1;
    items.update(DT, [shooter, leader], [{ ...IDLE, useItem: true }, IDLE], track, positions);

    let hit = false;
    for (let i = 0; i < 600 && !hit; i++) {
      items.update(DT, [shooter, leader], [IDLE, IDLE], track, positions);
      hit = leader.spinning;
    }
    expect(hit).toBe(true);
    expect(shooter.spinning).toBe(false);
  });
});

describe('storm cloud (PLAN.md §4.3)', () => {
  it('slows every kart ahead of the user, nobody else', () => {
    const track = makeTrack();
    const items = new ItemSystem([], track.spline, new Rng(1));
    const user = new Kart({ id: 0, name: 'A' });
    const ahead1 = new Kart({ id: 1, name: 'B' });
    const ahead2 = new Kart({ id: 2, name: 'C' });
    const behind = new Kart({ id: 3, name: 'D' });
    const s = track.spline.getPointAt(0);
    for (const kart of [user, ahead1, ahead2, behind]) {
      kart.resetTo(s.pos.x, s.pos.y, s.pos.z, 0);
    }
    const positions = new Map([
      [0, 3],
      [1, 1],
      [2, 2],
      [3, 4],
    ]);

    user.item = 'storm';
    user.itemUses = 1;
    items.update(
      DT,
      [user, ahead1, ahead2, behind],
      [{ ...IDLE, useItem: true }, IDLE, IDLE, IDLE],
      track,
      positions,
    );
    expect(ahead1.stormSlowed).toBe(true);
    expect(ahead2.stormSlowed).toBe(true);
    expect(user.stormSlowed).toBe(false);
    expect(behind.stormSlowed).toBe(false);
    expect(user.item).toBeNull();
  });
});

describe('spin-out and storm physics (PLAN.md §4.3)', () => {
  it('locks throttle and bleeds speed while spinning out', () => {
    const track = makeTrack();
    const kart = new Kart({ id: 0, name: 'P' });
    const s = track.spline.getPointAt(0);
    kart.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    const full = { throttle: 1, steer: 0, drift: false, useItem: false };

    kart.spinOut();
    kart.speed = 20;
    for (let i = 0; i < 30; i++) kart.update(DT, full, track);
    expect(kart.speed).toBeLessThan(20);
    expect(kart.spinning).toBe(true);

    // Throttle is ignored for the whole spin: from a standstill the kart
    // cannot accelerate at all. (Fresh kart: spinOut does not re-arm an
    // active spin - re-hits extend nothing.)
    const kart2 = new Kart({ id: 1, name: 'Q' });
    kart2.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    kart2.spinOut();
    kart2.speed = 0;
    for (let i = 0; i < 30; i++) kart2.update(DT, full, track);
    expect(kart2.speed).toBe(0);
  });

  it('caps top speed while storm-slowed', () => {
    const track = makeTrack();
    const kart = new Kart({ id: 0, name: 'P' });
    const s = track.spline.getPointAt(0);
    kart.resetTo(s.pos.x, s.pos.y, s.pos.z, tangentHeading(s));
    const full = { throttle: 1, steer: 0, drift: false, useItem: false };

    kart.stormSlow();
    for (let i = 0; i < 90; i++) kart.update(DT, full, track);
    expect(kart.speed).toBeLessThan(CONFIG.kart.maxSpeed * CONFIG.items.stormSlowFactor + 0.5);
  });
});
