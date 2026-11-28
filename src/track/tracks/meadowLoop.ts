import type { TrackDef } from '../TrackDef';

/**
 * Meadow Loop (PLAN.md §4.4, M6): easy, wide and flowing, gentle elevation,
 * grass off-road and two boost pads on the sweeper exits.
 */
export const meadowLoop: TrackDef = {
  id: 'meadow-loop',
  name: 'Meadow Loop',
  difficulty: 'easy',
  laps: 3,
  offroadSpeedFactor: 0.5,
  itemBoxRows: [
    { t: 0.06, count: 6 },
    { t: 0.42, count: 5 },
    { t: 0.74, count: 5 },
  ],
  boostPads: [{ t: 0.3 }, { t: 0.88 }],
  jumpRamps: [],
  noWallRanges: [],
  // Grass runoff blends down to the meadow floor (M9): the kart's wheels
  // follow the embankment the renderer draws, no more hovering.
  offroadSurface: { kind: 'ground', y: 0 },
  points: [
    { x: -20, y: 0, z: -70, width: 18 },
    { x: 30, y: 0, z: -72, width: 18 },
    { x: 70, y: 1, z: -60, width: 17 },
    { x: 92, y: 2, z: -32, width: 16 },
    { x: 88, y: 3, z: 0, width: 16 },
    { x: 64, y: 3, z: 22, width: 16 },
    { x: 30, y: 2, z: 18, width: 15 },
    { x: 0, y: 1, z: 30, width: 15 },
    { x: -40, y: 0, z: 26, width: 16 },
    { x: -74, y: 0, z: 6, width: 17 },
    { x: -88, y: 0, z: -30, width: 18 },
    { x: -58, y: 0, z: -62, width: 18 },
  ],
  theme: {
    skyColor: 0x8fc3e8,
    fogNear: 90,
    fogFar: 460,
    groundColor: 0x5a8f4a,
    roadColor: 0x3d4148,
    curbColorA: 0xd8402f,
    curbColorB: 0xf0f0f0,
    wallColor: 0x9a5b3c,
    accentColor: 0x4dd8ff,
    night: false,
  },
  scenery: 'forest',
};
