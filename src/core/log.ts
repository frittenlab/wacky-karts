/**
 * Dev-only logging (REVIEW M-4): `console.info` on every state change
 * shipped in the production bundle. Vite replaces `import.meta.env.DEV`
 * with `false` in production builds, so the branch below is constant
 * folded away and calling `log()` there is a no-op.
 */

/** Info-level log; suppressed in production builds. */
export function log(...args: unknown[]): void {
  if (import.meta.env.DEV) console.info(...args);
}
