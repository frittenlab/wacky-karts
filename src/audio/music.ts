/**
 * Chiptune music engine (PLAN.md §4.8, M10) in the style of classic 8-bit
 * consoles: 2 pulse channels (12.5/25/50% duty via custom Fourier
 * coefficients), 1 triangle bass channel and 1 noise drum channel.
 *
 * Timing model ("two clocks"): note times are computed on the
 * AudioContext clock and scheduled ahead by `lookaheadSec`; the per-frame
 * `update()` only decides *which* notes to hand over, so the music cannot
 * drift or stutter with frame-rate hiccups. Loop points, tempo and the
 * final-lap speed-up are pure logic in sequencer.ts.
 */

import { CONFIG } from '../config/sim';
import type { AudioSystem } from './system';
import {
  DRUM_KICK,
  DRUM_OPEN_HAT,
  DRUM_SNARE,
  type ScheduledNote,
  type Song,
  type SongChannel,
  midiToHz,
  notesInWindow,
  reanchoredSongStart,
  secondsPerBeat,
} from './sequencer';
import { pulseCoefficients } from './waveforms';

/** One song currently sounding (a second one may be fading out). */
interface Voice {
  song: Song;
  /** Playback beats already scheduled. */
  cursor: number;
  /** Current seconds per beat (includes the tempo multiplier). */
  spb: number;
  /** AudioContext time of playback beat 0. */
  startTime: number;
  /** Tempo multiplier (final lap: 1.1). */
  multiplier: number;
  /** Per-song output gain (fades in/out on song switches). */
  gain: GainNode;
}

export class Music {
  private voice: Voice | null = null;
  /** Song to start as soon as audio is unlocked (autoplay policy). */
  private pending: Song | null = null;
  /** Duck/mute stage between the voices and the music bus. */
  private duckGain: GainNode | null = null;
  private ducked = false;
  private userMuted = false;
  /** PeriodicWave cache per pulse duty cycle. */
  private readonly waves = new Map<number, PeriodicWave>();

  constructor(private readonly audio: AudioSystem) {}

  get currentSongId(): string | null {
    return this.voice?.song.id ?? this.pending?.id ?? null;
  }

  get tempoMultiplier(): number {
    return this.voice?.multiplier ?? 1;
  }

  get muted(): boolean {
    return this.userMuted;
  }

  /**
   * Starts a song, crossfading from the current one. Before the first
   * user keypress the song is remembered and starts on unlock.
   */
  playSong(song: Song, fadeSec: number = CONFIG.audio.music.fadeSec): void {
    if (this.currentSongId === song.id) return;
    this.pending = song;
    const ctx = this.audio.context;
    const bus = this.audio.music;
    if (!ctx || !bus) return;
    this.startVoice(song, fadeSec);
  }

  /** Fades the music out (screen the spec wants silent). */
  stop(fadeSec: number = CONFIG.audio.music.fadeSec): void {
    this.pending = null;
    const ctx = this.audio.context;
    if (!ctx || !this.voice) return;
    this.fadeOutVoice(this.voice, fadeSec);
    this.voice = null;
  }

  /**
   * Final-lap tempo change (M10): re-anchors the song clock so playback
   * continues seamlessly at the new speed.
   */
  setTempoMultiplier(multiplier: number): void {
    const voice = this.voice;
    if (!voice || voice.multiplier === multiplier) return;
    const newSpb = secondsPerBeat(voice.song.tempo, multiplier);
    voice.startTime = reanchoredSongStart(voice.startTime, voice.cursor, voice.spb, newSpb);
    voice.spb = newSpb;
    voice.multiplier = multiplier;
  }

  /** Countdown ducking (§4.8: the beeps must stand out). */
  setDucked(ducked: boolean): void {
    this.ducked = ducked;
    this.applyDuck();
  }

  /** M-key toggle during a race (§4.8). */
  toggleMuted(): void {
    this.userMuted = !this.userMuted;
    this.applyDuck();
  }

  /** Per-frame scheduler pass: hands due notes to the audio clock. */
  update(): void {
    const ctx = this.audio.context;
    if (!ctx) return;
    if (!this.voice && this.pending) {
      this.startVoice(this.pending);
      this.pending = null;
    }
    const voice = this.voice;
    if (!voice) return;

    const now = ctx.currentTime;
    const targetBeat = (now + CONFIG.audio.music.lookaheadSec - voice.startTime) / voice.spb;
    if (targetBeat <= voice.cursor) return;
    for (const channel of voice.song.channels) {
      for (const event of notesInWindow(voice.song, channel, voice.cursor, targetBeat)) {
        this.playNote(voice, channel, event, now);
      }
    }
    voice.cursor = targetBeat;
  }

  // --- Internals -------------------------------------------------------------

