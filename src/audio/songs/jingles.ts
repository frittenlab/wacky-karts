/**
 * Results and podium jingles (M10): a happy fanfare for a top-3 finish, a
 * calm tail for 4th-8th, and the GP podium fanfare. One-shot songs - the
 * loop point sits at the song end so the sequencer simply stops.
 * Original compositions (PLAN.md §1 rule 1).
 */

import { DRUM_KICK, DRUM_SNARE, type Song } from '../sequencer';
import { n, oompah } from './build';

/** 4th-8th place: calm, wistful, F major. */
export const resultsCalm: Song = {
  id: 'results-calm',
  tempo: 92,
  beatsPerBar: 4,
  bars: 2,
  loopStartBar: 2,
  channels: [
    {
      kind: 'pulse',
      duty: 0.5,
      gain: 0.26,
      vibrato: 0.2,
      notes: [n(65, 0, 2), n(69, 2, 1), n(72, 3, 1), n(70, 4, 2), n(65, 6, 2)],
    },
    {
      kind: 'pulse',
      duty: 0.25,
      gain: 0.12,
      notes: [n(53, 0, 4), n(50, 4, 4)],
    },
    {
      kind: 'triangle',
      gain: 0.5,
      notes: [n(41, 0, 2), n(48, 2, 2), n(46, 4, 2), n(41, 6, 2)],
    },
  ],
};

/** 1st-3rd place: bright, bouncy, C major. */
export const resultsHappy: Song = {
  id: 'results-happy',
  tempo: 150,
  beatsPerBar: 4,
  bars: 4,
  loopStartBar: 4,
  channels: [
    {
      kind: 'pulse',
      duty: 0.25,
      gain: 0.28,
      vibrato: 0.12,
      notes: [
        n(72, 0, 0.5),
        n(76, 0.5, 0.5),
        n(79, 1, 0.5),
        n(84, 1.5, 0.5),
        n(83, 2, 1),
        n(79, 3, 1),
        n(81, 4, 0.5),
        n(77, 4.5, 0.5),
        n(81, 5, 0.5),
        n(84, 5.5, 0.5),
        n(86, 6, 2),
        n(88, 8, 1),
        n(86, 9, 1),
        n(84, 10, 1),
        n(79, 11, 1),
        n(81, 12, 2),
        n(84, 14, 2),
      ],
    },
    {
      kind: 'pulse',
      duty: 0.5,
      gain: 0.12,
      notes: [
        n(64, 0, 2),
        n(60, 2, 2),
        n(65, 4, 2),
        n(62, 6, 2),
        n(64, 8, 2),
        n(67, 10, 2),
        n(60, 12, 4),
      ],
    },
    {
      kind: 'triangle',
      gain: 0.5,
      notes: [...oompah(48, 0, 8), ...oompah(48, 8, 8)],
    },
    {
      kind: 'noise',
      gain: 0.45,
      notes: [
        { midi: DRUM_KICK, start: 0, length: 0.2 },
        { midi: DRUM_SNARE, start: 1, length: 0.2 },
        { midi: DRUM_KICK, start: 2, length: 0.2 },
        { midi: DRUM_SNARE, start: 3, length: 0.2 },
        { midi: DRUM_KICK, start: 4, length: 0.2 },
        { midi: DRUM_SNARE, start: 5, length: 0.2 },
        { midi: DRUM_KICK, start: 6, length: 0.2 },
        { midi: DRUM_SNARE, start: 7, length: 0.2 },
        { midi: DRUM_KICK, start: 8, length: 0.2 },
        { midi: DRUM_SNARE, start: 9, length: 0.2 },
        { midi: DRUM_KICK, start: 10, length: 0.2 },
        { midi: DRUM_SNARE, start: 11, length: 0.2 },
        { midi: DRUM_KICK, start: 12, length: 0.2 },
        { midi: DRUM_KICK, start: 13, length: 0.2 },
        { midi: DRUM_KICK, start: 14, length: 0.2 },
      ],
    },
  ],
};

/** GP podium: a short triumphant fanfare, C major with a big ending. */
export const podiumFanfare: Song = {
  id: 'podium-fanfare',
  tempo: 120,
  beatsPerBar: 4,
  bars: 4,
  loopStartBar: 4,
  channels: [
    {
      kind: 'pulse',
      duty: 0.25,
      gain: 0.3,
      vibrato: 0.1,
      notes: [
        n(67, 0, 0.5),
        n(67, 0.5, 0.5),
        n(67, 1, 0.5),
        n(72, 1.5, 1),
        n(71, 2.5, 0.5),
        n(72, 3, 1),
        n(74, 4, 0.5),
        n(76, 4.5, 0.5),
        n(79, 5, 1.5),
        n(76, 6.5, 0.5),
        n(79, 7, 1),
        n(84, 8, 1.5),
        n(83, 9.5, 0.5),
        n(79, 10, 1.5),
        n(81, 11.5, 0.5),
        n(84, 12, 4),
      ],
    },
    {
      kind: 'pulse',
      duty: 0.125,
      gain: 0.13,
      notes: [
        n(64, 0, 2),
        n(60, 2, 2),
        n(65, 4, 2),
        n(67, 6, 2),
        n(64, 8, 2),
        n(67, 10, 2),
        n(60, 12, 4),
      ],
    },
    {
      kind: 'triangle',
      gain: 0.55,
      notes: [
        n(48, 0, 2),
        n(55, 2, 2),
        n(53, 4, 2),
        n(55, 6, 2),
        n(48, 8, 2),
        n(55, 10, 2),
        n(48, 12, 1),
        n(53, 13, 1),
        n(55, 14, 1),
        n(60, 15, 1),
      ],
    },
    {
      kind: 'noise',
      gain: 0.5,
      notes: [
        { midi: DRUM_KICK, start: 0, length: 0.2 },
        { midi: DRUM_SNARE, start: 1, length: 0.2 },
        { midi: DRUM_KICK, start: 2, length: 0.2 },
        { midi: DRUM_SNARE, start: 3, length: 0.2 },
        { midi: DRUM_KICK, start: 4, length: 0.2 },
        { midi: DRUM_SNARE, start: 5, length: 0.2 },
        { midi: DRUM_KICK, start: 6, length: 0.2 },
        { midi: DRUM_KICK, start: 8, length: 0.2 },
        { midi: DRUM_SNARE, start: 9, length: 0.2 },
        { midi: DRUM_KICK, start: 10, length: 0.2 },
        { midi: DRUM_SNARE, start: 11, length: 0.2 },
        { midi: DRUM_KICK, start: 12, length: 0.2 },
        { midi: DRUM_SNARE, start: 13, length: 0.2 },
        { midi: DRUM_KICK, start: 14, length: 0.2 },
        { midi: DRUM_KICK, start: 15, length: 0.2 },
      ],
    },
  ],
};
