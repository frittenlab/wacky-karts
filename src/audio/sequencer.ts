/**
 * Pure sequencing logic for the chiptune music engine (PLAN.md §4.8, M10).
 *
 * Songs are data: tempo, per-channel note lists (MIDI pitch, start and
 * length in beats) and a loop point. Everything in this file is pure
 * math on beats and seconds; the WebAudio scheduling lives in music.ts
 * and only consumes these functions, so the sequencer timing is
 * unit-testable (M10 tests: note start times, loop points, final-lap
 * tempo change).
 */

/** One note: MIDI pitch, start and length in beats (song-local). */
export interface SongNote {
  /** MIDI note number; on noise channels a drum id (DRUM_*). */
  midi: number;
  /** Start in beats from the song start. */
  start: number;
  /** Length in beats (> 0). */
  length: number;
}

export type ChannelKind = 'pulse' | 'triangle' | 'noise';

export interface SongChannel {
  kind: ChannelKind;
  /** Duty cycle for pulse channels; ignored otherwise. */
  duty?: number;
  /** Channel volume 0..1. */
  gain: number;
  /** Vibrato depth in semitones (pulse/triangle channels only). */
  vibrato?: number;
  notes: SongNote[];
}

export interface Song {
  id: string;
  /** Tempo in beats per minute. */
  tempo: number;
  /** Beats per bar (time signature). */
  beatsPerBar: number;
  /** Total length in bars. */
  bars: number;
  /** Bar index the loop rewinds to after the song end. */
  loopStartBar: number;
  channels: SongChannel[];
}

/** Drum ids on noise channels (General MIDI percussion convention). */
export const DRUM_KICK = 36;
export const DRUM_SNARE = 38;
export const DRUM_HIHAT = 42;
export const DRUM_OPEN_HAT = 46;

/** Seconds per beat at the given tempo (bpm) and playback multiplier. */
export function secondsPerBeat(tempo: number, multiplier = 1): number {
  return 60 / (tempo * multiplier);
}

/** MIDI note number to frequency (Hz), equal temperament A4 = 440. */
export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Total song length in beats. */
export function songBeats(song: Song): number {
  return song.bars * song.beatsPerBar;
}

/** Beat (song-local) the loop rewinds to. */
export function loopStartBeat(song: Song): number {
  return song.loopStartBar * song.beatsPerBar;
}

/** Length of one loop pass in beats. */
export function loopBeats(song: Song): number {
  return songBeats(song) - loopStartBeat(song);
}

/**
 * Maps a monotonic playback beat to the song beat it sounds as: pass 0
 * plays [0, songBeats), every later pass replays [loopStart, songBeats).
 */
export function songBeatAt(playbackBeat: number, song: Song): number {
  const total = songBeats(song);
  if (playbackBeat < total) return playbackBeat;
  const loop = loopBeats(song);
  if (loop <= 0) return loopStartBeat(song);
  return loopStartBeat(song) + ((playbackBeat - total) % loop);
}

/** A note plus the monotonic playback beat at which it sounds. */
export interface ScheduledNote {
  note: SongNote;
  playbackBeat: number;
}

/**
 * All notes of a channel that *start* inside the playback-beat window
 * [from, to), across loop passes. The scheduler calls this with a
 * monotonically advancing window so every note start is caught exactly
 * once; output is sorted by playback beat.
 */
export function notesInWindow(
  song: Song,
  channel: SongChannel,
  from: number,
  to: number,
): ScheduledNote[] {
  const out: ScheduledNote[] = [];
  if (to <= from) return out;

  // Loop passes overlapping the window: pass 0 is [0, total), pass p >= 1
  // is [total + (p-1)*loop, total + p*loop) sounding as [loopStart, total).
  const total = songBeats(song);
  const loop = loopBeats(song);
  const passes: { from: number; to: number; songFrom: number }[] = [];
  const p0From = Math.max(from, 0);
  const p0To = Math.min(to, total);
  if (p0To > p0From) {
    // Pass 0: playback beat == song beat, so the window's song beat
    // starts at the clamped window start.
    passes.push({ from: p0From, to: p0To, songFrom: p0From });
  }
  if (loop > 0) {
    let passStart = total;
    // A window is far shorter than a loop pass; the cap is a safety net.
    for (let i = 0; i < 64 && passStart < to; i++) {
      const passEnd = passStart + loop;
      const wFrom = Math.max(from, passStart);
      const wTo = Math.min(to, passEnd);
      if (wTo > wFrom) {
        passes.push({
          from: wFrom,
          to: wTo,
          songFrom: loopStartBeat(song) + (wFrom - passStart),
        });
      }
      passStart = passEnd;
    }
  }

  for (const pass of passes) {
    const width = pass.to - pass.from;
    for (const note of channel.notes) {
      const offset = note.start - pass.songFrom;
      if (offset >= 0 && offset < width) {
        out.push({ note, playbackBeat: pass.from + offset });
      }
    }
  }
  out.sort((a, b) => a.playbackBeat - b.playbackBeat);
  return out;
}

/**
 * Song start time after a tempo change at playback beat `cursorBeat`
 * (the final-lap speed-up, M10): notes already scheduled up to the cursor
 * keep their times, later notes continue from the same boundary with the
 * new seconds-per-beat - no jump, no gap.
 */
export function reanchoredSongStart(
  songStartTime: number,
  cursorBeat: number,
  oldSpb: number,
  newSpb: number,
): number {
  const boundaryTime = songStartTime + cursorBeat * oldSpb;
  return boundaryTime - cursorBeat * newSpb;
}
