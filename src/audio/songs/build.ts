/**
 * Small data builders for the song files (M10): every helper returns plain
 * `SongNote` arrays so the songs stay declarative and the validation test
 * can check the raw data.
 */

import type { SongNote } from '../sequencer';

/** One note: pitch, start beat, length in beats. */
export const n = (midi: number, start: number, length = 1): SongNote => ({
  midi,
  start,
  length,
});

/** Places a fragment at `startBeat` (local beats), optionally transposed. */
export function place(fragment: readonly SongNote[], startBeat: number, transpose = 0): SongNote[] {
  return fragment.map((note) => n(note.midi + transpose, note.start + startBeat, note.length));
}

/**
 * Cyclic arpeggio over `beats`: one note every `step` beats (0.5 = eighth
 * notes, 0.25 = sixteenths), each note `step * 0.9` long.
 */
export function arp(
  pitches: readonly number[],
  start: number,
  beats: number,
  step = 0.5,
): SongNote[] {
  const out: SongNote[] = [];
  const count = Math.floor(beats / step + 1e-6);
  for (let i = 0; i < count; i++) {
    out.push(n(pitches[i % pitches.length]!, start + i * step, step * 0.9));
  }
  return out;
}

/**
 * Offbeat chord stabs over `beats`: one note every `step` beats, landing
 * on the "and" (start + step/2), short.
 */
export function stabs(
  pitches: readonly number[],
  start: number,
  beats: number,
  step = 1,
): SongNote[] {
  const out: SongNote[] = [];
  const count = Math.floor(beats / step + 1e-6);
  for (let i = 0; i < count; i++) {
    out.push(n(pitches[i % pitches.length]!, start + (i + 0.5) * step, step * 0.45));
  }
  return out;
}

/** Oom-pah bass: root on the downbeats, fifth in between, quarter notes. */
export function oompah(root: number, start: number, beats: number): SongNote[] {
  const out: SongNote[] = [];
  for (let b = 0; b < beats; b++) {
    out.push(n(b % 2 === 0 ? root : root + 7, start + b, 0.9));
  }
  return out;
}

/** Driving eighth-note bass: root and octave alternating. */
export function pump(root: number, start: number, beats: number): SongNote[] {
  const out: SongNote[] = [];
  const steps = Math.floor(beats / 0.5 + 1e-6);
  for (let i = 0; i < steps; i++) {
    out.push(n(i % 2 === 0 ? root : root + 12, start + i * 0.5, 0.45));
  }
  return out;
}

/**
 * Drum track: `hits` lists [beatInBar, drumId] pairs, repeated every bar
 * for `bars` bars.
 */
export function drumTrack(
  bars: number,
  barBeats: number,
  hits: readonly (readonly [number, number])[],
): SongNote[] {
  const out: SongNote[] = [];
  for (let bar = 0; bar < bars; bar++) {
    for (const [beat, midi] of hits) {
      out.push(n(midi, bar * barBeats + beat, 0.2));
    }
  }
  return out;
}
