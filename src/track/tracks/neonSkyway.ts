import type { TrackDef } from '../TrackDef';

/**
 * Neon Skyway (PLAN.md §4.4, M6): hard, night-time elevated skyway with
 * tight 180-degree hairpins at both ends and long no-wall sections - a kart
 * that leaves the road falls and respawns (x0.5 off-road on the shoulder).
 */
export const neonSkyway: TrackDef = {
  id: 'neon-skyway',
  name: 'Neon Skyway',
  difficulty: 'hard',
  laps: 3,
  offroadSpeedFactor: 0.5,
  itemBoxRows: [
    { t: 0.06, count: 5 },
    { t: 0.4, count: 4 },
    { t: 0.78, count: 5 },
  ],
  boostPads: [{ t: 0.2 }, { t: 0.38 }],
  jumpRamps: [],
  noWallRanges: [{ from: 0.42, to: 0.68 }],
  // Elevated skyway: the shoulder stays at deck level to the wall (M9).
  offroadSurface: { kind: 'deck' },
  points: [
    { x: -8, y: 8, z: -62, width: 12 },
    { x: 34, y: 8, z: -60, width: 12 },
    { x: 60, y: 8, z: -46, width: 11 },
    { x: 66, y: 8, z: -26, width: 11 },
    { x: 50, y: 8, z: -14, width: 11 },
    { x: 18, y: 8, z: -18, width: 12 },
    { x: -8, y: 8, z: -26, width: 11 },
    { x: -36, y: 8, z: -18, width: 11 },
    { x: -58, y: 8, z: -26, width: 11 },
    { x: -64, y: 8, z: -46, width: 11 },
    { x: -44, y: 8, z: -60, width: 12 },
  ],
  theme: {
    skyColor: 0x05060e,
    fogNear: 50,
    fogFar: 320,
    groundColor: 0x0a0c18,
    // M9: brightened from 0x1a1e2c so the road reads against the night sky;
    // emissive curbs and lane markings carry the rest of the contrast.
    roadColor: 0x343e5e,
    curbColorA: 0xff4de0,
    curbColorB: 0x4dd8ff,
    wallColor: 0x22283c,
    accentColor: 0x4dffe0,
    night: true,
  },
  scenery: 'neon',
};
