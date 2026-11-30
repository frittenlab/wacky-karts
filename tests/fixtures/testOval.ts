import type { TrackDef } from '../../src/track/TrackDef';

/**
 * M2 test track: a flat, wide oval with gentle curves - used while the
 * driving model was developed. Replaced by the three real tracks in M6
 * and moved to the test fixtures in M17 (M-21): a pure test fixture,
 * not shipped with the game.
 */
export const testOval: TrackDef = {
  id: 'test-oval',
  name: 'Test Oval',
  difficulty: 'easy',
  laps: 3,
  offroadSpeedFactor: 0.5,
  itemBoxRows: [
    { t: 0.04, count: 6 },
    { t: 0.4, count: 4 },
    { t: 0.72, count: 5 },
  ],
  boostPads: [],
  jumpRamps: [],
  noWallRanges: [],
  points: [
    { x: 100, y: 0, z: 0, width: 15 },
    { x: 92, y: 0, z: 46, width: 15 },
    { x: 71, y: 0, z: 71, width: 14 },
    { x: 46, y: 0, z: 92, width: 14 },
    { x: 0, y: 0, z: 100, width: 14 },
    { x: -46, y: 0, z: 92, width: 14 },
    { x: -71, y: 0, z: 71, width: 14 },
    { x: -92, y: 0, z: 46, width: 14 },
    { x: -100, y: 0, z: 0, width: 15 },
    { x: -92, y: 0, z: -46, width: 15 },
    { x: -71, y: 0, z: -71, width: 14 },
    { x: -46, y: 0, z: -92, width: 14 },
    { x: 0, y: 0, z: -100, width: 14 },
    { x: 46, y: 0, z: -92, width: 14 },
    { x: 71, y: 0, z: -71, width: 14 },
    { x: 92, y: 0, z: -46, width: 15 },
  ],
  theme: {
    skyColor: 0x8fc3e8,
    fogNear: 70,
    fogFar: 420,
    groundColor: 0x5a8f4a,
    roadColor: 0x3d4148,
    curbColorA: 0xd8402f,
    curbColorB: 0xf0f0f0,
    wallColor: 0x9a5b3c,
    accentColor: 0x4dd8ff,
    night: false,
  },
};