  private startVoice(song: Song, fadeSec: number = CONFIG.audio.music.fadeSec): void {
    const ctx = this.audio.context;
    const bus = this.audio.music;
    if (!ctx || !bus) return;

    if (this.voice) {
      this.fadeOutVoice(this.voice, fadeSec);
      this.voice = null;
    }
    if (!this.duckGain) {
      this.duckGain = ctx.createGain();
      this.duckGain.connect(bus);
      this.applyDuck();
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(1, ctx.currentTime + fadeSec);
    gain.connect(this.duckGain);

    this.voice = {
      song,
      cursor: 0,
      spb: secondsPerBeat(song.tempo),
      // Small delay so the first notes are never scheduled in the past.
      startTime: ctx.currentTime + 0.05,
      multiplier: 1,
      gain,
    };
  }

  private fadeOutVoice(voice: Voice, fadeSec: number): void {
    const ctx = this.audio.context;
    if (!ctx) return;
    voice.gain.gain.cancelScheduledValues(ctx.currentTime);
    voice.gain.gain.setValueAtTime(voice.gain.gain.value, ctx.currentTime);
    voice.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fadeSec);
    // Cleanup only (timing comes from the audio clock, not this timer).
    window.setTimeout(() => voice.gain.disconnect(), (fadeSec + 0.2) * 1000);
  }

  /** Duck x mute x overall music level, applied to the shared stage. */
  private applyDuck(): void {
    const ctx = this.audio.context;
    if (!ctx || !this.duckGain) return;
    const level = this.userMuted
      ? 0
      : CONFIG.audio.music.gain * (this.ducked ? CONFIG.audio.music.duckLevel : 1);
    this.duckGain.gain.setTargetAtTime(level, ctx.currentTime, CONFIG.audio.music.duckFadeSec / 3);
  }

  private playNote(voice: Voice, channel: SongChannel, event: ScheduledNote, now: number): void {
    const ctx = this.audio.context;
    if (!ctx) return;
    const { note } = event;
    // A frame stall longer than the lookahead must not bunch up notes.
    let t0 = voice.startTime + event.playbackBeat * voice.spb;
    if (t0 < now) t0 = now;
    const dur = Math.max(note.length * voice.spb, 0.05);

    if (channel.kind === 'noise') {
      this.playDrum(note.midi, channel.gain, t0);
      return;
    }
    const osc = ctx.createOscillator();
    if (channel.kind === 'pulse') {
      osc.setPeriodicWave(this.waveFor(channel.duty ?? 0.5));
    } else {
      osc.type = 'triangle';
    }
    osc.frequency.value = midiToHz(note.midi);

    const env = CONFIG.audio.music;
    const gain = ctx.createGain();
    const peak = channel.gain;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + env.attackSec);
    gain.gain.setTargetAtTime(peak * env.sustainLevel, t0 + env.attackSec, env.decaySec);
    gain.gain.setTargetAtTime(0, t0 + dur, env.releaseSec / 3);
    osc.connect(gain);
    gain.connect(voice.gain);

    if (channel.vibrato && channel.vibrato > 0) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = env.vibratoHz;
      const depth = ctx.createGain();
      depth.gain.value = channel.vibrato * 100; // semitones -> cents
      lfo.connect(depth);
      depth.connect(osc.detune);
      lfo.start(t0);
      lfo.stop(t0 + dur + env.releaseSec);
    }

    osc.start(t0);
    osc.stop(t0 + dur + env.releaseSec * 2 + 0.05);
  }

  /** NES-style drums from the noise channel (kick/snare/hats). */
  private playDrum(midi: number, level: number, t0: number): void {
    const ctx = this.audio.context;
    const voiceGain = this.voice?.gain;
    if (!ctx || !voiceGain) return;

    if (midi === DRUM_KICK) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(130, t0);
      osc.frequency.exponentialRampToValueAtTime(42, t0 + 0.1);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.95 * level, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.13);
      osc.connect(gain);
      gain.connect(voiceGain);
      osc.start(t0);
      osc.stop(t0 + 0.15);
      return;
    }

    const noise = this.audio.getNoiseBuffer();
    if (!noise) return;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    let decay: number;
    if (midi === DRUM_SNARE) {
      filter.type = 'bandpass';
      filter.frequency.value = 1900;
      filter.Q.value = 0.8;
      decay = 0.12;
      gain.gain.setValueAtTime(0.55 * level, t0);
    } else {
      filter.type = 'highpass';
      filter.frequency.value = 6800;
      decay = midi === DRUM_OPEN_HAT ? 0.2 : 0.04;
      gain.gain.setValueAtTime((midi === DRUM_OPEN_HAT ? 0.3 : 0.25) * level, t0);
    }
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + decay);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(voiceGain);
    src.start(t0);
    src.stop(t0 + decay + 0.02);
  }

  private waveFor(duty: number): PeriodicWave {
    const ctx = this.audio.context;
    if (!ctx) throw new Error('Music.waveFor: no AudioContext');
    let wave = this.waves.get(duty);
    if (!wave) {
      const { real, imag } = pulseCoefficients(duty);
      wave = ctx.createPeriodicWave(real, imag);
      this.waves.set(duty, wave);
    }
    return wave;
  }
}
