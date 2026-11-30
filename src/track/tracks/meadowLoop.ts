import { CONFIG } from '../../config/sim';
import type { AltRouteDef, TrackDef } from '../TrackDef';
import { Spline } from '../spline';

/**
 * Meadow Loop (PLAN.md §4.4, M11): easy figure-8. A long start straight
 * runs into a banked sweeper and an S-bend, drops under the bridge at the
 * crossing (pass 1, y=0), climbs the north-west leg to the top lobe and
 * its wide drift hairpin, comes back along the bottom edge into the banked
 * east curl and over the bridge (pass 2, y=7 - the curl also rides over
 * the north-west leg, one bridge complex), then descends into the broad
 * west carousel and back onto the straight. Hay bales line the corners; a
 * grass shortcut chords across the hairpin's inside (x0.5 surface - it
 * only pays with Nitro, §4.4).
 *
 * Built by a factory: the shortcut branch's endpoints are taken from the
 * main spline at its join arc positions, so the branch meets the main road
 * exactly (the SplineTrackQuery constructor enforces the tolerance).
 */

/**
 * M11 tuning: lap-length targets per §4.4 are ~50 s (Meadow) / ~60 s
 * (Dune) / ~70 s (Neon) for a good driver. Meadow ran ~70 s, so the
 * straights and the oversized lobe curves were trimmed (~1849 u down to
 * ~1.3k u) while keeping every signature feature and all corner radii
 * above the drivable limit.
 */

/** Main-loop control points (travel order; point 0 is the start line). */
const MAIN_POINTS = [
  // Start straight (flat) heading east.
  { x: 0, y: 0, z: -102, width: 20 },
  { x: 40, y: 0, z: -102, width: 20 },
  { x: 80, y: 0.3, z: -100, width: 19 },
  // East sweeper north (banked left-hander), flowing into the S-bend
  // crest instead of reversing.
  { x: 118, y: 0.8, z: -80, width: 18, bank: 0.25 },
  { x: 134, y: 1.5, z: -46, width: 18, bank: 0.35 },
  { x: 128, y: 2, z: -8, width: 17, bank: 0.2 },
  { x: 118, y: 2.2, z: 18, width: 16 },
  // S-bend: two-point crest (left), then a right-hand dip down to the
  // crossing. Splitting the crest keeps the radius above the drivable
  // limit at this scale.
  { x: 100, y: 2.4, z: 34, width: 15, bank: -0.15 },
  { x: 78, y: 2.5, z: 34, width: 15, bank: -0.2 },
  { x: 56, y: 2.2, z: 14, width: 15, bank: 0.2 },
  { x: 32, y: 1.6, z: -6, width: 14 },
  // Crossing, pass 1: under the bridge, heading north-west.
  { x: 0, y: 0.8, z: 0, width: 14 },
  // North-west leg, climbing into the top lobe.
  { x: -24, y: 1.2, z: 22, width: 15 },
  { x: -48, y: 2, z: 46, width: 15 },
  { x: -76, y: 2.8, z: 64, width: 15 },
  // Wide drift hairpin (banked left-hander).
  { x: -116, y: 3, z: 74, width: 16, bank: -0.25 },
  { x: -148, y: 3, z: 64, width: 16, bank: -0.3 },
  { x: -166, y: 3, z: 42, width: 17, bank: -0.35 },
  { x: -162, y: 3, z: 13, width: 17, bank: -0.3 },
  { x: -138, y: 2.5, z: -9, width: 16, bank: -0.25 },
  // Hairpin exit; bottom edge of the top lobe, heading east and rising
  // into the east curl (which bridges over the north-west leg).
  { x: -104, y: 2, z: -13, width: 15 },
  { x: -74, y: 2.5, z: -4, width: 15 },
  { x: -52, y: 3.6, z: 9, width: 14 },
  { x: -34, y: 4.8, z: 23, width: 14, bank: 0.25 },
  { x: -18, y: 5.8, z: 42, width: 14, bank: 0.3 },
  // East curl: banked right-hander that swings east, then around and
  // down onto the bridge (pass 2).
  { x: 4, y: 6.4, z: 54, width: 14 },
  { x: 34, y: 6.7, z: 48, width: 14, bank: 0.3 },
  { x: 50, y: 7, z: 26, width: 14, bank: 0.3 },
  { x: 42, y: 7, z: 8, width: 14, bank: 0.2 },
  { x: 20, y: 7, z: 2, width: 14 },
  // Crossing, pass 2: over the bridge, heading south-west.
  { x: 0, y: 7, z: 0, width: 14 },
  // Descend into the west carousel.
  { x: -20, y: 5, z: -24, width: 15 },
  { x: -50, y: 2.5, z: -48, width: 16 },
  { x: -86, y: 1, z: -60, width: 17 },
  { x: -118, y: 0.3, z: -72, width: 18, bank: -0.25 },
  // West carousel: broad left-hander back onto the start straight.
  { x: -142, y: 0, z: -90, width: 18, bank: -0.35 },
  { x: -138, y: 0, z: -116, width: 18, bank: -0.35 },
  { x: -112, y: 0, z: -130, width: 18, bank: -0.25 },
  { x: -80, y: 0, z: -122, width: 18 },
  { x: -50, y: 0, z: -108, width: 19 },
  { x: -24, y: 0, z: -101, width: 19 },
];

