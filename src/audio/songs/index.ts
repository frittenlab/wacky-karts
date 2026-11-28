/**
 * Song registry (M10): maps game situations to songs. Track ids match the
 * track definitions in track/tracks/.
 */

import type { Song } from '../sequencer';
import { duneDrift } from './dune';
import { meadowLoop } from './meadow';
import { neonSkyway } from './neon';
import { titleTheme } from './title';

export { resultsCalm, resultsHappy, podiumFanfare } from './jingles';
export { titleTheme, meadowLoop, duneDrift, neonSkyway };

/** Music per track id (a missing id falls back to the meadow theme). */
export function songForTrack(trackId: string): Song {
  switch (trackId) {
    case 'dune-canyon':
      return duneDrift;
    case 'neon-skyway':
      return neonSkyway;
    default:
      return meadowLoop;
  }
}
