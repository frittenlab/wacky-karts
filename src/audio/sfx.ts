import { CONFIG } from '../config/sim';
import type { AudioSystem } from './system';
import { pulseCoefficients } from './waveforms';

/**
 * Chiptune sound effects (PLAN.md §4.8, M10): everything is synthesized at
 * runtime through pulse waves, a filtered engine putter and noise bursts.
 * No audio files, no network. All output routes through the shared
 * AudioSystem SFX bus, so the options-menu volume applies here too.
 *
 * The M10 audit fix: the engine is a 25%-duty pulse through a lowpass with
 * vibrato and tremolo LFOs (pitch and volume are never both constant) and
 * it is hard-off outside races (`setEngineActive(false)`).
 */

/** Wrong-way warning: retrigger interval (s). */
const WRONG_WAY_INTERVAL = 0.8;

export class Sfx {
  /** PeriodicWave cache per pulse duty cycle. */
  private readonly waves = new Map<number, PeriodicWave>();

  // Engine putter: pulse osc -> lowpass -> volume -> tremolo -> sfx bus.
  private engineOsc: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineVol: GainNode | null = null;
  private engineTremoloLfo: OscillatorNode | null = null;
  private engineTremDepth: GainNode | null = null;

  // Drift screech: looping noise -> bandpass -> volume -> tremolo -> sfx bus.
  private driftVol: GainNode | null = null;

  private lastBeep: number | 'GO' | null = null;
  private wrongWayActive = false;
  private lastWrongWayBeep = -Infinity;

  constructor(private readonly audio: AudioSystem) {}

  /** Create the AudioContext; call from a user-gesture handler. */
  unlock(): void {
    if (this.audio.unlock()) this.buildLoops();
  }

  // --- Continuous sounds -----------------------------------------------------

  /**
   * Per-frame engine update. `speedRatio` is |speed| / maxSpeed; pitch,
   * filter, volume and tremolo rate all follow it, with a bump while
   * boosting. Vibrato keeps the pitch moving even at a standstill.
   */
  setEngine(speedRatio: number, boosting: boolean): void {
    const ctx = this.audio.context;
    if (!ctx || !this.engineOsc || !this.engineFilter || !this.engineVol) return;
    const { engineBaseHz, engineRangeHz, engineGain, engineTremoloHzBase, engineTremoloHzRange } =
      CONFIG.audio;
    const t = ctx.currentTime;
    const boostMul = boosting ? 1.12 : 1;
    const hz = (engineBaseHz + speedRatio * engineRangeHz) * boostMul;
    this.engineOsc.frequency.setTargetAtTime(hz, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(
      240 + speedRatio * 760 + (boosting ? 220 : 0),
      t,
      0.08,
    );
    const vol = engineGain * (0.3 + 0.7 * speedRatio) * (boosting ? 1.2 : 1);
    this.engineVol.gain.setTargetAtTime(vol, t, 0.08);
    if (this.engineTremoloLfo && this.engineTremDepth) {
      this.engineTremoloLfo.frequency.setTargetAtTime(
        engineTremoloHzBase + speedRatio * engineTremoloHzRange,
        t,
        0.1,
      );
      this.engineTremDepth.gain.setTargetAtTime(0.22 + 0.16 * speedRatio, t, 0.1);
    }
  }

  /**
   * Engine on/off. Menus call this with false: a hard gain-0, replacing
   * the pre-M10 `setEngine(0, false)` which still left an audible drone
   * (see docs/DECISIONS.md, M10 audit).
   */
  setEngineActive(active: boolean): void {
    const ctx = this.audio.context;
    if (!ctx || !this.engineVol) return;
    this.engineVol.gain.setTargetAtTime(
      active ? CONFIG.audio.engineGain * 0.3 : 0,
      ctx.currentTime,
      0.05,
    );
  }

  /** Per-frame drift-screech update (bandpassed noise with a tremolo). */
  setDrift(active: boolean, level: number): void {
    const ctx = this.audio.context;
    if (!ctx || !this.driftVol) return;
    const vol = active ? 0.04 + level * 0.012 : 0;
    this.driftVol.gain.setTargetAtTime(vol, ctx.currentTime, 0.05);
  }

  /**
   * Wrong-way warning (§4.8): while the player drives the wrong way a
   * two-tone beep retriggers every 0.8 s.
   */
  setWrongWay(active: boolean): void {
    const ctx = this.audio.context;
    if (!ctx) return;
    if (active !== this.wrongWayActive) {
      this.wrongWayActive = active;
      this.lastWrongWayBeep = -Infinity;
    }
    if (active && ctx.currentTime - this.lastWrongWayBeep >= WRONG_WAY_INTERVAL) {
      this.lastWrongWayBeep = ctx.currentTime;
      this.tone(620, 0.12, 0.09, 0, 0.5);
      this.tone(465, 0.14, 0.09, 0.13, 0.5);
    }
  }

  // --- One-shots ---------------------------------------------------------------

  /** Countdown beeps: 3-2-1 low, GO one octave up (called per display change). */
  countdownBeep(display: number | 'GO' | null): void {
    if (display === null || display === this.lastBeep) return;
    this.lastBeep = display;
    const hz = display === 'GO' ? CONFIG.audio.goBeepHz : CONFIG.audio.beepHz;
    const dur = display === 'GO' ? 0.35 : 0.12;
    this.tone(hz, dur, 0.14, 0, 0.5);
  }

  /** Mini-turbo / boost pad / nitro whoosh: rising filtered noise burst. */
  boost(): void {
    const ctx = this.audio.context;
    const noise = this.audio.getNoiseBuffer();
    if (!ctx || !noise) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(400, t);
    filter.frequency.exponentialRampToValueAtTime(3200, t + 0.3);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.22, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.audio.sfx!);
    src.start(t);
    src.stop(t + 0.4);
  }

