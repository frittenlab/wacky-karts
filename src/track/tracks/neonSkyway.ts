import { CONFIG } from '../../config';
import type { TrackDef } from '../TrackDef';
import { Spline } from '../spline';

/**
 * Neon Skyway (PLAN.md §4.4, M11): hard, night-time elevated skyway - the
 * longest and most technical circuit. An opening chicane runs into the
 * rail-less east leg (no walls for its full length: a fall costs the
 * rescue, §4.4), up to the tight hairpin complex over the top and the
 * west leg into a 270-degree banked spiral climb to the high deck. From
 * there a dead-straight fast drop launches over an open gap (boost pad
 * feeds the ramp), into the long, slightly banked final curve back onto
 * the start straight. Timed laser gates sweep the straights (§4.4).
 *
 * Built by a factory: hazard, pad, ramp and no-wall anchors are placed by
 * on-road XZ position (tNear) instead of hand-computed arc positions.
 *
 * Catmull-Rom discipline (M9/M11 lesson): a 12u hairpin arc chord next to
 * a 30-55u straight gap makes the end tangents longer than the segment
 * itself, and the cubic loops into a sub-2u radius kink. Every arc entry
 * and exit therefore tapers its neighbouring straight points down to
 * comparable spacing.
 */

/** Main-loop control points (travel order; point 0 is the start line). */
const MAIN_POINTS = [
  // Start straight (southern deck, heading east). Point 0 is the start
  // line; the final curve's closing straight joins from the west.
  { x: 0, y: 6, z: -200, width: 14 },
  { x: 110, y: 6, z: -200, width: 14 },
  // Opening chicane (gentle amplitude: keeps the corner radius above
  // the drivable limit while still forcing a line change).
  { x: 140, y: 6.1, z: -194, width: 13 },
  { x: 188, y: 6.2, z: -204, width: 13 },
  // South-east corner onto the east leg.
  { x: 221, y: 6.3, z: -199, width: 13 },
  { x: 243, y: 6.4, z: -187, width: 12 },
  { x: 257, y: 6.5, z: -163, width: 12 },
  // East leg: climbing chicane complex, rail-less for its whole length
  // (the first no-wall range; falling off costs the rescue, §4.4).
  { x: 259, y: 6.6, z: -125, width: 12 },
  { x: 251, y: 6.8, z: -90, width: 12 },
  { x: 259, y: 7, z: -55, width: 12 },
  { x: 253, y: 7.2, z: -20, width: 12 },
  { x: 259, y: 7.4, z: 15, width: 12 },
  { x: 259, y: 7.6, z: 50, width: 12 },
  { x: 259, y: 7.7, z: 77, width: 12 },
  // North-east corner onto the top run (broad quarter-arc, matching the
  // original shape: a compressed corner here kinks below the drivable
  // radius).
  { x: 241, y: 7.8, z: 102, width: 12 },
  { x: 223, y: 8, z: 113, width: 12 },
  // In-leg to the first hairpin, spacing tapering into the arc chords.
  { x: 178, y: 8.1, z: 113, width: 13 },
  { x: 142, y: 8.15, z: 113, width: 13 },
  { x: 120, y: 8.2, z: 113, width: 13 },
  { x: 107, y: 8.22, z: 113, width: 12 },
  // Hairpin A: tight banked 180 right, folding back over the in-leg.
  // Control points every 30 degrees on a circle of radius 16 around
  // (95, 129): the finer steps keep the spline close to the circle, and
  // the neighbouring straight points taper down to the 8u arc chords.
  { x: 95, y: 8.25, z: 113, width: 12 },
  { x: 87, y: 8.28, z: 115.1, width: 11 },
  { x: 81.1, y: 8.31, z: 121, width: 11 },
  { x: 79, y: 8.35, z: 129, width: 11, bank: 0.2 },
  { x: 81.1, y: 8.38, z: 137, width: 11 },
  { x: 87, y: 8.41, z: 142.9, width: 11 },
  { x: 95, y: 8.45, z: 145, width: 12 },
  // Short link east between the hairpins, tapering out of A and into B.
  { x: 107, y: 8.48, z: 145, width: 12 },
  { x: 120, y: 8.5, z: 145, width: 12 },
  { x: 132, y: 8.5, z: 145, width: 12 },
  { x: 144, y: 8.5, z: 145, width: 12 },
  { x: 156, y: 8.5, z: 145, width: 12 },
  // Hairpin B: tight banked 180 left, stacked over the link. Control
  // points every 30 degrees on a circle of radius 16 around (170, 161).
  { x: 170, y: 8.5, z: 145, width: 12 },
  { x: 178, y: 8.5, z: 147.1, width: 11 },
  { x: 183.9, y: 8.5, z: 153, width: 11 },
  { x: 186, y: 8.5, z: 161, width: 11, bank: 0.2 },
  { x: 183.9, y: 8.5, z: 169, width: 11 },
  { x: 178, y: 8.5, z: 174.9, width: 11 },
  { x: 170, y: 8.5, z: 177, width: 12 },
  // Out-leg west to the north-west corner, tapering out of the arc.
  { x: 158, y: 8.45, z: 177, width: 13 },
  { x: 146, y: 8.42, z: 177, width: 13 },
  { x: 132, y: 8.4, z: 177, width: 13 },
  { x: 114, y: 8.38, z: 177, width: 13 },
  { x: 90, y: 8.35, z: 177, width: 13 },
  { x: 55, y: 8.3, z: 177, width: 13 },
  { x: 20, y: 8.3, z: 177, width: 13 },
  { x: -10, y: 8.3, z: 177, width: 13 },
  { x: -35, y: 8.3, z: 177, width: 13 },
  // North-west corner onto the west leg.
  { x: -60, y: 8.3, z: 166, width: 12 },
  { x: -71, y: 8.3, z: 141, width: 12 },
  // West leg, drifting south into the spiral.
  { x: -80, y: 8.25, z: 100, width: 12 },
  { x: -90, y: 8.2, z: 35, width: 12 },
  { x: -98, y: 8.15, z: -30, width: 12 },
  // Banked spiral climb: 270 degrees left around (-40, -75), radius 58,
  // rising to the skyway's high point (§4.4). Evenly spaced 45-degree
  // chords; the drop crosses over the west leg at z = -17 as a bridge.
  { x: -98, y: 8.1, z: -75, width: 12 },
  { x: -81, y: 9, z: -116, width: 12, bank: 0.35 },
  { x: -40, y: 9.8, z: -133, width: 12, bank: 0.35 },
  { x: 1, y: 10.6, z: -116, width: 12, bank: 0.35 },
  { x: 18, y: 11.3, z: -75, width: 12, bank: 0.35 },
  { x: 1, y: 12, z: -34, width: 12, bank: 0.35 },
  { x: -40, y: 13, z: -17, width: 12 },
  // Fast drop: dead-straight descending run west (every point on
  // z = -17, so the whole ramp approach and landing are exactly straight
  // - the containment probes drive this zero-steer, M9). The launch ramp
  // at x = -150 clears an open gap in the rails; boosted (~-190) and
  // unboosted (~-176) landings both stay on the walled runout.
  { x: -95, y: 12.5, z: -17, width: 13 },
  { x: -150, y: 11.7, z: -17, width: 13 },
  { x: -200, y: 10.6, z: -17, width: 13 },
  // Long, slightly banked final curve: broad left-hander (radius ~91
  // around (-200, -108)) back onto the start straight (§4.4).
  { x: -265, y: 9.2, z: -44, width: 14, bank: 0.15 },
  { x: -291.5, y: 8.5, z: -108.5, width: 14, bank: 0.15 },
  { x: -265, y: 7.7, z: -173, width: 14, bank: 0.15 },
  { x: -200, y: 6.9, z: -200, width: 15 },
  // Closing straight into the start line.
  { x: -120, y: 6.2, z: -200, width: 15 },
];

