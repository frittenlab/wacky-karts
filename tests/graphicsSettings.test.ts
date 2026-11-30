import { describe, expect, it } from 'vitest';
import {
  defaultGraphicsSettings,
  isGraphicsQuality,
  loadGraphicsSettings,
  parseGraphicsSettings,
  qualityPreset,
  saveGraphicsSettings,
  type GraphicsSettings,
  type GraphicsSettingsStorage,
} from '../src/render/graphicsSettings';
import { CONFIG } from '../src/config';

/**
 * Graphics-quality persistence tests (PLAN.md §7 M15): save/restore via
 * an injected Storage, graceful fallbacks for corrupt data, and the
 * Low/Medium/High preset lookup used by the Renderer.
 */

/** Map-backed localStorage stand-in. */
class MemoryStorage implements GraphicsSettingsStorage {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** Storage whose accessors always throw (blocked / private mode). */
class ThrowingStorage implements GraphicsSettingsStorage {
  getItem(): string | null {
    throw new Error('blocked');
  }

  setItem(): void {
    throw new Error('blocked');
  }
}

describe('defaultGraphicsSettings', () => {
  it('matches the CONFIG default quality', () => {
    expect(defaultGraphicsSettings()).toEqual({
      quality: CONFIG.graphics.defaultQuality,
    });
  });
});

describe('isGraphicsQuality', () => {
  it('accepts every CONFIG preset id', () => {
    for (const id of Object.keys(CONFIG.graphics.presets)) {
      expect(isGraphicsQuality(id)).toBe(true);
    }
  });

  it('rejects unknown and non-string values', () => {
    expect(isGraphicsQuality('ultra')).toBe(false);
    expect(isGraphicsQuality('')).toBe(false);
    expect(isGraphicsQuality(3)).toBe(false);
    expect(isGraphicsQuality(null)).toBe(false);
  });
});

describe('parseGraphicsSettings', () => {
  it('round-trips every valid quality', () => {
    for (const id of Object.keys(CONFIG.graphics.presets)) {
      expect(parseGraphicsSettings({ quality: id })).toEqual({ quality: id });
    }
  });

  it('falls back to the default on an invalid quality', () => {
    const defaults = defaultGraphicsSettings();
    expect(parseGraphicsSettings({ quality: 'ultra' })).toEqual(defaults);
    expect(parseGraphicsSettings({ quality: 2 })).toEqual(defaults);
    expect(parseGraphicsSettings({})).toEqual(defaults);
  });

  it('honours a caller-provided fallback (software GL defaults to Low)', () => {
    expect(parseGraphicsSettings({ quality: 'ultra' }, 'low')).toEqual({ quality: 'low' });
    expect(parseGraphicsSettings(null, 'low')).toEqual({ quality: 'low' });
    // A valid saved value still wins over the fallback.
    expect(parseGraphicsSettings({ quality: 'high' }, 'low')).toEqual({ quality: 'high' });
  });

  it('returns defaults for non-objects and null', () => {
    expect(parseGraphicsSettings(null)).toEqual(defaultGraphicsSettings());
    expect(parseGraphicsSettings('high')).toEqual(defaultGraphicsSettings());
    expect(parseGraphicsSettings(42)).toEqual(defaultGraphicsSettings());
  });
});

describe('qualityPreset', () => {
  it('returns the CONFIG numbers for each quality', () => {
    expect(qualityPreset({ quality: 'low' })).toBe(CONFIG.graphics.presets.low);
    expect(qualityPreset({ quality: 'medium' })).toBe(CONFIG.graphics.presets.medium);
    expect(qualityPreset({ quality: 'high' })).toBe(CONFIG.graphics.presets.high);
  });

  it('orders cost: low <= medium <= high for shadows and particles', () => {
    const { low, medium, high } = CONFIG.graphics.presets;
    expect(low.shadowMapSize).toBeLessThan(medium.shadowMapSize);
    expect(low.particleScale).toBeLessThan(medium.particleScale);
    expect(medium.particleScale).toBe(high.particleScale);
    // Low must drop post-processing entirely (M15 gate).
    expect(low.postFx).toBe(false);
    expect(medium.postFx).toBe(true);
    // SSAO is High-only.
    expect(medium.ssao).toBe(false);
    expect(high.ssao).toBe(true);
  });
});

describe('save + load round-trip', () => {
  it('restores saved settings', () => {
    const storage = new MemoryStorage();
    const settings: GraphicsSettings = { quality: 'high' };
    saveGraphicsSettings(settings, storage);
    expect(loadGraphicsSettings(storage)).toEqual(settings);
  });

  it('returns defaults when nothing was saved', () => {
    expect(loadGraphicsSettings(new MemoryStorage())).toEqual(defaultGraphicsSettings());
  });

  it('returns defaults on corrupt JSON', () => {
    const storage = new MemoryStorage();
    storage.map.set('wacky-karts:graphics-settings', '{not json');
    expect(loadGraphicsSettings(storage)).toEqual(defaultGraphicsSettings());
  });

  it('never throws when storage is blocked', () => {
    expect(loadGraphicsSettings(new ThrowingStorage())).toEqual(defaultGraphicsSettings());
    expect(() =>
      saveGraphicsSettings(defaultGraphicsSettings(), new ThrowingStorage()),
    ).not.toThrow();
  });

  it('uses the caller fallback when nothing was saved', () => {
    expect(loadGraphicsSettings(new MemoryStorage(), 'low')).toEqual({ quality: 'low' });
  });
});
