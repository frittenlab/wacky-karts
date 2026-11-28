import { CONFIG } from '../config';
import { angleDelta, clamp, lerp } from '../core/math';
import type { Rng } from '../core/rng';
import type { Kart, KartController, KartInput, TrackQuery } from './Kart';
import type { HazardAvoidInfo } from '../track/hazards';
import type { RoutedNearest } from '../track/TrackQuery';

/**
 * AI opponent (PLAN.md §4.6). Follows a racing line (the track spline with a
 * per-AI lateral offset that wobbles smoothly over time), steers by pure
 * pursuit towards a speed-scaled lookahead point, drifts through corners
 * above a curvature threshold, and rubber-bands against the player. Pure
 * logic: it only produces KartInput, never touches rendering.
 *
 * M11: at a fork the AI commits to a route (risky shortcut chance scales
 * with difficulty) and pursues lookahead points on that route until the
 * rejoin; nearby hazards shift the racing line away from contact.
 */

export type AiDifficulty = keyof typeof CONFIG.ai.difficulties;

/**
 * Max-speed scale for the AI's gap to the player, in laps (positive = the
 * player is ahead). Saturates at +/-CONFIG.ai.rubberBand.
 */
export function rubberBandScale(progressGapLaps: number): number {
  const { rubberBand, rubberBandRange } = CONFIG.ai;
  const t = clamp(progressGapLaps / rubberBandRange, -1, 1);
  return 1 + t * rubberBand;
}

export interface AiOptions {
  readonly kart: Kart;
  readonly track: TrackQuery;
  readonly rng: Rng;
  readonly difficulty?: AiDifficulty;
  /** The player's forward race progress, in laps (rubber-banding). */
  readonly playerProgress: () => number;
  /** This kart's forward race progress, in laps. */
  readonly ownProgress: () => number;
  /** Active blocking hazards to steer around (M11 §4.6), if any. */
  readonly hazards?: () => readonly HazardAvoidInfo[];
}

/** Signed shortest distance from a to b on the [0,1) lap circle. */
function loopDelta(a: number, b: number): number {
  const d = (((b - a) % 1) + 1) % 1;
  return d > 0.5 ? d - 1 : d;
}

export class AIController implements KartController {
  private readonly preset: (typeof CONFIG.ai.difficulties)[AiDifficulty];
  private readonly startDelay: number;
  /** Base lateral offset as a fraction of half the road width. */
  private readonly baseLateral: number;
  private readonly wobblePeriod: number;
  private readonly wobblePhase: number;
  private hint = 0;
  private prevTangentAngle: number;
  private elapsed = 0;
  /** Tick when the current item may be used (per-item delay, §4.3). */
  private itemUseAt = 0;
  private prevHadItem = false;
  /**
   * M11 route commitment: the route index pursued until the rejoin, and the
   * fork it was decided at (null while uncommitted). Route 0 means the AI
   * explicitly chose to stay on the main loop past this fork.
   */
  private committedRoute: number | null = null;
  private committedForkFrom = 0;
  private committedForkTo = 0;

  constructor(private readonly options: AiOptions) {
    this.preset = CONFIG.ai.difficulties[options.difficulty ?? CONFIG.ai.defaultDifficulty];
    const { rng } = options;
    this.startDelay = rng.range(CONFIG.ai.startDelaySec[0], CONFIG.ai.startDelaySec[1]);
    this.baseLateral = (rng.next() * 2 - 1) * CONFIG.ai.lateralMax;
    this.wobblePeriod = rng.range(CONFIG.ai.wobblePeriodSec[0], CONFIG.ai.wobblePeriodSec[1]);
    this.wobblePhase = rng.next() * Math.PI * 2;

    const n = options.track.nearest(options.kart.x, options.kart.z, 0);
    this.hint = n.index;
    this.prevTangentAngle = Math.atan2(n.tangent.x, n.tangent.z);
  }