/** Arc position of the XZ point nearest to the main spline. */
function tNear(spline: Spline, x: number, z: number): number {
  return spline.nearest(x, z).t;
}

/** Fork / rejoin anchors of the grass shortcut (XZ, on the main road). */
const SHORTCUT_FORK = { x: -96, z: 70 };
const SHORTCUT_REJOIN = { x: -120, z: -10 };

function build(): TrackDef {
  const spline = new Spline(MAIN_POINTS, CONFIG.track.samplesPerSegment, true);
  const joinFrom = tNear(spline, SHORTCUT_FORK.x, SHORTCUT_FORK.z);
  const joinTo = tNear(spline, SHORTCUT_REJOIN.x, SHORTCUT_REJOIN.z);
  const forkP = spline.getPointAt(joinFrom);
  const rejoinP = spline.getPointAt(joinTo);

  // Grass shortcut: a narrow strip chording across the hairpin's inside.
  // The surface factor (x0.5 grass) makes it slower than the racing line
  // unless the kart carries a Nitro boost across it (§4.4).
  const shortcut: AltRouteDef = {
    joinFrom,
    joinTo,
    speedFactor: 0.5,
    points: [
      { x: forkP.pos.x, y: forkP.pos.y, z: forkP.pos.z, width: 11 },
      { x: -140, y: 3, z: 44, width: 10 },
      { x: -136, y: 3, z: 14, width: 10 },
      { x: rejoinP.pos.x, y: rejoinP.pos.y, z: rejoinP.pos.z, width: 11 },
    ],
  };

  return {
    id: 'meadow-loop',
    name: 'Meadow Loop',
    difficulty: 'easy',
    laps: 3,
    offroadSpeedFactor: 0.5,
    // Grass runoff blends down to the meadow floor (M9).
    offroadSurface: { kind: 'ground', y: 0 },
    itemBoxRows: [
      { t: tNear(spline, 40, -102), count: 6 },
      { t: tNear(spline, -96, 70), count: 5 },
      { t: tNear(spline, -104, -13), count: 5 },
    ],
    boostPads: [{ t: tNear(spline, 70, -101) }, { t: tNear(spline, -150, 0) }],
    jumpRamps: [],
    noWallRanges: [],
    hazards: [
      // Hay bales on the sweeper, S-bend, hairpin and carousel insides.
      { kind: 'bale', t: tNear(spline, 134, -44), lateral: 6 },
      { kind: 'bale', t: tNear(spline, 56, 14), lateral: 6 },
      { kind: 'bale', t: tNear(spline, -164, 40), lateral: 6 },
      { kind: 'bale', t: tNear(spline, -160, 12), lateral: 6 },
      { kind: 'bale', t: tNear(spline, -136, -114), lateral: 6 },
    ],
    altRoutes: [shortcut],
    points: MAIN_POINTS,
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
}

export const meadowLoop: TrackDef = build();
