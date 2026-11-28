/**
 * Dune Drift theme (M10): driving, minor, western. A minor with a
 * harmonic-minor raised 7th, galloping bass, spacious half-time drums.
 * Original composition (PLAN.md §1 rule 1).
 */

import { DRUM_HIHAT, DRUM_KICK, DRUM_SNARE, type Song, type SongNote } from '../sequencer';
import { arp, drumTrack, n, place, pump } from './build';

const TEMPO = 140;
const BPB = 4;
const BARS = 48;
const LOOP_START_BAR = 8;

interface Slot {
  root: number;
  tones: readonly number[];
}

const AM: Slot = { root: 45, tones: [57, 60, 64] };
const DM: Slot = { root: 50, tones: [62, 65, 69] };
const E: Slot = { root: 40, tones: [56, 59, 64] };
const F: Slot = { root: 41, tones: [57, 60, 65] };
const G: Slot = { root: 43, tones: [55, 59, 62] };

const SLOTS: Readonly<Record<'A' | 'B' | 'A2', readonly Slot[]>> = {
  A: [AM, DM, AM, E],
  B: [F, G, AM, E],
  A2: [AM, DM, F, E],
};

const PHRASES: readonly ('A' | 'B' | 'A2')[] = ['A', 'A', 'B', 'A2', 'A', 'B'];

const MELODY_A: readonly SongNote[] = [
  n(69, 0, 1.5),
  n(72, 1.5, 0.5),
  n(76, 2, 1),
  n(72, 3, 1),
  n(74, 4, 1),
  n(72, 5, 1),
  n(69, 6, 2),
  n(65, 8, 1),
  n(69, 9, 1),
  n(74, 10, 1.5),
  n(72, 11.5, 0.5),
  n(69, 12, 2),
  n(65, 14, 2),
  n(69, 16, 1.5),
  n(72, 17.5, 0.5),
  n(76, 18, 1),
  n(79, 19, 1),
  n(77, 20, 1),
  n(76, 21, 1),
  n(72, 22, 2),
  n(71, 24, 1),
  n(68, 25, 1),
  n(64, 26, 2),
  n(68, 28, 1),
  n(71, 29, 1),
  n(76, 30, 2),
];

const MELODY_B: readonly SongNote[] = [
  n(69, 0, 2),
  n(72, 2, 1),
  n(77, 3, 1),
  n(76, 4, 1.5),
  n(74, 5.5, 0.5),
  n(72, 6, 2),
  n(74, 8, 1),
  n(76, 9, 1),
  n(77, 10, 2),
  n(76, 12, 2),
  n(74, 14, 2),
  n(72, 16, 2),
  n(69, 18, 1),
  n(72, 19, 1),
  n(76, 20, 1),
  n(74, 21, 1),
  n(71, 22, 2),
  n(69, 24, 1.5),
  n(68, 25.5, 0.5),
  n(64, 26, 2),
  n(69, 28, 4),
];

const MELODY_A2: readonly SongNote[] = [
  ...MELODY_A.slice(0, -6),
  n(69, 24, 2),
  n(72, 26, 1),
  n(76, 27, 1),
  n(77, 28, 2),
  n(76, 30, 2),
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
      harmony.push(...arp(slot.tones, slotStart, 2 * BPB, 1));
      bass.push(...pump(slot.root, slotStart, 2 * BPB));
    });
  });
  const drums = drumTrack(BARS, BPB, [
    [0, DRUM_KICK],
    [1.5, DRUM_KICK],
    [2, DRUM_KICK],
    [1, DRUM_SNARE],
    [3, DRUM_SNARE],
    [0.5, DRUM_HIHAT],
    [2.5, DRUM_HIHAT],
    [3.5, DRUM_HIHAT],
  ]);
  return { melody, harmony, bass, drums };
}

const { melody, harmony, bass, drums } = build();

export const duneDrift: Song = {
  id: 'dune-drift',
  tempo: TEMPO,
  beatsPerBar: BPB,
  bars: BARS,
  loopStartBar: LOOP_START_BAR,
  channels: [
    { kind: 'pulse', duty: 0.25, gain: 0.3, vibrato: 0.18, notes: melody },
    { kind: 'pulse', duty: 0.125, gain: 0.13, notes: harmony },
    { kind: 'triangle', gain: 0.6, notes: bass },
    { kind: 'noise', gain: 0.48, notes: drums },
  ],
};
