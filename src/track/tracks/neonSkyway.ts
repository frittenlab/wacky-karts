import { CONFIG } from '../../config/sim';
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

/**
 * M11 tuning: lap-length targets per §4.4 are ~50 s (Meadow) / ~60 s
 * (Dune) / ~70 s (Neon) for a good driver. Neon ran ~86 s, so the
 * connective straights were trimmed and the broad curves tightened
 * (~2273 u down to ~1.85k u) while keeping every signature feature:
 * chicane, rail-less east leg, both r16 hairpins, the 270-degree spiral,
 * the dead-straight gap-jump drop and the banked final curve. The drop
 * (z = -17, ramp at x = -150) is untouched - the M9 containment probes
 * depend on its landing geometry.
 */

/** Main-loop control points (travel order; point 0 is the start line). */
const MAIN_POINTS = [
  // Start straight (southern deck, heading east). Point 0 is the start
  // line; the final curve's closing straight joins from the west. The
  // deck sits at z = -157 so the final curve could tighten to r70.
  { x: 0, y: 6, z: -157, width: 14 },
  { x: 75, y: 6, z: -157, width: 14 },
  // Opening chicane (gentle amplitude: keeps the corner radius above
  // the drivable limit while still forcing a line change).
  { x: 115, y: 6.1, z: -151, width: 13 },
  { x: 163, y: 6.2, z: -161, width: 13 },
  // South-east corner onto the east leg.
  { x: 196, y: 6.3, z: -156, width: 13 },
  { x: 218, y: 6.4, z: -144, width: 12 },
  { x: 232, y: 6.5, z: -120, width: 12 },
  // East leg: climbing chicane complex, rail-less for its whole length
  // (the first no-wall range; falling off costs the rescue, §4.4).
  { x: 234, y: 6.6, z: -82, width: 12 },
  { x: 226, y: 6.8, z: -47, width: 12 },
  { x: 234, y: 7, z: -12, width: 12 },
  { x: 228, y: 7.2, z: 23, width: 12 },
  // North-east corner onto the top run (broad quarter-arc, matching the
  // original shape: a compressed corner here kinks below the drivable
  // radius).
  { x: 220, y: 7.4, z: 40, width: 12 },
  { x: 202, y: 7.6, z: 51, width: 12 },
  // In-leg to the first hairpin, spacing tapering into the arc chords.
  { x: 168, y: 7.8, z: 51, width: 13 },
  { x: 142, y: 8, z: 51, width: 13 },
  { x: 120, y: 8.1, z: 51, width: 13 },
  { x: 107, y: 8.15, z: 51, width: 12 },
  // Hairpin A: tight banked 180 right, folding back over the in-leg.
  // Control points every 30 degrees on a circle of radius 16 around
  // (95, 67): the finer steps keep the spline close to the circle, and
  // the neighbouring straight points taper down to the 8u arc chords.
  { x: 95, y: 8.2, z: 51, width: 12 },
  { x: 87, y: 8.23, z: 53.1, width: 11 },
  { x: 81.1, y: 8.26, z: 59, width: 11 },
  { x: 79, y: 8.3, z: 67, width: 11, bank: 0.2 },
  { x: 81.1, y: 8.33, z: 75, width: 11 },
  { x: 87, y: 8.36, z: 80.9, width: 11 },
  { x: 95, y: 8.4, z: 83, width: 12 },
  // Short link east between the hairpins, tapering out of A and into B.
  { x: 107, y: 8.43, z: 83, width: 12 },
  { x: 118, y: 8.46, z: 83, width: 12 },
  { x: 128, y: 8.48, z: 83, width: 12 },
  // Hairpin B: tight banked 180 left, stacked over the link. Control
  // points every 30 degrees on a circle of radius 16 around (128, 99).
  { x: 136, y: 8.5, z: 85.1, width: 11 },
  { x: 141.9, y: 8.5, z: 91, width: 11 },
  { x: 144, y: 8.5, z: 99, width: 11, bank: 0.2 },
  { x: 141.9, y: 8.5, z: 107, width: 11 },
  { x: 136, y: 8.5, z: 112.9, width: 11 },
  { x: 128, y: 8.5, z: 115, width: 12 },
  // Out-leg west to the north-west corner, tapering out of the arc.
  { x: 116, y: 8.48, z: 115, width: 13 },
  { x: 104, y: 8.46, z: 115, width: 13 },
  { x: 88, y: 8.44, z: 115, width: 13 },
  { x: 64, y: 8.42, z: 115, width: 13 },
  { x: 38, y: 8.4, z: 115, width: 13 },
  { x: 14, y: 8.38, z: 115, width: 13 },
  // North-west corner onto the west leg.
  { x: -8, y: 8.36, z: 106, width: 12 },
  { x: -19, y: 8.34, z: 84, width: 12 },
  // West leg, drifting south into the spiral; the tail sweeps gently
  // round to due south so it meets the spiral's entry tangent cleanly.
  { x: -36, y: 8.3, z: 36, width: 12 },
  { x: -62, y: 8.24, z: -2, width: 12 },
  { x: -90, y: 8.18, z: -28, width: 12 },
  { x: -98, y: 8.12, z: -46, width: 12 },
  // Banked spiral climb: 270 degrees left around (-50, -65), radius 48,
  // rising to the skyway's high point (§4.4). The entry takes two finer
  // 22.5-degree steps before the 45-degree chords so the turn out of
  // the west leg stays above the drivable radius; the drop crosses over
  // the west leg near z = -17 as a bridge.
  { x: -98, y: 8.1, z: -65, width: 12 },
  { x: -94.4, y: 8.4, z: -83.4, width: 12 },
  { x: -84, y: 9, z: -99, width: 12, bank: 0.35 },
  { x: -50, y: 9.8, z: -113, width: 12, bank: 0.35 },
  { x: -16, y: 10.6, z: -99, width: 12, bank: 0.35 },
  { x: -2, y: 11.3, z: -65, width: 12, bank: 0.35 },
  { x: -16, y: 12, z: -31, width: 12, bank: 0.35 },
  { x: -50, y: 13, z: -17, width: 12 },
  // Fast drop: dead-straight descending run west (every point on
  // z = -17, so the whole ramp approach and landing are exactly straight
  // - the containment probes drive this zero-steer, M9). The launch ramp
  // at x = -150 clears an open gap in the rails; boosted (~-190) and
  // unboosted (~-176) landings both stay on the walled runout.
  { x: -95, y: 12.5, z: -17, width: 13 },
  { x: -150, y: 11.7, z: -17, width: 13 },
  { x: -200, y: 10.6, z: -17, width: 13 },
  // Long, slightly banked final curve: broad left-hander (radius 70
  // around (-200, -87)) back onto the start straight (§4.4).
  { x: -249.5, y: 9.8, z: -37.5, width: 14, bank: 0.15 },
  { x: -270, y: 9, z: -87, width: 14, bank: 0.15 },
  { x: -249.5, y: 8.2, z: -136.5, width: 14, bank: 0.15 },
  { x: -200, y: 7.4, z: -157, width: 15 },
  // Closing straight into the start line.
  { x: -90, y: 6.6, z: -157, width: 15 },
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
      { t: tNear(spline, 70, -157), count: 5 },
      { t: tNear(spline, 118, 83), count: 4 },
      { t: tNear(spline, 30, 115), count: 4 },
    ],
    boostPads: [
      // Feeds the gap-jump ramp on the drop (§4.4): crossing this pad at
      // speed keeps the boost alive at the lip 20u on for a long flight.
      { t: tNear(spline, -130, -17) },
      // Start-straight feeder toward the chicane and the rail-less east
      // leg - it expires well before the walls end.
      { t: tNear(spline, 30, -157) },
    ],
    jumpRamps: [{ t: tNear(spline, -150, -17) }],
    noWallRanges: [
      // Rail-less east leg: the long fall section. Must stay the first
      // entry - the M9 fall/respawn tests exercise noWallRanges[0], and
      // its span keeps their mid-range start points inside the gap.
      { from: tNear(spline, 232, -120), to: tNear(spline, 202, 51) },
      // The gap on the drop: open rails under the whole jump line from
      // just past the ramp zone to the drop end, so the flight reads as
      // a real gap; landings stay on the road and the final curve is
      // walled again (§4.4).
      { from: tNear(spline, -154, -17), to: tNear(spline, -200, -17) },
    ],
    hazards: [
      // Timed laser gates on the straights (§4.4).
      { kind: 'gate', t: tNear(spline, 55, -157), phase: 0 },
      { kind: 'gate', t: tNear(spline, 140, 51), phase: 0.33 },
      { kind: 'gate', t: tNear(spline, 60, 115), phase: 0.66 },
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
