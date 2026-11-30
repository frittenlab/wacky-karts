/**
 * Audio volume settings (PLAN.md §4.8, M10): master / music / SFX sliders
 * plus a mute toggle, persisted to localStorage. All access is wrapped in
 * try/catch like core/bestLaps.ts: private-mode browsers or blocked
 * storage must never crash the game - settings simply do not persist.
 *
 * Storage is injected so the round-trip is unit-testable in the node
 * environment (M10 tests).
 */

import { CONFIG } from '../config/sim';
import { migrateStorageKey } from '../core/storageMigrate';

const STORAGE_KEY = 'wacky-karts:audio-settings';
const KEY_SUFFIX = ':audio-settings';

/** Runs the M13 rename migration once per page load. */
let legacyMigrated = false;

function migrateLegacyKey(): void {
  if (legacyMigrated) return;
  legacyMigrated = true;
  if (typeof window !== 'undefined') {
    migrateStorageKey(STORAGE_KEY, KEY_SUFFIX, window.localStorage);
  }
}

export interface AudioSettings {
  /** Master volume 0..1 (0 = silent). */
  master: number;
  /** Music bus volume 0..1. */
  music: number;
  /** Sound-effects bus volume 0..1. */
  sfx: number;
  /** Hard mute of everything. */
  muted: boolean;
}

/** Minimal storage surface so tests can inject a mock. */
export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultAudioSettings(): AudioSettings {
  return {
    master: CONFIG.audio.defaultMasterVolume,
    music: CONFIG.audio.defaultMusicVolume,
    sfx: CONFIG.audio.defaultSfxVolume,
    muted: false,
  };
}

/** Clamps to 0..1; returns null for anything that is not a finite number. */
function clamp01(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : null;
}

/**
 * Parses persisted settings; every invalid field falls back to its
 * default individually, corrupted JSON to the whole default set.
 */
export function parseAudioSettings(raw: unknown): AudioSettings {
  const defaults = defaultAudioSettings();
  if (typeof raw !== 'object' || raw === null) return defaults;
  const record = raw as Record<string, unknown>;
  return {
    master: clamp01(record.master) ?? defaults.master,
    music: clamp01(record.music) ?? defaults.music,
    sfx: clamp01(record.sfx) ?? defaults.sfx,
    muted: record.muted === true,
  };
}

export function loadAudioSettings(storage: SettingsStorage = window.localStorage): AudioSettings {
  migrateLegacyKey();
  try {
    return parseAudioSettings(JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return defaultAudioSettings();
  }
}

export function saveAudioSettings(
  settings: AudioSettings,
  storage: SettingsStorage = window.localStorage,
): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Blocked storage: settings simply do not persist.
  }
}
