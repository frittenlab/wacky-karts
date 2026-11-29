import { describe, expect, it } from 'vitest';
import { CONFIG, type KartBodyId, type WeightClass } from '../src/config';
import { Kart, type KartInput, type TrackQuery } from '../src/kart/Kart';
import {
  AI_CHARACTERS,
  CHARACTERS,
  KART_BODIES,
  NEUTRAL_STATS,
  PLAYER_CHARACTER,
  characterStats,
  displayStats,
  resolveStats,
  type KartBodyStats,
} from '../src/kart/roster';
import { Race } from '../src/race/Race';
import {
  defaultSelection,
  loadSelection,
  parseSelection,
  saveSelection,
} from '../src/core/selection';
import { Spline, type SplineControlPoint } from '../src/track/spline';
import { SplineTrackQuery } from '../src/track/TrackQuery';

/**
 * M14 test suite (PLAN.md M14 tests): stats are combined correctly for
 * every character + kart combination (32), weight affects kart-vs-kart
 * collisions, and the selection round-trips through storage. The
 * lap-time balance bound lives in m14-balance.test.ts.
 */

const DT = 1 / CONFIG.tickRateHz;
const NEUTRAL: KartInput = { throttle: 0, steer: 0, drift: false, useItem: false };

/** Kart stats straight from the PLAN.md M14 table. */
const PLAN_KARTS: Record<KartBodyId, KartBodyStats> = {
  classic: { speed: 3, accel: 3, handling: 3, weight: 3 },
  dart: { speed: 2, accel: 5, handling: 4, weight: 1 },
  bruiser: { speed: 5, accel: 1, handling: 2, weight: 5 },
  drifter: { speed: 3, accel: 3, handling: 5, weight: 2 },
};

/** Weight classes straight from the PLAN.md M14 character table. */
const PLAN_CLASSES: Record<string, WeightClass> = {
  Volt: 'light',
  Pepper: 'light',
  Mika: 'light',
  Juniper: 'medium',
  Zed: 'medium',
  Bolt: 'medium',
  Rusty: 'heavy',
  Rookie: 'medium',
};

const clampStat = (s: number): number => Math.max(1, Math.min(5, s));

/** Independent re-implementation of the M14 stat combination. */
function expectedStats(weightClass: WeightClass, body: KartBodyId) {
  const base = PLAN_KARTS[body];
  const mods: Record<WeightClass, { speed: number; accel: number; weight: number }> = {
    light: { speed: 0, accel: 1, weight: -1 },
    medium: { speed: 0, accel: 0, weight: 0 },
    heavy: { speed: 1, accel: 0, weight: 1 },
  };
  const mod = mods[weightClass];
  const slope = (stat: number, s: number): number => 1 + (clampStat(stat) - 3) * s;
  return {
    speedMul: slope(base.speed + mod.speed, CONFIG.stats.speedSlope),
    accelMul: slope(base.accel + mod.accel, CONFIG.stats.accelSlope),
    turnMul: slope(base.handling, CONFIG.stats.turnSlope),
    driftChargeMul: slope(base.handling, CONFIG.stats.driftChargeSlope),
    weightMul: slope(base.weight + mod.weight, CONFIG.stats.weightSlope),
  };
}

describe('M14 roster data', () => {
  it('fields 8 characters and 4 kart bodies with unique ids', () => {
    expect(CHARACTERS).toHaveLength(8);
    expect(AI_CHARACTERS).toHaveLength(7);
    expect(KART_BODIES).toHaveLength(4);
    expect(new Set(CHARACTERS.map((c) => c.id)).size).toBe(8);
    expect(new Set(CHARACTERS.map((c) => c.name)).size).toBe(8);
    expect(new Set(KART_BODIES.map((k) => k.id)).size).toBe(4);
    // The custom racer is the select grid's 8th entry.
    expect(CHARACTERS[7]).toBe(PLAYER_CHARACTER);
    expect(PLAYER_CHARACTER.isPlayerDefault).toBe(true);
    // Every character id resolves, and the AI preferred karts field a
    // mixed chassis set (all four bodies appear).
    const preferred = new Set(AI_CHARACTERS.map((c) => c.preferredKart));
    expect(preferred.size).toBe(4);
  });
});

