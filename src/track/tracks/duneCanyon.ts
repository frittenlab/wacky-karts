import type { TrackDef } from '../TrackDef';

/**
 * Dune Canyon (PLAN.md §4.4, M6): medium, narrow sandy canyon with climbs,
 * two jump ramps at the crests and slow sand off-road (x0.4).
 */
export const duneCanyon: TrackDef = {
  id: 'dune-canyon',
  name: 'Dune Canyon',
  difficulty: 'medium',
  laps: 3,
  offroadSpeedFactor: 0.4,
  itemBoxRows: [
    { t: 0.07, count: 5 },
    { t: 0.44, count: 4 },
    { t: 0.76, count: 5 },
  ],
  boostPads: [{ t: 0.58 }],
  jumpRamps: [{ t: 0.33 }, { t: 0.81 }],
  noWallRanges: [],
  points: [
    { x: -15, y: 0, z: -60, width: 13 },
    { x: 30, y: 1, z: -62, width: 13 },
    { x: 66, y: 3, z: -50, width: 12 },
    { x: 82, y: 6, z: -22, width: 12 },
    { x: 76, y: 9, z: 6, width: 12 },
    { x: 56, y: 7, z: 26, width: 12 },
    { x: 24, y: 4, z: 20, width: 12 },
    { x: -4, y: 3, z: 30, width: 12 },
    { x: -42, y: 2, z: 22, width: 13 },
    { x: -68, y: 4, z: -2, width: 13 },
    { x: -78, y: 7, z: -34, width: 13 },
    { x: -56, y: 3, z: -58, width: 13 },
  ],
  theme: {
    skyColor: 0xf0c896,
    fogNear: 60,
    fogFar: 380,
    groundColor: 0xc8a05a,
    roadColor: 0x4a4440,
    curbColorA: 0xe07830,
    curbColorB: 0xf0e0c0,
    wallColor: 0xa0522d,
    accentColor: 0xffd24d,
    night: false,
  },
  scenery: 'desert',
};