  /** Item box pickup / item granted blip. */
  item(): void {
    this.tone(660, 0.08, 0.1, 0, 0.25);
    this.tone(990, 0.08, 0.1, 0.07, 0.25);
  }

  /** Item deployed (projectile thrown, slick dropped, shield raised). */
  use(): void {
    this.tone(330, 0.1, 0.1, 0, 0.25);
    this.tone(495, 0.12, 0.08, 0.06, 0.25);
  }

  /** Item used / hit landed: descending narrow pulse. */
  hit(): void {
    this.sweep(300, 90, 0.18, 0.12, 0.125);
    this.tone(180, 0.12, 0.08, 0.05, 0.125);
  }

  /** Lap complete (final lap gets a two-note chime). */
  lap(finalLap: boolean): void {
    this.tone(520, 0.12, 0.12, 0, 0.5, 'triangle');
    if (finalLap) this.tone(780, 0.2, 0.12, 0.12, 0.5, 'triangle');
  }

  /** Falling off the track (§4.4). */
  fall(): void {
    this.sweep(600, 120, 0.5, 0.1, 0.125);
  }

  /** Respawned back on the road (§4.4). */
  respawn(): void {
    this.tone(440, 0.1, 0.1, 0, 0.25);
    this.tone(880, 0.12, 0.1, 0.1, 0.25);
  }

  /** Menu navigation tick. */
  menuTick(): void {
    this.tone(500, 0.04, 0.06, 0, 0.25);
  }

  /** Menu confirm. */
  menuConfirm(): void {
    this.tone(660, 0.07, 0.09, 0, 0.25);
    this.tone(990, 0.1, 0.09, 0.06, 0.25);
  }

  // --- Internals ---------------------------------------------------------------

  /** Builds the engine and drift loop chains (once, after unlock). */
  private buildLoops(): void {
    const ctx = this.audio.context;
    const bus = this.audio.sfx;
    if (!ctx || !bus || this.engineOsc) return;

    // --- Engine putter ---
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.waveFor(0.25));
    osc.frequency.value = CONFIG.audio.engineBaseHz;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 300;
    const vol = ctx.createGain();
    vol.gain.value = 0;
    // Tremolo: LFO modulates the tremolo stage between 1-depth and 1+depth.
    const tremolo = ctx.createGain();
    tremolo.gain.value = 1;
    const tremLfo = ctx.createOscillator();
    tremLfo.frequency.value = CONFIG.audio.engineTremoloHzBase;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0;
    tremLfo.connect(tremDepth);
    tremDepth.connect(tremolo.gain);
    // Vibrato: gentle pitch wobble so the tone never sits perfectly still.
    const vibLfo = ctx.createOscillator();
    vibLfo.frequency.value = 6;
    const vibDepth = ctx.createGain();
    vibDepth.gain.value = 14; // cents
    vibLfo.connect(vibDepth);
    vibDepth.connect(osc.detune);
    osc.connect(filter);
    filter.connect(vol);
    vol.connect(tremolo);
    tremolo.connect(bus);
    osc.start();
    tremLfo.start();
    vibLfo.start();
    this.engineOsc = osc;
    this.engineFilter = filter;
    this.engineVol = vol;
    this.engineTremoloLfo = tremLfo;
    this.engineTremDepth = tremDepth;

    // --- Drift screech ---
    const noise = this.audio.getNoiseBuffer();
    if (!noise) return;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 2200;
    bandpass.Q.value = 1.4;
    const driftVol = ctx.createGain();
    driftVol.gain.value = 0;
    const driftTrem = ctx.createGain();
    driftTrem.gain.value = 1;
    const driftLfo = ctx.createOscillator();
    driftLfo.frequency.value = 13;
    const driftDepth = ctx.createGain();
    driftDepth.gain.value = 0.4;
    driftLfo.connect(driftDepth);
    driftDepth.connect(driftTrem.gain);
    src.connect(bandpass);
    bandpass.connect(driftVol);
    driftVol.connect(driftTrem);
    driftTrem.connect(bus);
    src.start();
    driftLfo.start();
    this.driftVol = driftVol;
  }

  private waveFor(duty: number): PeriodicWave {
    const ctx = this.audio.context;
    if (!ctx) throw new Error('Sfx.waveFor: no AudioContext');
    let wave = this.waves.get(duty);
    if (!wave) {
      const { real, imag } = pulseCoefficients(duty);
      wave = ctx.createPeriodicWave(real, imag);
      this.waves.set(duty, wave);
    }
    return wave;
  }

  /**
   * Chiptune blip: a duty-cycle pulse (or triangle) with a fast decay.
   * `duty` is ignored for triangle tones.
   */
  private tone(
    hz: number,
    duration: number,
    volume: number,
    delay = 0,
    duty = 0.25,
    kind: 'pulse' | 'triangle' = 'pulse',
  ): void {
    const ctx = this.audio.context;
    if (!ctx || !this.audio.sfx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    if (kind === 'triangle') osc.type = 'triangle';
    else osc.setPeriodicWave(this.waveFor(duty));
    osc.frequency.value = hz;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.audio.sfx);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  /** Pitch-sweeping pulse (falls, hits). */
  private sweep(
    fromHz: number,
    toHz: number,
    duration: number,
    volume: number,
    duty = 0.125,
  ): void {
    const ctx = this.audio.context;
    if (!ctx || !this.audio.sfx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.waveFor(duty));
    osc.frequency.setValueAtTime(fromHz, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(toHz, 1), t + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.audio.sfx);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }
}
