import type { Rng } from '../core/rng';
import { compareGpStandings, gpPoints } from './scoring';

/**
 * A 3-race cup (PLAN.md §4.7): points per race, running standings, the
 * next-race grid order and the podium. Pure logic - no rendering, no DOM.
 * Unit-tested in tests/grandPrix.test.ts.
 */

/** One kart's row in the GP standings. */
export interface GpStanding {
  readonly kartId: number;
  /** 1-based standing, 1 = leader. */
  position: number;
  points: number;
  /** Finishing position per completed race, in race order. */
  readonly finishes: readonly number[];
}

export class GrandPrix {
  /** Kart ids taking part, in roster order. */
  readonly kartIds: readonly number[];
  /** Track id per race, in race order. */
  readonly trackIds: readonly string[];

  /** Number of races completed so far. */
  private racesDone = 0;
  /** Per completed race: kart ids ordered by finishing position (1st first). */
  private readonly raceOrders: number[][] = [];
  private readonly points = new Map<number, number>();

  constructor(
    trackIds: readonly string[],
    kartIds: readonly number[],
    /** Seed for the race-1 grid shuffle. */
    private readonly rng: Rng,
  ) {
    if (trackIds.length === 0) throw new Error('GrandPrix needs at least one race');
    if (kartIds.length < 2) throw new Error('GrandPrix needs at least two karts');
    this.trackIds = trackIds;
    this.kartIds = kartIds;
    for (const id of kartIds) this.points.set(id, 0);
  }

  get totalRaces(): number {
    return this.trackIds.length;
  }

  /** 0-based index of the next race to run. */
  get raceIndex(): number {
    return this.racesDone;
  }

  get finished(): boolean {
    return this.racesDone >= this.totalRaces;
  }

  /**
   * Grid slot order for the upcoming race (slot 0 = front row, closest to
   * the start line). Race 1 is a seeded random order; later races are the
   * reverse of the current standings, leader at the back (PLAN.md §4.7).
   */
  gridOrder(): readonly number[] {
    if (this.racesDone === 0) {
      return this.rng.shuffle([...this.kartIds]);
    }
    const order = this.standings().map((row) => row.kartId);
    order.reverse();
    return order;
  }

  /**
   * Record a completed race. `finishOrder` lists kart ids by finishing
   * position (1st first). Awards points and advances the cup.
   */
  recordRace(finishOrder: readonly number[]): void {
    if (this.finished) throw new Error('GrandPrix: cup already finished');
    if (finishOrder.length !== this.kartIds.length) {
      throw new Error('GrandPrix: finish order must cover every kart');
    }
    const seen = new Set(finishOrder);
    if (seen.size !== finishOrder.length || !this.kartIds.every((id) => seen.has(id))) {
      throw new Error('GrandPrix: finish order must be a permutation of the roster');
    }

    this.raceOrders.push([...finishOrder]);
    finishOrder.forEach((kartId, i) => {
      this.points.set(kartId, (this.points.get(kartId) ?? 0) + gpPoints(i + 1));
    });
    this.racesDone++;
  }

  /** Points earned in a single recorded race (0 if unknown kart/race). */
  racePoints(kartId: number, raceIndex: number): number {
    const order = this.raceOrders[raceIndex];
    if (!order) return 0;
    const i = order.indexOf(kartId);
    return i >= 0 ? gpPoints(i + 1) : 0;
  }

  /** Current standings, best first (PLAN.md §4.7 tie-break). */
  standings(): GpStanding[] {
    const rows = this.kartIds.map((kartId) => ({
      kartId,
      position: 0,
      points: this.points.get(kartId) ?? 0,
      finishes: this.raceOrders.map((order) => order.indexOf(kartId) + 1),
    }));
    rows.sort(compareGpStandings);
    rows.forEach((row, i) => {
      row.position = i + 1;
    });
    return rows;
  }
}
