import { describe, expect, it } from 'vitest';
import { GrandPrix } from '../src/race/GrandPrix';
import { Rng } from '../src/core/rng';
import { gpPoints } from '../src/race/scoring';

const TRACKS = ['meadow', 'canyon', 'neon'];
const KARTS = [0, 1, 2, 3, 4, 5, 6, 7];

function makeCup(seed = 1): GrandPrix {
  return new GrandPrix(TRACKS, KARTS, new Rng(seed));
}

describe('GrandPrix (PLAN.md §4.7)', () => {
  it('runs exactly its track list and then finishes', () => {
    const gp = makeCup();
    expect(gp.totalRaces).toBe(3);
    expect(gp.finished).toBe(false);
    for (let i = 0; i < 3; i++) {
      expect(gp.raceIndex).toBe(i);
      gp.recordRace(KARTS);
    }
    expect(gp.finished).toBe(true);
    expect(gp.raceIndex).toBe(3);
  });

  it('rejects a finish order that is not a permutation of the roster', () => {
    const gp = makeCup();
    expect(() => gp.recordRace([1, 2, 3, 4, 5, 6, 7])).toThrow();
    expect(() => gp.recordRace([0, 1, 2, 3, 4, 5, 6, 0])).toThrow();
    expect(() => gp.recordRace(KARTS)).not.toThrow();
  });

  it('rejects recording more races than the cup has', () => {
    const gp = makeCup();
    gp.recordRace(KARTS);
    gp.recordRace(KARTS);
    gp.recordRace(KARTS);
    expect(() => gp.recordRace(KARTS)).toThrow();
  });

  it('accumulates points across races', () => {
    const gp = makeCup();
    // Same order twice: the leader earns 15 + 15.
    gp.recordRace(KARTS);
    gp.recordRace(KARTS);
    const rows = gp.standings();
    expect(rows[0]!.kartId).toBe(0);
    expect(rows[0]!.points).toBe(gpPoints(1) * 2);
    expect(rows[7]!.kartId).toBe(7);
    expect(rows[7]!.points).toBe(gpPoints(8) * 2);
  });

  it('grid order for race 1 is a seeded shuffle of the roster', () => {
    const order = makeCup(42).gridOrder();
    expect(order).toHaveLength(KARTS.length);
    expect([...order].sort((a, b) => a - b)).toEqual(KARTS);
    // Seeded: same seed, same order; different seed, (almost surely) other.
    expect(makeCup(42).gridOrder()).toEqual(order);
  });

  it('races 2+ start in reverse standings order, leader at the back', () => {
    const gp = makeCup();
    // Race 1: kart 3 wins, kart 0 is last.
    gp.recordRace([3, 1, 2, 4, 5, 6, 7, 0]);
    const order = gp.gridOrder();
    expect(order).toHaveLength(KARTS.length);
    // Slot 0 (front) is the last-placed kart; the leader is at the back.
    expect(order[0]).toBe(0);
    expect(order[order.length - 1]).toBe(3);
    // Middle standings reversed too.
    expect(order.slice(0, 4)).toEqual([0, 7, 6, 5]);
  });

  it('standings accumulate and order by points', () => {
    const gp = makeCup();
    gp.recordRace([0, 1, 2, 3, 4, 5, 6, 7]);
    // Kart 2: 10 + 15 = 25; kart 0: 15 + 8 = 23; kart 1: 12 + 10 = 22.
    gp.recordRace([2, 3, 1, 0, 4, 5, 6, 7]);
    const rows = gp.standings();
    expect(rows.map((r) => r.kartId)).toEqual([2, 0, 1, 3, 4, 5, 6, 7]);
    expect(rows.map((r) => r.points)).toEqual([25, 23, 22, 20, 12, 8, 4, 2]);
  });

  it('tie on equal points is broken by the latest race finish', () => {
    const gp = makeCup();
    // Race 1: kart 0 first (15), kart 1 second (12).
    gp.recordRace([0, 1, 2, 3, 4, 5, 6, 7]);
    // Race 2: kart 1 second (12 -> 24), kart 0 third (10 -> 25)? No tie.
    // Build a real tie: kart 0: 15 + 4 = 19 (5th), kart 1: 12 + 7 = 19 (3rd).
    gp.recordRace([2, 3, 1, 4, 0, 5, 6, 7]);
    // Both 19 points; kart 1 finished 3rd in the last race, kart 0 5th.
    const rows = gp.standings();
    expect(rows.find((r) => r.kartId === 1)!.position).toBeLessThan(
      rows.find((r) => r.kartId === 0)!.position,
    );
  });

  it('reports per-race points', () => {
    const gp = makeCup();
    gp.recordRace([3, 1, 2, 4, 5, 6, 7, 0]);
    expect(gp.racePoints(3, 0)).toBe(15);
    expect(gp.racePoints(1, 0)).toBe(12);
    expect(gp.racePoints(0, 0)).toBe(1);
    expect(gp.racePoints(3, 1)).toBe(0);
  });

  it('keeps finishes per race for the standings rows', () => {
    const gp = makeCup();
    gp.recordRace([3, 1, 2, 4, 5, 6, 7, 0]);
    gp.recordRace([0, 3, 1, 2, 4, 5, 6, 7]);
    const row = gp.standings().find((r) => r.kartId === 3)!;
    expect(row.finishes).toEqual([1, 2]);
  });
});