describe('M14 stat combination (32 combinations)', () => {
  it('matches body stats + weight-class modifier, clamped and slope-mapped', () => {
    for (const character of CHARACTERS) {
      for (const body of KART_BODIES) {
        const got = characterStats(character, body.id);
        const want = expectedStats(PLAN_CLASSES[character.name]!, body.id);
        expect(got, `${character.name} + ${body.name}`).toEqual(want);
      }
    }
  });

  it('keeps every multiplier inside the documented stat band', () => {
    for (const character of CHARACTERS) {
      for (const body of KART_BODIES) {
        const s = characterStats(character, body.id);
        for (const mul of [s.speedMul, s.accelMul, s.turnMul, s.driftChargeMul, s.weightMul]) {
          expect(mul).toBeGreaterThan(0.75);
          expect(mul).toBeLessThan(1.25);
        }
      }
    }
  });

  it('gives Classic + medium class exactly the pre-M14 baseline', () => {
    for (const character of CHARACTERS.filter((c) => c.weightClass === 'medium')) {
      expect(characterStats(character, 'classic')).toEqual(NEUTRAL_STATS);
    }
  });

  it('defaults stats-less karts to neutral (pre-M14 physics)', () => {
    const kart = new Kart({ id: 0, name: 'legacy' });
    expect(kart.stats).toEqual(NEUTRAL_STATS);
  });

  it('makes the heavy speed/weight and light accel/weight modifiers felt', () => {
    // Rusty (heavy) in the Bruiser: clamped speed 5 and weight 5.
    const heavy = resolveStats('heavy', 'bruiser');
    expect(heavy.speedMul).toBeCloseTo(1 + 2 * CONFIG.stats.speedSlope, 12);
    expect(heavy.weightMul).toBeCloseTo(1 + 2 * CONFIG.stats.weightSlope, 12);
    // Volt (light) in the Dart: clamped accel 5 and weight 1.
    const light = resolveStats('light', 'dart');
    expect(light.accelMul).toBeCloseTo(1 + 2 * CONFIG.stats.accelSlope, 12);
    expect(light.weightMul).toBeCloseTo(1 - 2 * CONFIG.stats.weightSlope, 12);
  });

  it('shows the final clamped integer stats on the select screen', () => {
    // Rusty (heavy) in the Bruiser: speed and weight clamp at 5.
    const rusty = CHARACTERS.find((c) => c.name === 'Rusty')!;
    expect(displayStats(rusty, 'bruiser')).toEqual({ speed: 5, accel: 1, handling: 2, weight: 5 });
    // Volt (light) in the Dart: accel clamps at 5, weight at 1.
    const volt = CHARACTERS.find((c) => c.name === 'Volt')!;
    expect(displayStats(volt, 'dart')).toEqual({ speed: 2, accel: 5, handling: 4, weight: 1 });
    // Medium class + Classic is the all-3 baseline.
    const rookie = PLAYER_CHARACTER;
    expect(displayStats(rookie, 'classic')).toEqual({ speed: 3, accel: 3, handling: 3, weight: 3 });
  });
});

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

