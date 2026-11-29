/**
 * Character + kart selection (PLAN.md M14): the player's last choice on
 * the select screen, persisted to localStorage. Same discipline as
 * audio/settings.ts: every access wrapped in try/catch (blocked storage
 * must never crash the game) and storage is injected so the round-trip
 * is unit-testable in the node environment.
 */

import {
  CHARACTERS,
  KART_BODIES,
  PLAYER_CHARACTER,
  type CharacterDef,
  type KartBodyDef,
} from '../kart/roster';

const STORAGE_KEY = 'wacky-karts:character-select';

/** Minimal storage surface so tests can inject a mock. */
export interface SelectionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The resolved selection: character + kart definitions. */
export interface Selection {
  readonly character: CharacterDef;
  readonly kart: KartBodyDef;
}

/** The default selection: the custom racer in a Classic. */
export function defaultSelection(): Selection {
  return {
    character: PLAYER_CHARACTER,
    kart: KART_BODIES[0]!,
  };
}

/**
 * Parses a persisted selection; unknown character or kart ids (e.g.
 * from a future roster change) fall back to the default individually,
 * corrupted JSON to the whole default.
 */
export function parseSelection(raw: unknown): Selection {
  const defaults = defaultSelection();
  if (typeof raw !== 'object' || raw === null) return defaults;
  const record = raw as Record<string, unknown>;
  const character =
    typeof record.characterId === 'string'
      ? (CHARACTERS.find((c) => c.id === record.characterId) ?? defaults.character)
      : defaults.character;
  const kart =
    typeof record.kartId === 'string'
      ? (KART_BODIES.find((k) => k.id === record.kartId) ?? defaults.kart)
      : defaults.kart;
  return { character, kart };
}

/** Load the persisted selection (defaults when absent or corrupt). */
export function loadSelection(storage: SelectionStorage = window.localStorage): Selection {
  try {
    return parseSelection(JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return defaultSelection();
  }
}

/** Persist the selection (silently skipped when storage is blocked). */
export function saveSelection(
  selection: Selection,
  storage: SelectionStorage = window.localStorage,
): void {
  try {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ characterId: selection.character.id, kartId: selection.kart.id }),
    );
  } catch {
    // Blocked storage: the choice simply does not persist.
  }
}
