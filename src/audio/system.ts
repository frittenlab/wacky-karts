/**
 * Shared WebAudio output (M10): one AudioContext, three buses (master,
 * music, sfx) and the volume settings applied to them. Both music.ts and
 * sfx.ts route through this; the context is created lazily on the first
 * user keypress (browser autoplay policy, PLAN.md §4.8).
 */

import type { AudioSettings } from './settings';

export class AudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: AudioSettings;

  constructor(settings: AudioSettings) {
    this.settings = settings;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  get music(): GainNode | null {
    return this.musicBus;
  }

  get sfx(): GainNode | null {
    return this.sfxBus;
  }

  get unlocked(): boolean {
    return this.ctx !== null;
  }

  /**
   * Creates the AudioContext; call from a user-gesture handler. Returns
   * true when audio is (or now will be) live.
   */
  unlock(): boolean {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
      return true;
    }
    const Ctor = window.AudioContext;
    if (!Ctor) return false;
    this.ctx = new Ctor();
    this.masterGain = this.ctx.createGain();
    this.musicBus = this.ctx.createGain();
    this.sfxBus = this.ctx.createGain();
    this.musicBus.connect(this.masterGain);
    this.sfxBus.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);
    this.applySettings();
    return true;
  }

  /** Pause/resume everything with the game (engine, music, SFX). */
  setSuspended(suspended: boolean): void {
    if (!this.ctx) return;
    if (suspended && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    } else if (!suspended && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  /** Applies settings to the buses; safe to call before unlock. */
  applySettings(settings?: AudioSettings): void {
    if (settings) this.settings = settings;
    if (!this.ctx || !this.masterGain || !this.musicBus || !this.sfxBus) return;
    const t = this.ctx.currentTime;
    const master = this.settings.muted ? 0 : this.settings.master;
    this.masterGain.gain.setTargetAtTime(master, t, 0.03);
    this.musicBus.gain.setTargetAtTime(this.settings.music, t, 0.03);
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx, t, 0.03);
  }

  /** Shared 1 s white-noise buffer for drums and SFX (built lazily). */
  getNoiseBuffer(): AudioBuffer | null {
    if (!this.ctx) return null;
    if (!this.noiseBuffer) {
      const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
    }
    return this.noiseBuffer;
  }
}