describe('M14 weight in kart-vs-kart collisions', () => {
  it('pushes the lighter kart further while preserving total separation', () => {
    const track = makeTrack();
    const p = track.spline.getPointAt(0.25);
    const heavy = new Kart({ id: 0, name: 'Heavy', stats: resolveStats('heavy', 'bruiser') });
    const light = new Kart({ id: 1, name: 'Light', stats: resolveStats('light', 'dart') });
    heavy.resetTo(p.pos.x - 0.6, p.pos.y, p.pos.z, 0);
    light.resetTo(p.pos.x + 0.6, p.pos.y, p.pos.z, 0);

    const race = new Race([heavy, light], 3, [0.25, 0.25]);
    race.phase = 'racing';
    race.update(DT, [heavy, light], [NEUTRAL, NEUTRAL], track);

    const heavyMove = Math.hypot(heavy.x - (p.pos.x - 0.6), heavy.z - p.pos.z);
    const lightMove = Math.hypot(light.x - (p.pos.x + 0.6), light.z - p.pos.z);
    // The heavier kart moves less.
    expect(heavyMove).toBeLessThan(lightMove);
    // Momentum split: displacements scale with the OTHER kart's weight.
    const wH = heavy.stats.weightMul;
    const wL = light.stats.weightMul;
    expect(lightMove / heavyMove).toBeCloseTo(wH / wL, 5);
    // The pair still separates to exactly the collision diameter.
    const dist = Math.hypot(light.x - heavy.x, light.z - heavy.z);
    expect(dist).toBeCloseTo(CONFIG.collision.radius * 2, 5);
  });
});

describe('M14 handling-driven drift charge', () => {
  it('charges mini-turbos faster with higher handling', () => {
    const track = makeTrack();
    const p = track.spline.getPointAt(0.25);
    const ticksToLevel1 = (stats: ReturnType<typeof resolveStats>): number => {
      const kart = new Kart({ id: 0, name: 'x', stats });
      kart.resetTo(p.pos.x, p.pos.y, p.pos.z, 0);
      kart.speed = CONFIG.kart.maxSpeed * 0.9;
      let ticks = 0;
      while (kart.driftLevel < 1 && ticks < 600) {
        kart.update(DT, { throttle: 1, steer: 1, drift: true, useItem: false }, track);
        ticks++;
      }
      return ticks;
    };
    const dartStats = resolveStats('light', 'dart'); // handling 4
    const bruiserStats = resolveStats('heavy', 'bruiser'); // handling 2
    const dart = ticksToLevel1(dartStats);
    const bruiser = ticksToLevel1(bruiserStats);
    expect(dart).toBeLessThan(bruiser);
    // Level 1 charges in 0.8 s scaled by the charge multiplier, +/- a
    // tick of quantisation.
    expect(dart).toBeLessThanOrEqual(
      Math.ceil((0.8 / dartStats.driftChargeMul) * CONFIG.tickRateHz) + 1,
    );
    expect(bruiser).toBeGreaterThanOrEqual(
      Math.floor((0.8 / bruiserStats.driftChargeMul) * CONFIG.tickRateHz) - 1,
    );
  });
});

describe('M14 selection persistence', () => {
  const mkStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      dump: () => map,
    };
  };

  it('round-trips a non-default selection', () => {
    const storage = mkStorage();
    const selection = {
      character: CHARACTERS.find((c) => c.name === 'Rusty')!,
      kart: KART_BODIES.find((k) => k.id === 'bruiser')!,
    };
    saveSelection(selection, storage);
    expect(loadSelection(storage)).toEqual(selection);
    // Raw payload is id-based, not object-serialised.
    expect(storage.dump().get('wacky-karts:character-select')).toBe(
      JSON.stringify({ characterId: 'Rusty', kartId: 'bruiser' }),
    );
  });

  it('falls back per-field on unknown ids and to defaults on junk', () => {
    expect(parseSelection({ characterId: ' nobody', kartId: 'dart' }).character).toBe(
      defaultSelection().character,
    );
    expect(parseSelection({ characterId: 'Volt', kartId: 'hovercar' }).kart).toBe(
      defaultSelection().kart,
    );
    expect(parseSelection('not an object')).toEqual(defaultSelection());
    expect(parseSelection(null)).toEqual(defaultSelection());
  });

  it('survives blocked storage without throwing', () => {
    const throwing = {
      getItem: (): string | null => {
        throw new Error('blocked');
      },
      setItem: (): void => {
        throw new Error('blocked');
      },
    };
    expect(loadSelection(throwing)).toEqual(defaultSelection());
    expect(() => saveSelection(defaultSelection(), throwing)).not.toThrow();
  });
});
