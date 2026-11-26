import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';

describe('Rng (mulberry32)', () => {
  it('produces identical sequences for identical seeds', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let i = 0; i < 100; i++) {
      expect(a.next()).toBe(b.next());
    }
  });

  it('produces different sequences for different seeds', () => {
    const a = new Rng(1);
    const b = new Rng(2);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).not.toEqual(seqB);
  });

  it('returns floats in [0, 1)', () => {
    const rng = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('int() respects inclusive/exclusive bounds', () => {
    const rng = new Rng(99);
    for (let i = 0; i < 500; i++) {
      const v = rng.int(2, 5);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThan(5);
    }
  });

  it('int() throws on an empty range', () => {
    const rng = new Rng(1);
    expect(() => rng.int(3, 3)).toThrow(RangeError);
  });

  it('pick() returns an element of the input', () => {
    const rng = new Rng(1234);
    const items = ['a', 'b', 'c'] as const;
    for (let i = 0; i < 50; i++) {
      expect(items).toContain(rng.pick(items));
    }
  });

  it('pick() throws on an empty array', () => {
    const rng = new Rng(1);
    expect(() => rng.pick([])).toThrow(RangeError);
  });

  it('shuffle() returns a permutation without mutating the input', () => {
    const rng = new Rng(555);
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const shuffled = rng.shuffle(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(input);
  });

  it('shuffle() is deterministic for a given seed', () => {
    expect(new Rng(8).shuffle([1, 2, 3, 4, 5])).toEqual(new Rng(8).shuffle([1, 2, 3, 4, 5]));
  });
});
