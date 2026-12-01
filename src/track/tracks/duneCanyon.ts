import { CONFIG } from '../../config/sim';
import type { AltRouteDef, TrackDef } from '../TrackDef';
import { Spline } from '../spline';

/**
 * Dune Canyon (PLAN.md §4.4, M11): medium. A long sandy-floor straight
 * runs into the climbing carousel and the winding upper switchbacks,
 * through a rock-arch tunnel on the high traverse, then down a two-ramp
 * straight-leg descent back into the wide floor bowl. The bridge-like
 * elevated straights - the traverse outside the tunnel and the descent
 * legs past their ramp landings - run rail-less: leaving the deck is a
 * fall and the M9 rescue (M14). Two alternative
 * routes cut corners: a ramp-over-gap shortcut across the carousel (boost
 * pad feeds a launch ramp onto a narrow rail-less plank over the chasm)
 * and a cliff ledge that forks at the descent and cuts the diagonal over
 * the bowl (narrow, no outer wall - a fall costs the rescue). Sand
 * drifts blow across the winding upper section; tumbleweeds roll over
 * the road (§4.4).
 *
 * Built by a factory: the branches' endpoints are taken from the main
 * spline at their join arc positions, so each branch meets the main road
 * exactly (the SplineTrackQuery constructor enforces the tolerance).
 */

/** Main-loop control points (travel order; point 0 is the start line). */
const MAIN_POINTS = [
  // Start straight (canyon floor, heading east). Point 0 sits east of
  // the bowl exit so the cliff ledge can merge just before the line.
  { x: 60, y: 0, z: -184, width: 18 },
  { x: 112, y: 0, z: -184, width: 18 },
  { x: 209, y: 0.5, z: -182, width: 17 },
  // Climbing carousel: broad banked left-hander up the east wall.
  { x: 278, y: 1.5, z: -166, width: 16, bank: 0.2 },
  { x: 308, y: 3, z: -111, width: 16, bank: 0.25 },
  { x: 302, y: 4.5, z: -43, width: 16, bank: 0.25 },
  { x: 264, y: 5.5, z: 18, width: 15, bank: 0.2 },
  { x: 210, y: 6.2, z: 62, width: 15, bank: 0.15 },
  // Upper switchbacks: winding west along the canyon top. M11 tuning:
  // six zigs (was five) with a deeper swing add length and scrub speed
  // so a good lap lands on the §4.4 ~60 s target.
  { x: 160, y: 6.6, z: 60, width: 14, bank: 0.15 },
  { x: 112, y: 6.9, z: 94, width: 14, bank: -0.15 },
  { x: 64, y: 7.2, z: 60, width: 14, bank: 0.15 },
  { x: 16, y: 7.5, z: 94, width: 14, bank: -0.15 },
  { x: -32, y: 7.8, z: 60, width: 14, bank: 0.15 },
  { x: -80, y: 8, z: 94, width: 14, bank: -0.1 },
  // High traverse; the rock-arch tunnel covers the middle of this leg.
  { x: -160, y: 8.2, z: 105, width: 14 },
  { x: -228, y: 8, z: 83, width: 14 },
  // Turn 1 onto the straight south descent leg. Ramp 1 sits mid-leg:
  // the collinear run gives every kart a straight, walled approach and
  // landing (the containment probes drive these zero-steer).
  { x: -259, y: 7.5, z: 57, width: 15 },
  { x: -267, y: 6.9, z: 20, width: 15 },
  { x: -267, y: 6.3, z: -30, width: 15 },
  { x: -267, y: 5.6, z: -85, width: 15 },
  // Turn 2 onto the descending east leg. Evenly spaced arc, then entry
  // points exactly on the leg line so the whole ramp-2 run is straight.
  { x: -259, y: 5, z: -110, width: 15 },
  { x: -242, y: 4.7, z: -129, width: 15 },
  { x: -222, y: 4.5, z: -135, width: 15 },
  { x: -190, y: 4, z: -148, width: 15 },
  { x: -140, y: 3.3, z: -168, width: 16 },
  // Canyon floor bowl: the wide, safe sweep back to the start straight
  // (the cliff ledge cuts across it - that is the split's tradeoff).
  { x: -85, y: 1.6, z: -198, width: 17 },
  { x: -35, y: 0.4, z: -202, width: 18 },
];