  update(dt: number): KartInput {
    this.elapsed += dt;

    // Countdown behaviour: hold throttle after a per-AI delay. Only a delay
    // inside the start-boost window (>= 1 s) arms the boost - the same rule
    // the player follows.
    if (this.elapsed < this.startDelay) {
      return { throttle: 0, steer: 0, drift: false, useItem: false, speedScale: 1 };
    }

    const kart = this.options.kart;
    const n = this.options.track.nearest(kart.x, kart.z, this.hint, kart.y);
    this.hint = n.index;

    // --- Route commitment at forks (M11 §4.6) -----------------------------
    this.updateRouteCommitment(n.t);

    // Racing line: base offset plus a smooth wobble, clamped to the road.
    const halfWidth = n.width / 2;
    const lateralMax = halfWidth * CONFIG.ai.lateralMax;
    const wobble =
      Math.sin((this.elapsed / this.wobblePeriod) * Math.PI * 2 + this.wobblePhase) *
      lateralMax *
      CONFIG.ai.wobbleAmp;
    let lateral = clamp(this.baseLateral * halfWidth + wobble, -lateralMax, lateralMax);

    // --- Hazard avoidance (M11 §4.6) ---------------------------------------
    // Hazards ahead of the kart push the line away from the contact line;
    // avoidance may use more of the road than the racing line does, but
    // never beyond the pursuit clamp fraction of the half width.
    const avoidMax = halfWidth * CONFIG.ai.targetEdgeFrac;
    lateral = clamp(lateral + this.hazardAvoidShift(kart, n, lateral), -avoidMax, avoidMax);

    // Pure pursuit: steer towards a lookahead point on the racing line. The
    // lookahead grows with speed (§4.6). While committed to a branch the
    // pursuit point follows that route (M11).
    const speedRatio = clamp(Math.abs(kart.speed) / CONFIG.kart.maxSpeed, 0, 1);
    const lookahead = lerp(CONFIG.ai.lookaheadMin, CONFIG.ai.lookaheadMax, speedRatio);
    let targetX: number;
    let targetZ: number;
    let targetY: number;
    if (this.committedRoute !== null && this.committedRoute > 0) {
      const tp = this.options.track.pointAhead(n.t, lookahead, this.committedRoute);
      targetX = tp.pos.x + tp.normal.x * lateral;
      targetY = tp.pos.y;
      targetZ = tp.pos.z + tp.normal.z * lateral;
    } else {
      targetX = n.pos.x + n.tangent.x * lookahead + n.normal.x * lateral;
      targetY = n.pos.y + n.tangent.y * lookahead;
      targetZ = n.pos.z + n.tangent.z * lookahead + n.normal.z * lateral;
    }

    // Keep the pursuit target inside the road: on tight hairpins the raw
    // lookahead point can cut across to the far side or off the edge, which
    // would steer the AI off no-wall sections (§4.4). The clamp projects
    // globally (3D, so bridge crossings resolve by height) so a branch
    // target clamps against the branch road (M11).
    const tn = this.options.track.nearest(targetX, targetZ, undefined, targetY);
    const targetMaxLat = (tn.width / 2) * CONFIG.ai.targetEdgeFrac;
    if (Math.abs(tn.lateral) > targetMaxLat) {
      const s = Math.sign(tn.lateral);
      targetX = tn.pos.x + tn.normal.x * s * targetMaxLat;
      targetZ = tn.pos.z + tn.normal.z * s * targetMaxLat;
    }

    const desiredHeading = Math.atan2(targetX - kart.x, targetZ - kart.z);
    const headingErr = angleDelta(kart.heading, desiredHeading); // + = target left
    const steer = clamp(-headingErr * this.preset.steerGain, -1, 1);

    // Curvature estimate (rad/u) from consecutive spline tangents; drift
    // through corners above the threshold once at drifting speed.
    const tangentAngle = Math.atan2(n.tangent.x, n.tangent.z);
    const dTheta = Math.abs(angleDelta(this.prevTangentAngle, tangentAngle));
    this.prevTangentAngle = tangentAngle;
    const ds = Math.max(Math.abs(kart.speed) * dt, 1e-6);
    const curvature = dTheta / ds;
    const drift =
      curvature > CONFIG.ai.driftCurvature * this.preset.driftCurvatureMul &&
      speedRatio >= CONFIG.drift.minSpeedRatio;

    // Rubber-band against the player, then the difficulty preset.
    const gap = this.options.playerProgress() - this.options.ownProgress();
    const speedScale = rubberBandScale(gap) * this.preset.speedMul;

    // Ease off when the line is far off the current heading at speed.
    const throttle = Math.abs(headingErr) > 1.0 && speedRatio > 0.7 ? 0.4 : 1;

    // Item use (§4.3): schedule a delay when an item arrives, then fire.
    // Nitro needs a straight; everything else goes off whenever.
    const hasItem = kart.item !== null && kart.itemRollTimer === 0;
    if (hasItem && !this.prevHadItem) {
      this.itemUseAt =
        this.elapsed +
        this.options.rng.range(CONFIG.ai.itemUseDelaySec[0], CONFIG.ai.itemUseDelaySec[1]);
    }
    this.prevHadItem = hasItem;
    const onStraight = curvature < CONFIG.ai.driftCurvature * this.preset.driftCurvatureMul;
    const useItem =
      hasItem &&
      this.elapsed >= this.itemUseAt &&
      (kart.item === 'nitro' || kart.item === 'tripleNitro' ? onStraight : true);

    return { throttle, steer, drift, useItem, speedScale };
  }

