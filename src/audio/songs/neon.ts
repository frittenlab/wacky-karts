/**
 * Neon Skyway theme (M10): fast, futuristic, arpeggio-driven. E minor,
 * steady four-on-the-floor, relentless sixteenth-note arpeggios on the
 * lead pulse. Original composition (PLAN.md §1 rule 1).
 */

import {
  DRUM_HIHAT,
  DRUM_KICK,
  DRUM_OPEN_HAT,
  DRUM_SNARE,
  type Song,
  type SongNote,
} from '../sequencer';
import { arp, drumTrack, n, place, pump } from './build';

const TEMPO = 152;
const BPB = 4;
const BARS = 48;
const LOOP_START_BAR = 8;

interface Slot {
  root: number;
  /** 16th-note arpeggio loop (2+ octaves). */
  arp: readonly number[];
  /** Offbeat stab chord. */
  stab: readonly number[];
}

const EM: Slot = { root: 40, arp: [64, 67, 71, 76, 71, 67], stab: [64, 67, 71] };
const C: Slot = { root: 48, arp: [60, 64, 67, 72, 67, 64], stab: [60, 64, 67] };
const G: Slot = { root: 43, arp: [59, 62, 67, 74, 67, 62], stab: [59, 62, 67] };
const D: Slot = { root: 50, arp: [62, 66, 69, 74, 69, 66], stab: [62, 66, 69] };
const AM: Slot = { root: 45, arp: [57, 60, 64, 69, 64, 60], stab: [57, 60, 64] };
const BM: Slot = { root: 47, arp: [59, 62, 66, 71, 66, 62], stab: [59, 62, 66] };

const SLOTS: Readonly<Record<'A' | 'B' | 'A2', readonly Slot[]>> = {
  A: [EM, C, G, D],
  B: [AM, EM, BM, C],
  A2: [EM, C, AM, BM],
};

const PHRASES: readonly ('A' | 'B' | 'A2')[] = ['A', 'A', 'B', 'A2', 'A', 'B'];

const MELODY_A: readonly SongNote[] = [
  n(76, 0, 1),
  n(79, 1, 1),
  n(83, 2, 1),
  n(79, 3, 1),
  n(78, 4, 1),
  n(76, 5, 1),
  n(72, 6, 2),
  n(74, 8, 1),
  n(76, 9, 1),
  n(79, 10, 1),
  n(76, 11, 1),
  n(74, 12, 1),
  n(71, 13, 1),
  n(69, 14, 2),
  n(76, 16, 1),
  n(79, 17, 1),
  n(84, 18, 1),
  n(83, 19, 1),
  n(79, 20, 1),
  n(76, 21, 1),
  n(74, 22, 2),
  n(72, 24, 1),
  n(76, 25, 1),
  n(79, 26, 1),
  n(83, 27, 1),
  n(81, 28, 2),
  n(79, 30, 2),
];

const MELODY_B: readonly SongNote[] = [
  n(81, 0, 1),
  n(84, 1, 1),
  n(88, 2, 2),
  n(84, 4, 1),
  n(81, 5, 1),
  n(78, 6, 2),
  n(76, 8, 1),
  n(78, 9, 1),
  n(81, 10, 2),
  n(78, 12, 1),
  n(76, 13, 1),
  n(74, 14, 2),
  n(83, 16, 1),
  n(81, 17, 1),
  n(78, 18, 2),
  n(74, 20, 1),
  n(78, 21, 1),
  n(81, 22, 2),
  n(79, 24, 2),
  n(76, 26, 2),
  n(74, 28, 2),
  n(71, 30, 2),
];

const MELODY_A2: readonly SongNote[] = [
  ...MELODY_A.slice(0, -4),
  n(83, 24, 1),
  n(84, 25, 1),
  n(88, 26, 2),
  n(86, 28, 2),
  n(83, 30, 2),
];

const MELODIES: Readonly<Record<'A' | 'B' | 'A2', readonly SongNote[]>> = {
  A: MELODY_A,
  B: MELODY_B,
  A2: MELODY_A2,
};

function build(): {
  melody: SongNote[];
  arpChannel: SongNote[];
  bass: SongNote[];
  drums: SongNote[];
} {
  const melody: SongNote[] = [];
  const arpChannel: SongNote[] = [];
  const bass: SongNote[] = [];
  PHRASES.forEach((phrase, i) => {
    const phraseStart = i * 8 * BPB;
    melody.push(...place(MELODIES[phrase]!, phraseStart));
    SLOTS[phrase]!.forEach((slot, s) => {
      const slotStart = phraseStart + s * 2 * BPB;
      arpChannel.push(...arp(slot.arp, slotStart, 2 * BPB, 0.25));
      bass.push(...pump(slot.root, slotStart, 2 * BPB));
    });
  });
  const drums = drumTrack(BARS, BPB, [
    [0, DRUM_KICK],
    [1, DRUM_KICK],
    [2, DRUM_KICK],
    [3, DRUM_KICK],
    [1, DRUM_SNARE],
    [3, DRUM_SNARE],
    [0.5, DRUM_HIHAT],
    [1.5, DRUM_HIHAT],
    [2.5, DRUM_HIHAT],
    [3.5, DRUM_OPEN_HAT],
  ]);
  return { melody, arpChannel, bass, drums };
}

const { melody, arpChannel, bass, drums } = build();

export const neonSkyway: Song = {
  id: 'neon-skyway',
  tempo: TEMPO,
  beatsPerBar: BPB,
  bars: BARS,
  loopStartBar: LOOP_START_BAR,
  channels: [
    { kind: 'pulse', duty: 0.25, gain: 0.28, vibrato: 0.1, notes: melody },
    { kind: 'pulse', duty: 0.125, gain: 0.11, notes: arpChannel },
    { kind: 'triangle', gain: 0.6, notes: bass },
    { kind: 'noise', gain: 0.5, notes: drums },
  ],
};
