import { CONFIG } from '../config';

/**
 * WebAudio sound effects (PLAN.md §4.8): everything is synthesized at
 * runtime - engine loop, drift noise, boost whoosh, item blips and the
 * countdown beeps. No audio files, no network.
 *
 * The AudioContext is created lazily on the first keypress (browser
 * autoplay policy); until then every call is a no-op.
 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  // Engine loop: detuned saw + square through a lowpass.
  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;

  // Drift: looping noise through a bandpass.
  private driftSource: AudioBufferSourceNode | null = null;
  private driftGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private lastBeep: number | 'GO' | null = null;

  /** Create the AudioContext; call from a user-gesture handler. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = CONFIG.audio.masterGain;
    this.master.connect(this.ctx.destination);

    // --- Engine loop ---
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 900;
    this.engineGain.connect(this.engineFilter);
    this.engineFilter.connect(this.master);
    this.engineOscA = this.ctx.createOscillator();
    this.engineOscA.type = 'sawtooth';
    this.engineOscB = this.ctx.createOscillator();
    this.engineOscB.type = 'square';
    this.engineOscB.detune.value = 12;
    this.engineOscA.connect(this.engineGain);
    this.engineOscB.connect(this.engineGain);
    this.engineOscA.start();
    this.engineOscB.start();

    // --- Drift noise loop ---
    this.noiseBuffer = this.makeNoise(this.ctx);
    this.driftGain = this.ctx.createGain();
    this.driftGain.gain.value = 0;
    const bandpass = this.ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 2400;
    bandpass.Q.value = 1.2;
    this.driftSource = this.ctx.createBufferSource();
    this.driftSource.buffer = this.noiseBuffer;
    this.driftSource.loop = true;
    this.driftSource.connect(this.driftGain);
    this.driftGain.connect(bandpass);
    bandpass.connect(this.master);
    this.driftSource.start();
  }

  /** Pause/resume with the game (silences the engine loop). */
  setSuspended(suspended: boolean): void {
    if (!this.ctx) return;
    if (suspended && this.ctx.state === 'running') void this.ctx.suspend();
    else if (!suspended && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /**
   * Per-frame engine update. `speedRatio` is |speed| / maxSpeed; the pitch
   * and volume rise with it, with a bump while boosting.
   */
  setEngine(speedRatio: number, boosting: boolean): void {
    if (!this.ctx || !this.engineOscA || !this.engineOscB || !this.engineGain) return;
    const { engineBaseHz, engineRangeHz, engineGain: gainCfg } = CONFIG.audio;
    const t = this.ctx.currentTime;
    const boostMul = boosting ? 1.15 : 1;
    const hz = (engineBaseHz + speedRatio * engineRangeHz) * boostMul;
    this.engineOscA.frequency.setTargetAtTime(hz, t, 0.05);
    this.engineOscB.frequency.setTargetAtTime(hz * 1.5, t, 0.05);
    const vol = gainCfg * (0.35 + 0.65 * speedRatio);
    this.engineGain.gain.setTargetAtTime(vol, t, 0.08);
  }

  /** Per-frame drift-screech update. */
  setDrift(active: boolean, level: number): void {
    if (!this.ctx || !this.driftGain) return;
    const vol = active ? 0.045 + level * 0.015 : 0;
    this.driftGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.05);
  }

  /** Countdown beeps: 3-2-1 low, GO one octave up (called per display change). */
  countdownBeep(display: number | 'GO' | null): void {
    if (display === null || display === this.lastBeep) return;
    this.lastBeep = display;
    const hz = display === 'GO' ? CONFIG.audio.goBeepHz : CONFIG.audio.beepHz;
    const dur = display === 'GO' ? 0.35 : 0.12;
    this.tone(hz, dur, 'square', 0.12);
  }

  /** Mini-turbo / boost pad / nitro whoosh. */
  boost(): void {
    if (!this.ctx || !this.noiseBuffer || !this.master) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(400, t);
    filter.frequency.exponentialRampToValueAtTime(3200, t + 0.3);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.22, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(t);
    src.stop(t + 0.4);
  }

  /** Item box pickup / item granted blip. */
  item(): void {
    this.tone(660, 0.08, 'square', 0.1);
    this.tone(990, 0.08, 'square', 0.1, 0.07);
  }

  /** Item deployed (projectile thrown, slick dropped, shield raised). */
  use(): void {
    this.tone(330, 0.1, 'square', 0.1);
    this.tone(495, 0.12, 'square', 0.08, 0.06);
  }

  /** Item used / hit landed. */
  hit(): void {
    this.tone(220, 0.15, 'sawtooth', 0.12);
    this.tone(140, 0.2, 'sawtooth', 0.1, 0.05);
  }

  /** Lap complete (final lap gets a two-note chime). */
  lap(finalLap: boolean): void {
    this.tone(520, 0.12, 'triangle', 0.12);
    if (finalLap) this.tone(780, 0.2, 'triangle', 0.12, 0.12);
  }

  /** Race finish: little fanfare. */
  finish(): void {
    const notes = [523, 659, 784, 1047];
    notes.forEach((hz, i) => this.tone(hz, 0.18, 'triangle', 0.12, i * 0.12));
  }

  /** Falling off the track (§4.4). */
  fall(): void {
    this.sweep(600, 120, 0.5, 'sawtooth', 0.1);
  }

  /** Respawned back on the road (§4.4). */
  respawn(): void {
    this.tone(440, 0.1, 'square', 0.1);
    this.tone(880, 0.12, 'square', 0.1, 0.1);
  }

  /** Menu navigation tick. */
  menuTick(): void {
    this.tone(500, 0.04, 'square', 0.06);
  }

  /** Menu confirm. */
  menuConfirm(): void {
    this.tone(660, 0.07, 'square', 0.09);
    this.tone(990, 0.1, 'square', 0.09, 0.06);
  }

  private makeNoise(ctx: AudioContext): AudioBuffer {
    const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  private tone(
    hz: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
  ): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = hz;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  private sweep(
    fromHz: number,
    toHz: number,
    duration: number,
    type: OscillatorType,
    volume: number,
  ): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(fromHz, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(toHz, 1), t + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }
}
