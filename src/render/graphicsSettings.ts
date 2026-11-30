/**
 * Graphics quality setting (PLAN.md §7 M15): Low / Medium / High preset
 * choice, persisted to localStorage. Follows the audio/settings.ts
 * pattern: try/catch around all storage access so private-mode browsers
 * never crash, and an injectable storage surface for unit tests.
 *
 * The preset *numbers* (shadow map size, particle scale, ...) live in
 * CONFIG.graphics.presets; this module only stores which preset is
 * active.
 */

import { CONFIG } from '../config';

const STORAGE_KEY = 'wacky-karts:graphics-settings';

/** Quality preset ids; keys of CONFIG.graphics.presets. */
export type GraphicsQuality = keyof typeof CONFIG.graphics.presets;

const QUALITIES: readonly GraphicsQuality[] = ['low', 'medium', 'high'];

export interface GraphicsSettings {
  quality: GraphicsQuality;
}

/** Minimal storage surface so tests can inject a mock. */
export interface GraphicsSettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultGraphicsSettings(): GraphicsSettings {
  return { quality: CONFIG.graphics.defaultQuality };
}

export function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return typeof value === 'string' && (QUALITIES as string[]).includes(value);
}

/** Parses persisted settings; an invalid quality falls back to the default. */
export function parseGraphicsSettings(
  raw: unknown,
  defaultQuality: GraphicsQuality = CONFIG.graphics.defaultQuality,
): GraphicsSettings {
  if (typeof raw !== 'object' || raw === null) return { quality: defaultQuality };
  const record = raw as Record<string, unknown>;
  return {
    quality: isGraphicsQuality(record.quality) ? record.quality : defaultQuality,
  };
}

export function loadGraphicsSettings(
  storage: GraphicsSettingsStorage = window.localStorage,
  defaultQuality: GraphicsQuality = CONFIG.graphics.defaultQuality,
): GraphicsSettings {
  try {
    return parseGraphicsSettings(
      JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null'),
      defaultQuality,
    );
  } catch {
    return { quality: defaultQuality };
  }
}

export function saveGraphicsSettings(
  settings: GraphicsSettings,
  storage: GraphicsSettingsStorage = window.localStorage,
): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Blocked storage: settings simply do not persist.
  }
}

/** The concrete numbers behind the active preset (from CONFIG). */
export function qualityPreset(settings: GraphicsSettings) {
  return CONFIG.graphics.presets[settings.quality];
}

/** The preset object type handed to render-layer builders. */
export type GraphicsPreset = ReturnType<typeof qualityPreset>;