/** Arc position of the XZ point nearest to the main spline. */
function tNear(spline: Spline, x: number, z: number): number {
  return spline.nearest(x, z).t;
}

function build(): TrackDef {
  const spline = new Spline(MAIN_POINTS, CONFIG.track.samplesPerSegment, true);
  return {
    id: 'neon-skyway',
    name: 'Neon Skyway',
    difficulty: 'hard',
    laps: 3,
    offroadSpeedFactor: 0.5,
    // Elevated skyway: the shoulder stays at deck level to the wall (M9).
    offroadSurface: { kind: 'deck' },
    itemBoxRows: [
      { t: tNear(spline, 70, -200), count: 5 },
      { t: tNear(spline, 126, 145), count: 4 },
      { t: tNear(spline, 30, 177), count: 4 },
    ],
    boostPads: [
      // Feeds the gap-jump ramp on the drop (§4.4): crossing this pad at
      // speed keeps the boost alive at the lip 20u on for a long flight.
      { t: tNear(spline, -130, -17) },
      // Start-straight feeder toward the chicane and the rail-less east
      // leg - it expires well before the walls end.
      { t: tNear(spline, 30, -200) },
    ],
    jumpRamps: [{ t: tNear(spline, -150, -17) }],
    noWallRanges: [
      // Rail-less east leg: the long fall section. Must stay the first
      // entry - the M9 fall/respawn tests exercise noWallRanges[0], and
      // its span keeps their mid-range start points inside the gap.
      { from: tNear(spline, 257, -163), to: tNear(spline, 223, 113) },
      // The gap on the drop: open rails under the whole jump line from
      // just past the ramp zone to the drop end, so the flight reads as
      // a real gap; landings stay on the road and the final curve is
      // walled again (§4.4).
      { from: tNear(spline, -154, -17), to: tNear(spline, -200, -17) },
    ],
    hazards: [
      // Timed laser gates on the straights (§4.4).
      { kind: 'gate', t: tNear(spline, 120, -200), phase: 0 },
      { kind: 'gate', t: tNear(spline, 140, 113), phase: 0.33 },
      { kind: 'gate', t: tNear(spline, 60, 177), phase: 0.66 },
    ],
    points: MAIN_POINTS,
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
}

export const neonSkyway: TrackDef = build();
