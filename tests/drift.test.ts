import { describe, expect, it } from 'vitest';
import { DriftCharge } from '../src/kart/drift';

/** Charge thresholds [1, 2, 3] s, boosts [0.6, 1.0, 1.5] s, 40% speed, 0.25 steer. */
function makeCharge(): DriftCharge {
  return new DriftCharge([1, 2, 3], [0.6, 1.0, 1.5], 0.4, 0.25);
}

const DT = 1 / 60;

/** Hold a drift for `ticks` update ticks and return the level reached. */
function holdTicks(charge: DriftCharge, ticks: number, steer = 1, speedRatio = 1) {
  for (let i = 0; i < ticks; i++) {
    const release = charge.update(DT, true, steer, speedRatio);
    if (release) throw new Error('unexpected release while holding');
  }
  return charge.level;
}

/** Hold a drift for `seconds` (rounded to ticks). */
function hold(charge: DriftCharge, seconds: number, steer = 1, speedRatio = 1) {
  return holdTicks(charge, Math.round(seconds / DT), steer, speedRatio);
}

describe('DriftCharge (PLAN.md §4.2)', () => {
  it('starts a drift only with the key held, enough steer and enough speed', () => {
    const charge = makeCharge();
    expect(charge.update(DT, false, 1, 1)).toBeNull();
    expect(charge.update(DT, true, 0.1, 1)).toBeNull(); // steer below threshold
    expect(charge.update(DT, true, 1, 0.3)).toBeNull(); // too slow
    expect(charge.active).toBe(false);

    expect(charge.update(DT, true, 1, 1)).toBeNull();
    expect(charge.active).toBe(true);
    expect(charge.direction).toBe(1); // locked to the steering direction
  });

  it('locks the drift direction at start, even if the steer flips later', () => {
    const charge = makeCharge();
    charge.update(DT, true, -1, 1);
    expect(charge.direction).toBe(-1);
    charge.update(DT, true, 1, 1);
    expect(charge.direction).toBe(-1);
  });

  it('reaches mini-turbo levels 1, 2 and 3 at the charge thresholds', () => {
    // The first tick starts the drift; charge then builds once per tick.
    // Level 1 needs 1.0 s of charge = 60 charging ticks = 61 held ticks.
    expect(holdTicks(makeCharge(), 60)).toBe(0);
    expect(holdTicks(makeCharge(), 61)).toBe(1);
    expect(holdTicks(makeCharge(), 120)).toBe(1);
    expect(holdTicks(makeCharge(), 121)).toBe(2);
    expect(holdTicks(makeCharge(), 180)).toBe(2);
    expect(holdTicks(makeCharge(), 181)).toBe(3);
    // The level caps at 3.
    expect(holdTicks(makeCharge(), 600)).toBe(3);
  });

  it('reports charge progress towards level 3', () => {
    const charge = makeCharge();
    charge.update(DT, true, 1, 1);
    hold(charge, 1.5);
    expect(charge.chargeFraction).toBeGreaterThan(0.45);
    expect(charge.chargeFraction).toBeLessThan(0.55);
  });

  it('releasing fires the boost for the reached level and resets the charge', () => {
    const charge = makeCharge();
    hold(charge, 2.5); // level 2
    const release = charge.update(DT, false, 1, 1);
    expect(release).toEqual({ level: 2, boostSec: 1.0 });
    expect(charge.active).toBe(false);
    expect(charge.direction).toBe(0);
    expect(charge.level).toBe(0);

    // A fresh drift starts from zero charge.
    charge.update(DT, true, 1, 1);
    expect(charge.level).toBe(0);
  });

  it('releasing below level 1 grants no boost', () => {
    const charge = makeCharge();
    hold(charge, 0.5);
    const release = charge.update(DT, false, 1, 1);
    expect(release).toEqual({ level: 0, boostSec: 0 });
  });

  it('drops below the speed threshold ends the drift', () => {
    const charge = makeCharge();
    hold(charge, 1.5); // level 1
    const release = charge.update(DT, true, 1, 0.2); // speed fell away
    expect(release).toEqual({ level: 1, boostSec: 0.6 });
    expect(charge.active).toBe(false);
  });

  it('reset() clears everything without granting a boost', () => {
    const charge = makeCharge();
    hold(charge, 3);
    charge.reset();
    expect(charge.active).toBe(false);
    expect(charge.level).toBe(0);
    expect(charge.chargeFraction).toBe(0);
    // Still usable afterwards.
    expect(charge.update(DT, true, 1, 1)).toBeNull();
    expect(charge.active).toBe(true);
  });
});
