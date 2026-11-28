/**
 * Meadow Loop theme (M10): bright, upbeat, G major. Bouncy eighth-note
 * melody, offbeat chord stabs and an oom-pah bass. Original composition
 * (PLAN.md §1 rule 1).
 */

import { DRUM_HIHAT, DRUM_KICK, DRUM_SNARE, type Song, type SongNote } from '../sequencer';
import { drumTrack, n, oompah, place, stabs } from './build';

const TEMPO = 132;
const BPB = 4;
const BARS = 48;
const LOOP_START_BAR = 8;

interface Slot {
  root: number;
  tones: readonly number[];
}

const G: Slot = { root: 43, tones: [59, 62, 67] };
const D: Slot = { root: 50, tones: [57, 62, 66] };
const EM: Slot = { root: 52, tones: [55, 59, 64] };
const C: Slot = { root: 48, tones: [55, 60, 64] };
const AM: Slot = { root: 45, tones: [57, 60, 64] };

const SLOTS: Readonly<Record<'A' | 'B' | 'A2', readonly Slot[]>> = {
  A: [G, D, EM, C],
  B: [C, G, AM, D],
  A2: [G, D, C, D],
};

const PHRASES: readonly ('A' | 'B' | 'A2')[] = ['A', 'A', 'B', 'A2', 'A', 'B'];

const MELODY_A: readonly SongNote[] = [
  n(79, 0, 1),
  n(83, 1, 0.5),
  n(81, 1.5, 0.5),
  n(79, 2, 1),
  n(74, 3, 1),
  n(76, 4, 0.5),
  n(74, 4.5, 0.5),
  n(71, 5, 1),
  n(74, 6, 2),
  n(78, 8, 1),
  n(81, 9, 1),
  n(78, 10, 1),
  n(74, 11, 1),
  n(69, 12, 2),
  n(74, 14, 2),
  n(76, 16, 1),
  n(79, 17, 1),
  n(83, 18, 1),
  n(79, 19, 1),
  n(76, 20, 2),
  n(71, 22, 2),
  n(79, 24, 1),
  n(76, 25, 1),
  n(72, 26, 2),
  n(74, 28, 1),
  n(76, 29, 1),
  n(78, 30, 2),
];

const MELODY_B: readonly SongNote[] = [
  n(76, 0, 1),
  n(72, 1, 1),
  n(79, 2, 2),
  n(76, 4, 1),
  n(72, 5, 1),
  n(76, 6, 2),
  n(74, 8, 1),
  n(79, 9, 1),
  n(83, 10, 2),
  n(79, 12, 2),
  n(74, 14, 2),
  n(81, 16, 1),
  n(79, 17, 1),
  n(76, 18, 2),
  n(72, 20, 2),
  n(76, 22, 2),
  n(78, 24, 2),
  n(74, 26, 2),
  n(69, 28, 2),
  n(74, 30, 2),
];

const MELODY_A2: readonly SongNote[] = [
  ...MELODY_A.slice(0, -3),
  n(79, 24, 1),
  n(81, 25, 1),
  n(83, 26, 2),
  n(81, 28, 2),
  n(79, 30, 2),
];

const MELODIES: Readonly<Record<'A' | 'B' | 'A2', readonly SongNote[]>> = {
  A: MELODY_A,
  B: MELODY_B,
  A2: MELODY_A2,
};

function build(): { melody: SongNote[]; harmony: SongNote[]; bass: SongNote[]; drums: SongNote[] } {
  const melody: SongNote[] = [];
  const harmony: SongNote[] = [];
  const bass: SongNote[] = [];
  PHRASES.forEach((phrase, i) => {
    const phraseStart = i * 8 * BPB;
    melody.push(...place(MELODIES[phrase]!, phraseStart));
    SLOTS[phrase]!.forEach((slot, s) => {
      const slotStart = phraseStart + s * 2 * BPB;
      harmony.push(...stabs(slot.tones, slotStart, 2 * BPB));
      bass.push(...oompah(slot.root, slotStart, 2 * BPB));
    });
  });
  const drums = drumTrack(BARS, BPB, [
    [0, DRUM_KICK],
    [2, DRUM_KICK],
    [1, DRUM_SNARE],
    [3, DRUM_SNARE],
    [0, DRUM_HIHAT],
    [0.5, DRUM_HIHAT],
    [1, DRUM_HIHAT],
    [1.5, DRUM_HIHAT],
    [2, DRUM_HIHAT],
    [2.5, DRUM_HIHAT],
    [3, DRUM_HIHAT],
    [3.5, DRUM_HIHAT],
  ]);
  return { melody, harmony, bass, drums };
}

const { melody, harmony, bass, drums } = build();

export const meadowLoop: Song = {
  id: 'meadow-loop',
  tempo: TEMPO,
  beatsPerBar: BPB,
  bars: BARS,
  loopStartBar: LOOP_START_BAR,
  channels: [
    { kind: 'pulse', duty: 0.25, gain: 0.3, vibrato: 0.15, notes: melody },
    { kind: 'pulse', duty: 0.5, gain: 0.13, notes: harmony },
    { kind: 'triangle', gain: 0.55, notes: bass },
    { kind: 'noise', gain: 0.5, notes: drums },
  ],
};
