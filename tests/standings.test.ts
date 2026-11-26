import { describe, expect, it } from 'vitest';
import { compareStandings } from '../src/race/Race';

describe('race standings order (PLAN.md §4.5)', () => {
  it('ranks finished karts by finish time, ahead of everyone racing', () => {
    const finishedFast = { finished: true, finishTime: 100, progress: 3.5 };
    const finishedSlow = { finished: true, finishTime: 120, progress: 3.5 };
    const racingLeader = { finished: false, finishTime: null, progress: 2.9 };
    const racingMid = { finished: false, finishTime: null, progress: 1.2 };
    const racingBack = { finished: false, finishTime: null, progress: 0.4 };

    const order = [racingBack, finishedSlow, racingMid, finishedFast, racingLeader].sort(
      compareStandings,
    );
    expect(order).toEqual([finishedFast, finishedSlow, racingLeader, racingMid, racingBack]);
  });

  it('breaks progress ties stably (equal progress keeps array order)', () => {
    const a = { finished: false, finishTime: null, progress: 1.5 };
    const b = { finished: false, finishTime: null, progress: 1.5 };
    expect(compareStandings(a, b)).toBe(0);
  });

  it('sorts pure progress fields correctly', () => {
    const entries = [
      { finished: false, finishTime: null, progress: 0.1 },
      { finished: false, finishTime: null, progress: 0.9 },
      { finished: false, finishTime: null, progress: 0.5 },
    ].sort(compareStandings);
    expect(entries.map((e) => e.progress)).toEqual([0.9, 0.5, 0.1]);
  });
});
