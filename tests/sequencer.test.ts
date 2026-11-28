import { describe, expect, it } from 'vitest';
import {
  DRUM_KICK,
  type Song,
  type SongChannel,
  type SongNote,
  loopBeats,
  loopStartBeat,
  midiToHz,
  notesInWindow,
  reanchoredSongStart,
  secondsPerBeat,
  songBeatAt,
  songBeats,
} from '../src/audio/sequencer';
import { pulseCoefficients } from '../src/audio/waveforms';

/**
 * Sequencer timing tests (PLAN.md §4.8, M10): note start times at tempo,
 * loop points and the final-lap tempo change - all pure math, no
 * AudioContext needed.
 */

/** Fixture: 120 bpm, 4/4, 2 bars, loop from bar 1 (beat 4). */
function fixtureSong(notes: SongNote[]): Song {
  const channel: SongChannel = { kind: 'pulse', duty: 0.5, gain: 0.3, notes };
  return {
    id: 'fixture',
    tempo: 120,
    beatsPerBar: 4,
    bars: 2,
    loopStartBar: 1,
    channels: [channel],
  };
}

describe('secondsPerBeat', () => {
  it('is 0.5 s at 120 bpm', () => {
    expect(secondsPerBeat(120)).toBe(0.5);
  });

  it('scales with the final-lap tempo multiplier', () => {
    // 120 bpm * 1.1 -> 132 bpm.
    expect(secondsPerBeat(120, 1.1)).toBeCloseTo(60 / 132, 10);
  });
});

describe('midiToHz', () => {
  it('maps A4 to 440 Hz', () => {
    expect(midiToHz(69)).toBeCloseTo(440, 6);
  });

  it('maps middle C to ~261.63 Hz', () => {
    expect(midiToHz(60)).toBeCloseTo(261.6256, 3);
  });
});

describe('loop math', () => {
  const song = fixtureSong([]);

  it('computes total beats from bars', () => {
    expect(songBeats(song)).toBe(8);
  });

  it('computes the loop start from the loop bar', () => {
    expect(loopStartBeat(song)).toBe(4);
  });

  it('computes the loop length', () => {
    expect(loopBeats(song)).toBe(4);
  });
});

describe('songBeatAt', () => {
  const song = fixtureSong([]);

  it('is the identity before the song end', () => {
    expect(songBeatAt(0, song)).toBe(0);
    expect(songBeatAt(7.5, song)).toBe(7.5);
  });

  it('rewinds to the loop start at the song end', () => {
    expect(songBeatAt(8, song)).toBe(4);
    expect(songBeatAt(9, song)).toBe(5);
    // A full loop pass later it lands on the same beat again.
    expect(songBeatAt(12, song)).toBe(4);
    expect(songBeatAt(13, song)).toBe(5);
  });
});

describe('notesInWindow', () => {
  it('schedules a note at the tempo-derived time', () => {
    const song = fixtureSong([{ midi: 60, start: 1, length: 1 }]);
    const events = notesInWindow(song, song.channels[0]!, 0, 2);
    expect(events).toHaveLength(1);
    expect(events[0]!.playbackBeat).toBe(1);
    // At 120 bpm (0.5 s/beat) song beat 1 sounds 0.5 s after the start.
    const startTime = 10;
    const spb = secondsPerBeat(song.tempo);
    expect(startTime + events[0]!.playbackBeat * spb).toBeCloseTo(10.5, 10);
  });

  it('catches every note start exactly once in a monotonic sweep', () => {
    const song = fixtureSong([
      { midi: 60, start: 0, length: 1 },
      { midi: 62, start: 4.5, length: 1 },
      { midi: 64, start: 7, length: 1 },
    ]);
    const channel = song.channels[0]!;
    const starts: number[] = [];
    // 0.25-beat windows, like a frame-rate-paced scheduler.
    for (let from = 0; from < 20; from += 0.25) {
      for (const event of notesInWindow(song, channel, from, from + 0.25)) {
        starts.push(event.playbackBeat);
      }
    }
    // Intro note once, loop notes repeat every 4 playback beats:
    // beat 4.5/7 in pass 0, 8.5/11 in pass 1, 12.5/15 in pass 2, 16.5/19 in pass 3.
    expect(starts).toEqual([0, 4.5, 7, 8.5, 11, 12.5, 15, 16.5, 19]);
  });

  it('does not replay the intro after the loop point', () => {
    const song = fixtureSong([{ midi: 60, start: 0, length: 1 }]);
    const events = notesInWindow(song, song.channels[0]!, 8, 12);
    expect(events).toHaveLength(0);
  });

  it('returns nothing for an empty window', () => {
    const song = fixtureSong([{ midi: 60, start: 0, length: 1 }]);
    expect(notesInWindow(song, song.channels[0]!, 2, 2)).toHaveLength(0);
  });
});

describe('reanchoredSongStart (final-lap tempo change)', () => {
  it('keeps the boundary time continuous', () => {
    const songStart = 10;
    const cursor = 8;
    const oldSpb = 0.5; // 120 bpm
    const newSpb = secondsPerBeat(120, 1.1);
    const boundaryTime = songStart + cursor * oldSpb; // 14 s

    const newStart = reanchoredSongStart(songStart, cursor, oldSpb, newSpb);
    // The cursor beat still lands exactly on the boundary...
    expect(newStart + cursor * newSpb).toBeCloseTo(boundaryTime, 10);
    // ...and the next beat continues with the new, shorter beat length.
    expect(newStart + (cursor + 1) * newSpb).toBeCloseTo(boundaryTime + newSpb, 10);
  });

  it('is the identity when the tempo does not change', () => {
    expect(reanchoredSongStart(10, 8, 0.5, 0.5)).toBe(10);
  });
});

describe('pulseCoefficients', () => {
  it('gives a 50% duty wave identical to a square (odd harmonics, 4/pi)', () => {
    const { real, imag } = pulseCoefficients(0.5, 8);
    expect(imag.every((v) => v === 0)).toBe(true);
    expect(real[0]).toBe(0);
    // Float32 storage: ~1e-7 relative precision. Cosine-form square:
    // odd harmonics with alternating sign (sin(n pi / 2)).
    expect(real[1]).toBeCloseTo(4 / Math.PI, 5);
    expect(real[2]).toBeCloseTo(0, 5);
    expect(real[3]).toBeCloseTo(-4 / (3 * Math.PI), 5);
    expect(real[5]).toBeCloseTo(4 / (5 * Math.PI), 5);
  });

  it('drops the DC term', () => {
    const { real } = pulseCoefficients(0.25, 16);
    expect(real[0]).toBe(0);
  });
});

describe('drum ids', () => {
  it('are distinct General MIDI percussion ids', () => {
    expect(new Set([DRUM_KICK, 38, 42, 46]).size).toBe(4);
  });
});
