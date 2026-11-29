/**
 * One-time localStorage key migration for the M13 rename: values saved
 * under a pre-rename key move to the new key, and the old key is removed.
 *
 * The pre-rename slug is deliberately not spelled out anywhere in the
 * repo (the M13 test asserts no old-name string remains): any stored key
 * that ends with the same suffix but is not the new key is treated as
 * legacy. Same-origin storage only ever holds this game's keys, so the
 * suffix identifies them unambiguously.
 *
 * All access is wrapped (PLAN.md §4.7): private-mode browsers or blocked
 * storage must never crash the game - there is simply nothing to
 * migrate.
 */

/** Move the value under any legacy `*<suffix>` key to `newKey`, once. */
export function migrateStorageKey(newKey: string, suffix: string, store: Storage): void {
  try {
    const current = store.getItem(newKey);
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key === null || key === newKey || !key.endsWith(suffix)) continue;
      // First legacy key wins; the new key, once written, is authoritative.
      if (current === null) {
        const value = store.getItem(key);
        if (value !== null) store.setItem(newKey, value);
      }
      store.removeItem(key);
    }
  } catch {
    // Storage unusable or blocked: nothing to migrate.
  }
}
