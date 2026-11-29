import { describe, expect, it } from 'vitest';
import {
  defaultAudioSettings,
  loadAudioSettings,
  parseAudioSettings,
  saveAudioSettings,
  type SettingsStorage,
} from '../src/audio/settings';
import { CONFIG } from '../src/config';

/**
 * Volume-settings persistence tests (PLAN.md §4.8, M10): save/restore via
 * an injected Storage, with graceful fallbacks for corrupt data.
 */

/** Map-backed localStorage stand-in. */
class MemoryStorage implements SettingsStorage {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** Storage whose setItem always throws (blocked / private mode). */
class ThrowingStorage implements SettingsStorage {
  getItem(): string | null {
    throw new Error('blocked');
  }

  setItem(): void {
    throw new Error('blocked');
  }
}

describe('defaultAudioSettings', () => {
  it('matches the CONFIG defaults', () => {
    expect(defaultAudioSettings()).toEqual({
      master: CONFIG.audio.defaultMasterVolume,
      music: CONFIG.audio.defaultMusicVolume,
      sfx: CONFIG.audio.defaultSfxVolume,
      muted: false,
    });
  });

  it('defaults to music below SFX in the mix', () => {
    const defaults = defaultAudioSettings();
    expect(defaults.music).toBeLessThan(defaults.sfx);
  });
});

describe('parseAudioSettings', () => {
  it('round-trips a full settings object', () => {
    const settings = { master: 0.3, music: 0.9, sfx: 0.1, muted: true };
    expect(parseAudioSettings(settings)).toEqual(settings);
  });

  it('falls back per-field on invalid values', () => {
    const defaults = defaultAudioSettings();
    const parsed = parseAudioSettings({ master: -1, music: 'loud', sfx: 2, muted: 'yes' });
    expect(parsed.master).toBe(0);
    expect(parsed.music).toBe(defaults.music);
    expect(parsed.sfx).toBe(1);
    expect(parsed.muted).toBe(false);
  });

  it('returns defaults for non-objects and null', () => {
    expect(parseAudioSettings(null)).toEqual(defaultAudioSettings());
    expect(parseAudioSettings('oops')).toEqual(defaultAudioSettings());
    expect(parseAudioSettings(42)).toEqual(defaultAudioSettings());
  });
});

describe('save + load round-trip', () => {
  it('restores saved settings', () => {
    const storage = new MemoryStorage();
    const settings = { master: 0.25, music: 0.5, sfx: 0.75, muted: false };
    saveAudioSettings(settings, storage);
    expect(loadAudioSettings(storage)).toEqual(settings);
  });

  it('returns defaults when nothing was saved', () => {
    expect(loadAudioSettings(new MemoryStorage())).toEqual(defaultAudioSettings());
  });

  it('returns defaults on corrupt JSON', () => {
    const storage = new MemoryStorage();
    storage.map.set('wacky-karts:audio-settings', '{not json');
    expect(loadAudioSettings(storage)).toEqual(defaultAudioSettings());
  });

  it('never throws when storage is blocked', () => {
    expect(loadAudioSettings(new ThrowingStorage())).toEqual(defaultAudioSettings());
    expect(() => saveAudioSettings(defaultAudioSettings(), new ThrowingStorage())).not.toThrow();
  });
});
