/**
 * Character and kart data + the stat system (PLAN.md M14). Pure game
 * logic - no three.js (§4.9 layering rule: models live in
 * render/characters and render/karts and depend on THIS module, never
 * the other way round).
 *
 * A racer is a character (weight class, colour, aggression) in a kart
 * body (four stats, 1-5). The weight class applies a small stat
 * modifier, then each stat point above/below centre 3 scales one
 * physics multiplier (slopes in CONFIG.stats, tuned so the lap-time
 * spread across all 32 combinations stays within ~5%).
 */

import { CONFIG, type KartBodyId, type WeightClass } from '../config';
import { clamp } from '../core/math';

/** The four stats every kart body carries (1-5, centre 3). */
export interface KartBodyStats {
  /** Top speed. */
  speed: number;
  /** Engine acceleration. */
  accel: number;
  /** Turn rate and drift charge rate. */
  handling: number;
  /** Collision push share and item-slow resistance. */
  weight: number;
}

/** One selectable kart chassis (M14 PLAN table). */
export interface KartBodyDef {
  readonly id: KartBodyId;
  /** Display name (select screen, look data). */
  readonly name: string;
  readonly stats: KartBodyStats;
}

/** The four kart bodies, in select-screen order. */
export const KART_BODIES: readonly KartBodyDef[] = [
  { id: 'classic', name: 'Classic', stats: { speed: 3, accel: 3, handling: 3, weight: 3 } },
  { id: 'dart', name: 'Dart', stats: { speed: 2, accel: 5, handling: 4, weight: 1 } },
  { id: 'bruiser', name: 'Bruiser', stats: { speed: 5, accel: 1, handling: 2, weight: 5 } },
  { id: 'drifter', name: 'Drifter', stats: { speed: 3, accel: 3, handling: 5, weight: 2 } },
];

/** One playable character (M14 PLAN table). */
export interface CharacterDef {
  /** Unique id, also the persistence key value. */
  readonly id: string;
  readonly name: string;
  /** Main colour: minimap dot, HUD, kart livery. */
  readonly color: number;
  readonly weightClass: WeightClass;
  /** Kart this character drives when the AI field is built. */
  readonly preferredKart: KartBodyId;
  /** Personality multiplier on the difficulty's aggression (M12). */
  readonly aggression: number;
  /** True for the customisable player-default racer. */
  readonly isPlayerDefault: boolean;
}

/** The 7 AI characters, roster order (ids 1-7 in Game). */
export const AI_CHARACTERS: readonly CharacterDef[] = CONFIG.ai.roster.map((r) => ({
  id: r.name,
  name: r.name,
  color: r.color,
  weightClass: r.weightClass,
  preferredKart: r.preferredKart,
  aggression: r.aggression,
  isPlayerDefault: false,
}));

/**
 * The customisable racer: medium weight, takes the player's chosen
 * colour from the setup screen (palette) instead of a fixed livery.
 * Listed as "Rookie" when the AI fields it (the player's own kart is
 * always named after the player, so the names never collide).
 */
export const PLAYER_CHARACTER: CharacterDef = {
  id: 'rookie',
  name: 'Rookie',
  color: CONFIG.player.color,
  weightClass: 'medium',
  preferredKart: 'classic',
  aggression: 1,
  isPlayerDefault: true,
};

/** All 8 characters in select-screen order (roster, then custom). */
export const CHARACTERS: readonly CharacterDef[] = [...AI_CHARACTERS, PLAYER_CHARACTER];

/** Character by id (exact match; null when unknown). */
export function characterById(id: string): CharacterDef | null {
  return CHARACTERS.find((c) => c.id === id) ?? null;
}

/** Kart body by id (exact match; null when unknown). */
export function kartBodyById(id: KartBodyId): KartBodyDef | null {
  return KART_BODIES.find((k) => k.id === id) ?? null;
}

/**
 * Resolved per-kart physics multipliers. All 1 = the M12-tuned baseline
 * (Classic + medium class is exactly that, so the default combination
 * and every stats-less Kart keep their current behaviour).
 */
export interface ResolvedStats {
  /** Multiplies CONFIG.kart.maxSpeed. */
  readonly speedMul: number;
  /** Multiplies CONFIG.kart.engineAccel. */
  readonly accelMul: number;
  /** Multiplies CONFIG.kart.turnRate. */
  readonly turnMul: number;
  /** Multiplies the drift charge rate (divides level charge times). */
  readonly driftChargeMul: number;
  /** Relative mass: collision push share, item-slow resistance. */
  readonly weightMul: number;
}

/** The stats of a stats-less Kart: identical to pre-M14 physics. */
export const NEUTRAL_STATS: ResolvedStats = {
  speedMul: 1,
  accelMul: 1,
  turnMul: 1,
  driftChargeMul: 1,
  weightMul: 1,
};

/** Map one stat (1-5, centre 3) to a multiplier via a CONFIG slope. */
function statMul(stat: number, slope: number): number {
  return 1 + (clamp(stat, 1, 5) - 3) * slope;
}

/**
 * Combine a weight class and a kart body into physics multipliers:
 * body stats + weight-class modifier (light = +accel/-weight,
 * heavy = +speed/+weight), clamped to 1-5, then slope-mapped.
 */
export function resolveStats(weightClass: WeightClass, body: KartBodyId): ResolvedStats {
  const base = kartBodyById(body)!.stats;
  const mod = CONFIG.stats.weightClassMods[weightClass];
  return {
    speedMul: statMul(base.speed + mod.speed, CONFIG.stats.speedSlope),
    accelMul: statMul(base.accel + mod.accel, CONFIG.stats.accelSlope),
    turnMul: statMul(base.handling, CONFIG.stats.turnSlope),
    driftChargeMul: statMul(base.handling, CONFIG.stats.driftChargeSlope),
    weightMul: statMul(base.weight + mod.weight, CONFIG.stats.weightSlope),
  };
}

/** Resolve the stats a given character gets in a given kart body. */
export function characterStats(character: CharacterDef, body: KartBodyId): ResolvedStats {
  return resolveStats(character.weightClass, body);
}

/**
 * The final integer stats (1-5, after the weight-class modifier and
 * clamping) as shown on the select screen's stat bars. This is the
 * human-readable form of resolveStats; the physics reads the multipliers.
 */
export interface DisplayStats {
  speed: number;
  accel: number;
  handling: number;
  weight: number;
}

/** Final stats for the select screen's live stat bars. */
export function displayStats(character: CharacterDef, body: KartBodyId): DisplayStats {
  const base = kartBodyById(body)!.stats;
  const mod = CONFIG.stats.weightClassMods[character.weightClass];
  return {
    speed: clamp(base.speed + mod.speed, 1, 5),
    accel: clamp(base.accel + mod.accel, 1, 5),
    handling: clamp(base.handling, 1, 5),
    weight: clamp(base.weight + mod.weight, 1, 5),
  };
}
