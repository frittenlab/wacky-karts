import { env } from 'node:process';

/**
 * Per-test wall-clock guard for the headless simulation suites.
 *
 * The local values are tuned on a developer machine. GitHub's runners are
 * slower per core and run the simulation files in parallel on fewer cores,
 * so on CI every guard is multiplied by CI_FACTOR (v1.0.0: the Neon Skyway
 * M12 test exceeded its 600 s guard there). The CI job's own
 * `timeout-minutes` still bounds a genuine hang.
 */
export const CI_FACTOR = 3;

export function simTimeout(localMs: number): number {
  return env['CI'] ? localMs * CI_FACTOR : localMs;
}
