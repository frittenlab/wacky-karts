import { describe, expect, it } from 'vitest';
import { compareGpStandings, gpPoints } from '../src/race/scoring';

describe('GP points table (PLAN.md §4.7)', () => {
  it('awards 15, 12, 10, 8, 6, 4, 2, 1 for places 1-8', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(gpPoints)).toEqual([15, 12, 10, 8, 6, 4, 2, 1]);
  });

  it('scores nothing for positions beyond the roster', () => {
    expect(gpPoints(9)).toBe(0);
    expect(gpPoints(20)).toBe(0);
    expect(gpPoints(0)).toBe(0);
    expect(gpPoints(-1)).toBe(0);
  });
});

describe('GP standings tie-break (PLAN.md §4.7)', () => {
  it('sorts by points, descending', () => {
    const a = { kartId: 1, points: 30, finishes: [1, 2] };
    const b = { kartId: 2, points: 31, finishes: [5, 6] };
    expect(compareGpStandings(a, b)).toBeGreaterThan(0);
    expect(compareGpStandings(b, a)).toBeLessThan(0);
  });

  it('breaks a points tie by the best finish in the last race', () => {
    // Both 27 points; kart 2 finished 2nd in race 2, kart 1 only 3rd.
    const a = { kartId: 1, points: 27, finishes: [1, 3] };
    const b = { kartId: 2, points: 27, finishes: [2, 2] };
    expect(compareGpStandings(a, b)).toBeGreaterThan(0);
    expect(compareGpStandings(b, a)).toBeLessThan(0);
  });

  it('walks back to earlier races when the last race is also tied', () => {
    const a = { kartId: 1, points: 27, finishes: [3, 2] };
    const b = { kartId: 2, points: 27, finishes: [2, 2] };
    expect(compareGpStandings(a, b)).toBeGreaterThan(0);
  });

  it('falls back to roster order when everything is equal', () => {
    const a = { kartId: 3, points: 27, finishes: [2, 2] };
    const b = { kartId: 1, points: 27, finishes: [2, 2] };
    expect(compareGpStandings(a, b)).toBeGreaterThan(0);
    expect(compareGpStandings(b, a)).toBeLessThan(0);
  });

  it('treats a missed race as the worst finish', () => {
    // Kart 1 has only one race on record; kart 2 raced both.
    const a = { kartId: 1, points: 15, finishes: [1] };
    const b = { kartId: 2, points: 15, finishes: [1, 4] };
    // The last race is race 2: kart 1 did not finish it.
    expect(compareGpStandings(a, b)).toBeGreaterThan(0);
  });
});
