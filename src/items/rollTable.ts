import { CONFIG } from '../config/sim';
import type { Rng } from '../core/rng';

/**
 * Position-dependent item roll table (PLAN.md §4.3). Pure logic.
 *
 * Leaders mostly get Oil Slick and Bouncer Orb; the back of the pack gets
 * Triple Nitro, Seeker Orb and Storm Cloud (rare, last places only). The
 * table lives in CONFIG.items.rollTable as bands over the kart's fractional
 * position (position-1)/(karts-1).
 */

export const ITEM_TYPES = [
  'nitro',
  'tripleNitro',
  'oilSlick',
  'bouncer',
  'seeker',
  'shield',
  'storm',
] as const;

export type ItemType = (typeof ITEM_TYPES)[number];

/** One roll-table band: positions up to maxPosFrac use these weights. */
export interface RollBand {
  maxPosFrac: number;
  weights: Readonly<Record<ItemType, number>>;
}

/**
 * Weight map of the band that applies to the kart at `position` (1-based) of
 * `totalKarts`. Exposed for the roll-table distribution test (§6).
 */
export function rollTableWeights(position: number, totalKarts: number): Map<ItemType, number> {
  const frac = totalKarts > 1 ? (position - 1) / (totalKarts - 1) : 0;
  const bands = CONFIG.items.rollTable;
  let band = bands[bands.length - 1]!;
  for (const b of bands) {
    if (frac <= b.maxPosFrac) {
      band = b;
      break;
    }
  }
  return new Map(Object.entries(band.weights) as [ItemType, number][]);
}

/**
 * Roll an item for the kart at `position` (1-based) of `totalKarts`, using
 * the seeded RNG so races replay deterministically.
 */
export function rollItem(rng: Rng, position: number, totalKarts: number): ItemType {
  const frac = totalKarts > 1 ? (position - 1) / (totalKarts - 1) : 0;
  const bands = CONFIG.items.rollTable;
  let band = bands[bands.length - 1]!;
  for (const b of bands) {
    if (frac <= b.maxPosFrac) {
      band = b;
      break;
    }
  }
  const entries = Object.entries(band.weights) as [ItemType, number][];
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let pick = rng.next() * total;
  for (const [item, weight] of entries) {
    pick -= weight;
    if (pick < 0) return item;
  }
  return entries[entries.length - 1]![0];
}