  /**
   * Fork route commitment (M11 §4.6). Once the next fork is within the
   * decision distance ahead, the route is picked exactly once for that fork
   * - branch or main loop - with the branch chance scaled by difficulty.
   * The commitment is held until the kart leaves the fork's join window
   * (past the rejoin, or back before the split), then released. Steering
   * towards the chosen route is what physically moves the kart onto it; the
   * kart's own route association (TrackQuery hysteresis) follows along.
   */
  private updateRouteCommitment(t: number): void {
    if (this.committedRoute !== null) {
      // Still inside the fork's join window (with seam slack)? Keep it.
      const slack = CONFIG.track.routeSwitchMarginU / this.options.track.lengthU;
      const rel = loopDelta(this.committedForkFrom, t);
      const window = loopDelta(this.committedForkFrom, this.committedForkTo);
      const inWindow = rel >= -slack && rel <= window + slack;
      if (inWindow) return;
      this.committedRoute = null;
    }

    const fork = this.options.track.nextFork(t);
    if (!fork) return;
    const aheadU = loopDelta(t, fork.joinFrom) * this.options.track.lengthU;
    if (aheadU < 0 || aheadU > CONFIG.ai.forkDecisionAheadU) return;
    const takeBranch = this.options.rng.next() < this.preset.riskyRouteChance;
    this.committedRoute = takeBranch ? fork.route : 0;
    this.committedForkFrom = fork.joinFrom;
    this.committedForkTo = fork.joinTo;
  }

  /**
   * Lateral racing-line shift away from blocking hazards (M11 §4.6):
   * hazards within `hazardLookaheadU` ahead whose contact band overlaps the
   * current line push the line to whichever side is already farther, with
   * an urgency that ramps as the hazard nears. Karts in a spin-out or
   * falling are skipped by the HazardSystem, so no special case here.
   */
  private hazardAvoidShift(kart: Kart, n: RoutedNearest, lateral: number): number {
    const hazards = this.options.hazards?.();
    if (!hazards || hazards.length === 0) return 0;
    const kartR = CONFIG.collision.radius;
    const lookahead = CONFIG.ai.hazardLookaheadU;
    let shift = 0;
    for (const h of hazards) {
      const dx = h.x - kart.x;
      const dz = h.z - kart.z;
      const forward = dx * n.tangent.x + dz * n.tangent.z;
      if (forward <= 0 || forward > lookahead) continue;
      // Hazard offset from the centre line, in the same frame as `lateral`.
      const hLat = (h.x - n.pos.x) * n.normal.x + (h.z - n.pos.z) * n.normal.z;
      const clearance = h.radius + kartR + 0.3;
      if (Math.abs(hLat - lateral) > clearance) continue;
      const urgency = 1 - forward / lookahead;
      const away = lateral >= hLat ? 1 : -1;
      shift += away * CONFIG.ai.hazardAvoidShiftU * urgency;
    }
    return shift;
  }
}
