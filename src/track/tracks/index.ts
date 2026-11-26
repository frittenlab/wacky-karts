import type { TrackDef } from '../TrackDef';
import { meadowLoop } from './meadowLoop';
import { duneCanyon } from './duneCanyon';
import { neonSkyway } from './neonSkyway';

/** The selectable tracks, in Grand-Prix order (PLAN.md §4.4, §4.7). */
export const TRACKS: readonly TrackDef[] = [meadowLoop, duneCanyon, neonSkyway];

export function trackById(id: string): TrackDef {
  const track = TRACKS.find((t) => t.id === id);
  if (!track) throw new Error(`Unknown track id: ${id}`);
  return track;
}