/** Arc position of the XZ point nearest to the main spline. */
function tNear(spline: Spline, x: number, z: number): number {
  return spline.nearest(x, z).t;
}

/** Fork / rejoin anchors of the ramp-over-gap shortcut (XZ, on the main road). */
const GAP_FORK = { x: 161, z: -182 };
const GAP_REJOIN = { x: 187, z: 70 };

/** Fork / rejoin anchors of the cliff ledge (XZ, on the main road). */
const LEDGE_FORK = { x: -266, z: 30 };
const LEDGE_REJOIN = { x: 35, z: -184 };

function build(): TrackDef {
  const spline = new Spline(MAIN_POINTS, CONFIG.track.samplesPerSegment, true);

  // Ramp-over-gap shortcut: cuts the climbing carousel. The boost pad
  // feeds the launch ramp so a boosted kart flies most of the narrow
  // rail-less plank across the chasm; without boost the crossing is a
  // grounded crawl along w5 road with a fall on either side (§4.4).
  const gapFrom = tNear(spline, GAP_FORK.x, GAP_FORK.z);
  const gapTo = tNear(spline, GAP_REJOIN.x, GAP_REJOIN.z);
  const gapFork = spline.getPointAt(gapFrom);
  const gapRejoin = spline.getPointAt(gapTo);
  const gapJump: AltRouteDef = {
    joinFrom: gapFrom,
    joinTo: gapTo,
    points: [
      { x: gapFork.pos.x, y: gapFork.pos.y, z: gapFork.pos.z, width: 9 },
      { x: 203, y: 1.2, z: -134, width: 7 },
      { x: 196, y: 3, z: -59, width: 5 },
      { x: 184, y: 5, z: 16, width: 5 },
      { x: 205, y: 5.8, z: 47, width: 7 },
      { x: gapRejoin.pos.x, y: gapRejoin.pos.y, z: gapRejoin.pos.z, width: 9 },
    ],
    boostPads: [{ t: 0.38 }],
    jumpRamps: [{ t: 0.5 }],
    noWallRanges: [{ from: 0.5, to: 0.76 }],
  };

  // Cliff ledge: forks at the turn-1 exit and cuts the diagonal across
  // the canyon, dropping the ramp descent and most of the floor bowl.
  // Narrow (w8) and rail-less for most of its length - the payoff is the
  // shorter line, the price is the fall rescue (§4.4).
  const ledgeFrom = tNear(spline, LEDGE_FORK.x, LEDGE_FORK.z);
  const ledgeTo = tNear(spline, LEDGE_REJOIN.x, LEDGE_REJOIN.z);
  const ledgeFork = spline.getPointAt(ledgeFrom);
  const ledgeRejoin = spline.getPointAt(ledgeTo);
  const ledge: AltRouteDef = {
    joinFrom: ledgeFrom,
    joinTo: ledgeTo,
    points: [
      { x: ledgeFork.pos.x, y: ledgeFork.pos.y, z: ledgeFork.pos.z, width: 10 },
      { x: -238, y: 6, z: -28, width: 8 },
      { x: -180, y: 4.6, z: -88, width: 8 },
      { x: -120, y: 3.2, z: -138, width: 8 },
      { x: -55, y: 1.8, z: -162, width: 8 },
      { x: ledgeRejoin.pos.x, y: ledgeRejoin.pos.y, z: ledgeRejoin.pos.z, width: 10 },
    ],
    noWallRanges: [{ from: 0.15, to: 0.75 }],
  };

  return {
    id: 'dune-canyon',
    name: 'Dune Canyon',
    difficulty: 'medium',
    laps: 3,
    offroadSpeedFactor: 0.4,
    // Sand runoff blends down to the canyon floor (M9).
    offroadSurface: { kind: 'ground', y: 0 },
    itemBoxRows: [
      { t: tNear(spline, 64, -184), count: 6 },
      { t: tNear(spline, 120, 71), count: 5 },
      // Inside the ledge window on purpose: the risky route skips it.
      { t: tNear(spline, -85, -198), count: 5 },
    ],
    boostPads: [
      // Feeds descent ramp 1 for a long flight down the west wall.
      { t: tNear(spline, -267, 8) },
      // Just past the shortcut merge; rewards both routes.
      { t: tNear(spline, 178, 58) },
    ],
    jumpRamps: [{ t: tNear(spline, -267, -30) }, { t: tNear(spline, -190, -148) }],
    // Open bridge edges (M14 play-test fix): the elevated straights that
    // read as bridges - the high traverse outside the rock tunnel and both
    // descent legs outside the pad/ramp approach-and-landing windows - drop
    // their walls, so leaving the deck is a fall and the M9 rescue. The
    // carousel, switchbacks, tunnel and every ramp run stay walled (the
    // ramp straights keep their designed walled approach and landing).
    noWallRanges: [
      // High traverse, east of the tunnel (last switchback exit -> arch).
      { from: tNear(spline, -84, 95), to: tNear(spline, -126, 102) },
      // High traverse, west of the tunnel -> turn-1 entry.
      { from: tNear(spline, -196, 93), to: tNear(spline, -244, 73) },
      // Descent leg 1: from turn 2 (past every boosted ramp-1 landing, the
      // farthest measured at t+0.028) up to the ramp-2 approach.
      { from: tNear(spline, -267, -85), to: tNear(spline, -208, -141) },
      // Descent leg 2: from the bowl entry (past every boosted ramp-2
      // landing) down to where the road sinks back to the canyon floor.
      { from: tNear(spline, -140, -168), to: tNear(spline, -111, -184) },
    ],
    hazards: [
      // Sand drifts across the winding upper section. All sit outside
      // the branches' join windows: sand zones are main-route arc ranges
      // and would falsely slow branch karts inside a window.
      { kind: 'sand', t: tNear(spline, 64, 75), widthFrac: 0.5 },
      { kind: 'sand', t: tNear(spline, 16, 94), widthFrac: 0.5 },
      { kind: 'sand', t: tNear(spline, -64, 90), widthFrac: 0.5 },
      // Tumbleweeds: the start straight and both switchback crests.
      { kind: 'tumbleweed', t: tNear(spline, 96, -184), phase: 0 },
      { kind: 'tumbleweed', t: tNear(spline, 16, 94), phase: 0.35 },
      { kind: 'tumbleweed', t: tNear(spline, -32, 60), phase: 0.7 },
    ],
    altRoutes: [gapJump, ledge],
    // Rock arch over the high traverse (render look, §4.4).
    tunnels: [{ from: tNear(spline, -128, 103), to: tNear(spline, -193, 94) }],
    points: MAIN_POINTS,
    theme: {
      skyColor: 0xf0c896,
      fogNear: 60,
      // M16 Dune glare fix: was 380 - the FogExp2 density that produced
      // put the whole canyon under a heavy sepia haze; pushing the far
      // plane out thins it while keeping the horizon blend.
      fogFar: 560,
      groundColor: 0xc8a05a,
      roadColor: 0x4a4440,
      curbColorA: 0xe07830,
      curbColorB: 0xf0e0c0,
      wallColor: 0xa0522d,
      accentColor: 0xffd24d,
      night: false,
      heatHaze: true,
    },
    scenery: 'desert',
  };
}

export const duneCanyon: TrackDef = build();
