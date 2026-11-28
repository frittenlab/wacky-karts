/**
 * Title / menu theme (M10): catchy, mid-tempo, C major over the classic
 * I-V-vi-IV progression. Loops seamlessly from bar 8 (skipping the intro
 * phrase on repeats). Original composition (PLAN.md §1 rule 1).
 */

import { DRUM_HIHAT, DRUM_KICK, DRUM_SNARE, type Song, type SongNote } from '../sequencer';
import { arp, drumTrack, n, oompah, place } from './build';

const TEMPO = 112;
const BPB = 4;
const BARS = 32;
const LOOP_START_BAR = 8;

/** One chord slot: bass root + arpeggio tones. */
interface Slot {
  root: number;
  tones: readonly number[];
}

const C: Slot = { root: 48, tones: [60, 64, 67, 72] };
const G: Slot = { root: 43, tones: [59, 62, 67, 71] };
const AM: Slot = { root: 45, tones: [57, 60, 64, 69] };
const F: Slot = { root: 41, tones: [57, 60, 65, 69] };

const SLOTS: Readonly<Record<'A' | 'B' | 'A2', readonly Slot[]>> = {
  A: [C, G, AM, F],
  B: [AM, F, C, G],
  A2: [C, G, AM, F],
};

/** Phrase layout: intro A, then the loop body A B A2. */
const PHRASES: readonly ('A' | 'B' | 'A2')[] = ['A', 'A', 'B', 'A2'];

const MELODY_A: readonly SongNote[] = [
  n(67, 0, 1),
  n(72, 1, 1),
  n(76, 2, 2),
  n(79, 4, 2),
  n(76, 6, 1),
  n(72, 7, 1),
  n(74, 8, 1),
  n(71, 9, 1),
  n(74, 10, 2),
  n(79, 12, 2),
  n(74, 14, 2),
  n(72, 16, 1),
  n(76, 17, 1),
  n(81, 18, 2),
  n(79, 20, 1),
  n(76, 21, 1),
  n(74, 22, 2),
  n(72, 24, 2),
  n(69, 26, 2),
  n(69, 28, 1),
  n(67, 29, 1),
  n(67, 30, 2),
];

const MELODY_B: readonly SongNote[] = [
  n(69, 0, 1),
  n(72, 1, 1),
  n(76, 2, 2),
  n(81, 4, 2),
  n(79, 6, 2),
  n(77, 8, 2),
  n(76, 10, 2),
  n(72, 12, 2),
  n(69, 14, 2),
  n(79, 16, 1),
  n(76, 17, 1),
  n(72, 18, 2),
  n(76, 20, 2),
  n(79, 22, 2),
  n(74, 24, 2),
  n(71, 26, 2),
  n(67, 28, 2),
  n(71, 30, 2),
];

/** A with a rising ending that leads back into the loop. */
const MELODY_A2: readonly SongNote[] = [
  ...MELODY_A.slice(0, -4),
  n(72, 24, 2),
  n(69, 26, 2),
  n(72, 28, 2),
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
      harmony.push(...arp(slot.tones, slotStart, 2 * BPB));
      bass.push(...oompah(slot.root, slotStart, 2 * BPB));
    });
  });
  const drums = drumTrack(BARS, BPB, [
    [0, DRUM_KICK],
    [2, DRUM_KICK],
    [1, DRUM_SNARE],
    [3, DRUM_SNARE],
    [0.5, DRUM_HIHAT],
    [1.5, DRUM_HIHAT],
    [2.5, DRUM_HIHAT],
    [3.5, DRUM_HIHAT],
  ]);
  return { melody, harmony, bass, drums };
}

const { melody, harmony, bass, drums } = build();

export const titleTheme: Song = {
  id: 'title',
  tempo: TEMPO,
  beatsPerBar: BPB,
  bars: BARS,
  loopStartBar: LOOP_START_BAR,
  channels: [
    { kind: 'pulse', duty: 0.5, gain: 0.3, vibrato: 0.12, notes: melody },
    { kind: 'pulse', duty: 0.25, gain: 0.14, notes: harmony },
    { kind: 'triangle', gain: 0.55, notes: bass },
    { kind: 'noise', gain: 0.42, notes: drums },
  ],
};
