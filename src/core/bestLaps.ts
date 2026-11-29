/**
 * Best-lap records per track in localStorage (PLAN.md §4.7, M6). All access
 * is wrapped: private-mode browsers or blocked storage must never crash the
 * game - records simply do not persist.
 */

import { migrateStorageKey } from './storageMigrate';

const STORAGE_KEY = 'wacky-karts:best-laps';
const KEY_SUFFIX = ':best-laps';

/** Runs the M13 rename migration once per page load. */
let legacyMigrated = false;

function migrateLegacyKey(): void {
  if (legacyMigrated) return;
  legacyMigrated = true;
  if (typeof window !== 'undefined') {
    migrateStorageKey(STORAGE_KEY, KEY_SUFFIX, window.localStorage);
  }
}

/** Best lap time in seconds per track id; empty when storage is unusable. */
export function loadBestLaps(): Record<string, number> {
  migrateLegacyKey();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Record a lap time. Returns true when it is a new best for the track
 * (or the first one ever recorded).
 */
export function saveBestLap(trackId: string, lapSec: number): boolean {
  migrateLegacyKey();
  if (!Number.isFinite(lapSec) || lapSec <= 0) return false;
  try {
    const all = loadBestLaps();
    const previous = all[trackId];
    if (previous !== undefined && previous <= lapSec) return false;
    all[trackId] = lapSec;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

/** Best lap for one track, or null when none is recorded. */
export function bestLapOf(trackId: string): number | null {
  return loadBestLaps()[trackId] ?? null;
}
