import { describe, expect, it } from 'vitest';
import {
  DRUM_HIHAT,
  DRUM_KICK,
  DRUM_OPEN_HAT,
  DRUM_SNARE,
  type Song,
  loopBeats,
  secondsPerBeat,
  songBeats,
} from '../src/audio/sequencer';
import {
  duneDrift,
  meadowLoop,
  neonSkyway,
  podiumFanfare,
  resultsCalm,
  resultsHappy,
  songForTrack,
  titleTheme,
} from '../src/audio/songs';

/**
 * Song-data validation (PLAN.md §4.8, M10 tests): patterns fit the time
 * signature and song bounds, pitches stay in range, loop points exist and
 * the track songs loop for at least 60 s.
 */

const DRUM_IDS = new Set([DRUM_KICK, DRUM_SNARE, DRUM_HIHAT, DRUM_OPEN_HAT]);
/** Shortest grid the songs use: sixteenth notes. */
const GRID = 0.25;
const MIDI_MIN = 24;
const MIDI_MAX = 96;
const EPSILON = 1e-6;

const TRACK_SONGS: readonly Song[] = [meadowLoop, duneDrift, neonSkyway];
const MENU_SONGS: readonly Song[] = [titleTheme];
const JINGLES: readonly Song[] = [resultsHappy, resultsCalm, podiumFanfare];

function validateSong(song: Song): void {
  const total = songBeats(song);
  expect(total).toBeGreaterThan(0);
  expect(song.tempo).toBeGreaterThan(0);
  expect(song.beatsPerBar).toBeGreaterThan(0);
  expect(song.channels.length).toBeGreaterThan(0);

  for (const channel of song.channels) {
    expect(channel.notes.length).toBeGreaterThan(0);
    for (const note of channel.notes) {
      // Fits the time signature: on the grid, inside the song.
      expect(note.start).toBeGreaterThanOrEqual(0);
      expect(note.start).toBeLessThan(total - EPSILON);
      expect(note.start % GRID).toBeCloseTo(0, 6);
      expect(note.length).toBeGreaterThan(0);
      expect(note.start + note.length).toBeLessThanOrEqual(total + EPSILON);
      // Pitch range.
      if (channel.kind === 'noise') {
        expect(DRUM_IDS.has(note.midi)).toBe(true);
      } else {
        expect(note.midi).toBeGreaterThanOrEqual(MIDI_MIN);
        expect(note.midi).toBeLessThanOrEqual(MIDI_MAX);
      }
    }
  }
}

describe('track songs', () => {
  it.each([...TRACK_SONGS, ...MENU_SONGS].map((song) => [song.id, song] as const))(
    '%s: patterns fit, pitches in range',
    (_id, song) => {
      validateSong(song);
    },
  );

  it.each(TRACK_SONGS.map((song) => [song.id, song] as const))(
    '%s: has a loop point and loops at least 60 s',
    (_id, song) => {
      expect(song.loopStartBar).toBeGreaterThanOrEqual(0);
      expect(song.loopStartBar).toBeLessThan(song.bars);
      const loopSec = loopBeats(song) * secondsPerBeat(song.tempo);
      expect(loopSec).toBeGreaterThanOrEqual(60);
    },
  );

  it('menu theme loops seamlessly', () => {
    expect(titleTheme.loopStartBar).toBeGreaterThanOrEqual(0);
    expect(titleTheme.loopStartBar).toBeLessThan(titleTheme.bars);
    expect(loopBeats(titleTheme)).toBeGreaterThan(0);
  });

  it('uses the classic channel layout: 2 pulses, triangle bass, noise drums', () => {
    for (const song of [...TRACK_SONGS, ...MENU_SONGS, ...JINGLES]) {
      const kinds = song.channels.map((c) => c.kind);
      expect(kinds).toContain('pulse');
      expect(song.channels.filter((c) => c.kind === 'pulse').length).toBe(2);
      expect(kinds).toContain('triangle');
      const noise = song.channels.filter((c) => c.kind === 'noise');
      if (song.id !== 'results-calm') {
        expect(noise.length).toBe(1);
      }
    }
  });

  it('uses distinct pulse duty cycles (12.5/25/50%)', () => {
    const duties = new Set<number>();
    for (const song of [...TRACK_SONGS, ...MENU_SONGS]) {
      for (const channel of song.channels) {
        if (channel.kind === 'pulse') duties.add(channel.duty ?? 0.5);
      }
    }
    expect(dutyInSet(duties, 0.125)).toBe(true);
    expect(dutyInSet(duties, 0.25)).toBe(true);
    expect(dutyInSet(duties, 0.5)).toBe(true);
  });

  it('maps each track id to its own song', () => {
    expect(songForTrack('meadow-loop')).toBe(meadowLoop);
    expect(songForTrack('dune-canyon')).toBe(duneDrift);
    expect(songForTrack('neon-skyway')).toBe(neonSkyway);
    // Unknown ids fall back rather than crash.
    expect(songForTrack('does-not-exist')).toBe(meadowLoop);
  });
});

describe('jingles', () => {
  it.each(JINGLES.map((song) => [song.id, song] as const))(
    '%s: patterns fit, pitches in range',
    (_id, song) => {
      validateSong(song);
    },
  );

  it.each(JINGLES.map((song) => [song.id, song] as const))(
    '%s: plays through once (no loop) in a sensible duration',
    (_id, song) => {
      expect(song.loopStartBar).toBe(song.bars);
      const duration = songBeats(song) * secondsPerBeat(song.tempo);
      expect(duration).toBeGreaterThanOrEqual(2);
      expect(duration).toBeLessThanOrEqual(12);
    },
  );
});

/** Set membership with float tolerance. */
function dutyInSet(set: Set<number>, duty: number): boolean {
  for (const value of set) {
    if (Math.abs(value - duty) < 1e-6) return true;
  }
  return false;
}
