import { CONFIG, type AiDifficultyPreset } from '../config/sim';
import { angleDelta, clamp, lerp } from '../core/math';
import type { Rng } from '../core/rng';
import type { Kart, KartController, KartInput, TrackQuery } from './Kart';
import type { HazardAvoidInfo, SandZoneInfo } from '../track/hazards';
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
 *
 * M12: difficulty presets scale speed, line tightness, wobble, drift level,
 * shortcut appetite, item tactics and traffic aggression. Aggression is
 * blocking (covering an overtaking chaser), squeezing (drifting towards a
 * kart alongside to push it to the edge) and ramming (a short lateral lunge
 * resolved by the normal kart-vs-kart collision). Every attack is a
 * lateral shift of the racing line - rate-limited so a feint beats it, and
 * clamped inside the road so the AI never leaves the track or hits a
 * hazard to attack. Fairness (M12): no attacks during the countdown or the
 * first seconds after GO, never against falling / respawning / spun-out /
 * invulnerable karts, at most one AI ramming the same kart at a time, and
 * Easy / Normal never ram where the bump could push the target off
 * (no-wall sections). AI karts fight each other, not only the player.
 */

export type AiDifficulty = keyof typeof CONFIG.ai.difficulties;
export type AiPreset = AiDifficultyPreset;

/**
 * Shared per-race ram arbitration (M12): target kart id -> claiming kart id
 * and the race time the claim was last renewed. A claim not renewed within
 * `ramClaimTtlSec` may be taken over, so a stale claim never deadlocks.
 */
export type RamClaims = Map<number, { by: number; at: number }>;

/**
 * Max-speed scale for the AI's gap to the player, in laps (positive = the
 * player is ahead). Per difficulty (M12): a trailing AI is boosted by up to
 * `rubberBandBehind` (Easy never boosts its chasers), a leading AI is
 * slowed by up to `rubberBandAhead` (Hard never slows its leader).
 */
export function rubberBandScale(progressGapLaps: number, preset: AiPreset): number {
  const t = clamp(progressGapLaps / CONFIG.ai.rubberBandRange, -1, 1);
  return t >= 0 ? 1 + t * preset.rubberBandBehind : 1 + t * preset.rubberBandAhead;
}

/**
 * Reference autopilot preset (M12): see AiOptions.autopilot. Built per
 * controller from CONFIG.ai.reference (M17) so the tuning is read at
 * construction time, like the difficulty presets.
 */
function autopilotPreset(drift: boolean): AiPreset {
  const preset: AiPreset = {
    speedMul: CONFIG.ai.reference.driftSpeedMul,
    steerGain: CONFIG.ai.reference.driftSteerGain,
    // A skilled drifter charges mini-turbos through real corners, entering
    // drifts more often than the difficulty presets (drifting costs no
    // forward speed, only line). Not so low as to slide flowy sweepers
    // (dune-canyon): there the wide line costs more than the turbo pays.
    driftCurvatureMul: CONFIG.ai.reference.driftCurvatureMul,
    riskyRouteChance: 1,
    driftMaxLevel: 3,
    // Near-instant re-arm (M12): a skilled drifter chains drifts through
    // consecutive corners - every tenth of a second of cooldown between
    // releases is a mini-turbo left uncharged.
    driftReArmSec: 0.05,
    wobbleMul: 0,
    lateralMul: 0.35,
    itemIQ: 'tactical',
    aggression: 0,
    blockEngage: 0,
    ramChancePerSec: 0,
    rubberBandAhead: 0,
    rubberBandBehind: 0,
    // Unused: the autopilot always uses CONFIG.ai.referenceStartPressSec.
    startDelaySec: [1.05, 1.05],
    ramPerRaceRange: [0, 0],
  };
  if (drift) return preset;
  // A clean-line driver who neither drifts nor itemises also does not
  // apex perfectly or hold a metronome-steady line: good, but visibly
  // not an alien. Deliberately a touch slower than an alien too (M12):
  // the difficulty targets put this reference mid-pack on Normal, and
  // Normal's rubber band then keys the whole field's pace to it.
  return {
    ...preset,
    // The clean reference stays at true base speed: only the drifting
    // expert extracts extra pace (see CONFIG.ai.reference.driftSpeedMul).
    speedMul: 1,
    driftCurvatureMul: 99,
    driftMaxLevel: 0,
    steerGain: CONFIG.ai.reference.cleanSteerGain,
    wobbleMul: CONFIG.ai.reference.cleanWobbleMul,
    lateralMul: CONFIG.ai.reference.cleanLateralMul,
  };
}

/**
 * Gate-rhythm read distance for the reference autopilot (M12): Hard's
 * tactical drivers read the gate cycle from further out (their mastery
 * skill), while the reference - a skilled player, not an alien - plans
 * one gate ahead. Keeping this below CONFIG.ai.gateLookaheadU also
 * decouples the reference's pace from the AI field's rubber band: a
 * faster reference shrinks the gaps and un-slowers the leading Normal
 * AI, which would quietly compress the difficulty spread.
 */
const AUTOPILOT_GATE_LOOKAHEAD_U = 120;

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
  /**
   * Sand strips (M12): slow patches across the middle of the road. The
   * AI shifts its line off the strip instead of rolling through at the
   * sand cap - optional so older harnesses (M11 drivability sims) keep
   * their measured pace.
   */
  readonly sandZones?: () => readonly SandZoneInfo[];
  /** Every kart in the running race (M12: traffic aggression, item tactics). */
  readonly rivals?: () => readonly Kart[];
  /** Shared per-race ram claims; enforces one rammer per target (M12). */
  readonly ramClaims?: RamClaims;
  /**
   * Reference autopilot (M12 difficulty checks): fixed reference speed
   * scale (no rubber band, no difficulty multiplier; see
   * CONFIG.ai.reference), a tight clean line, no
   * aggression, and the fast route at every fork (a sensible racing line;
   * "clean" refers to no drifting and no items). It takes the fork like a
   * skilled player and presses throttle just inside the start-boost window
   * (rocket start). `drift` corner-drifts aiming for mini-turbo level 3;
   * `items` plays the full tactical hand - Shield against a chaser, Oil
   * dropped for a pursuer, Orbs at karts ahead, Nitro on straights.
   */
  readonly autopilot?: { drift: boolean; items: boolean };
}

/** Signed shortest distance from a to b on the [0,1) lap circle. */
function loopDelta(a: number, b: number): number {
  const d = (((b - a) % 1) + 1) % 1;
  return d > 0.5 ? d - 1 : d;
}

/** Fixed timestep used for per-tick probability gating (M12 ram chance). */
const DT = 1 / CONFIG.tickRateHz;

/** A rival kart in this kart's local track frame (M12). */
interface RivalInfo {
  readonly kart: Kart;
  /** Along-track offset from this kart (u; positive = ahead). */
  readonly forward: number;
  /** Lateral offset from the centre line in this kart's frame (u). */
  readonly lateral: number;
}

export class AIController implements KartController {
  private readonly preset: AiPreset;
  private readonly startDelay: number;
  /** Base lateral offset as a fraction of half the road width. */
  private readonly baseLateral: number;
  private readonly wobblePeriod: number;
  private readonly wobblePhase: number;
  /** Per-racer personality multiplier on the difficulty aggression (M12). */
  private readonly persona: number;
  private hint = 0;
  private prevTangentAngle: number;
  private elapsed = 0;
  /** Tick when the current item may be used (per-item delay, §4.3). */
  private itemUseAt = 0;
  /** Race time the current item arrived (M12 stale force-fire). */
  private itemReceivedAt = 0;
  private prevHadItem = false;
  /**
   * M11 route commitment: the route index pursued until the rejoin, and the
   * fork it was decided at (null while uncommitted). Route 0 means the AI
   * explicitly chose to stay on the main loop past this fork.
   */
  private committedRoute: number | null = null;
  private committedForkFrom = 0;
  private committedForkTo = 0;

  // --- M12 traffic aggression state -----------------------------------------
  /** Applied aggression lateral shift (u), rate-limited towards `desired`. */
  private aggroShift = 0;
  /** Re-arm cooldown before the next drift may start (s). */
  private driftReArm = 0;
  /** Chaser currently being covered by blocking, if any. */
  private blockRival: Kart | null = null;
  /** Next race time blocking engagement may be re-rolled (per encounter). */
  private blockCheckAt = 0;
  /** Kart currently being rammed, if any. */
  private ramTarget: Kart | null = null;
  /** Race time the current ram maneuver must have connected by. */
  private ramUntil = 0;
  /** Race time before which this AI may not start another ram. */
  private ramCooldownUntil = 0;
  /** Ram connections (race time each; M12 tests). */
  readonly ramLog: number[] = [];
  /** Blocking engagements entered (M12 tests). */
  private blockCount = 0;
  /**
   * Sticky dodge side for the moving hazard currently being avoided (M12):
   * +1 right, -1 left, 0 none. Chosen once per approach (from the sweep
   * direction at arrival) and held, because re-choosing every tick from a
   * noisy prediction makes the line oscillate into the hazard.
   */
  private movingDodgeSide = 0;
  /**
   * Sticky dodge side for the sand strip currently being avoided (M12):
   * the strips sit symmetrically around the centreline, so either side
   * works and the side is chosen once per approach - re-choosing every
   * tick from the wobbling line oscillates across the centreline.
   */
  private sandDodgeSide = 0;
  /**
   * |speed| on the previous update (M12): a short-horizon acceleration
   * extrapolation for the sweeper arrival estimate.
   */
  private prevSpeedU = 0;
  /**
   * Forward distance (u) of the nearest hazard the current line is being
   * dodged around, Infinity when clear (M12: drift suppression).
   */
  private activeDodgeU = Infinity;

  constructor(private readonly options: AiOptions) {
    if (options.autopilot) {
      this.preset = autopilotPreset(options.autopilot.drift);
      this.persona = 0;
    } else {
      this.preset = CONFIG.ai.difficulties[options.difficulty ?? CONFIG.ai.defaultDifficulty];
      this.persona = CONFIG.ai.roster.find((r) => r.name === options.kart.name)?.aggression ?? 1;
    }
    const { rng } = options;
    // The reference autopilot times the rocket start like a skilled player;
    // opponents use their difficulty's delay range.
    this.startDelay = options.autopilot
      ? CONFIG.ai.referenceStartPressSec
      : rng.range(this.preset.startDelaySec[0], this.preset.startDelaySec[1]);
    // The reference runs the racing line itself (no seed-random offset);
    // opponents each get their own line.
    this.baseLateral = options.autopilot ? 0 : (rng.next() * 2 - 1) * CONFIG.ai.lateralMax;
    this.wobblePeriod = rng.range(CONFIG.ai.wobblePeriodSec[0], CONFIG.ai.wobblePeriodSec[1]);
    this.wobblePhase = rng.next() * Math.PI * 2;

    const n = options.track.nearest(options.kart.x, options.kart.z, 0);
    this.hint = n.index;
    this.prevTangentAngle = Math.atan2(n.tangent.x, n.tangent.z);
  }

  /** Current applied aggression lateral shift (u; M12 blocking test). */
  get lateralShift(): number {
    return this.aggroShift;
  }

  get rams(): number {
    return this.ramLog.length;
  }

  get blocks(): number {
    return this.blockCount;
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
    // Difficulty scales how wide the line runs and how much it wobbles
    // (M12): Easy is wide and wobbly, Hard is tight and clean.
    const halfWidth = n.width / 2;
    const lateralMax = halfWidth * CONFIG.ai.lateralMax * this.preset.lateralMul;
    const wobble =
      Math.sin((this.elapsed / this.wobblePeriod) * Math.PI * 2 + this.wobblePhase) *
      lateralMax *
      CONFIG.ai.wobbleAmp *
      this.preset.wobbleMul;
    let lateral = clamp(this.baseLateral * halfWidth + wobble, -lateralMax, lateralMax);

    // --- Hazard avoidance (M11 §4.6) ---------------------------------------
    // Hazards ahead of the kart push the line away from the contact line;
    // avoidance may use more of the road than the racing line does, but
    // never beyond the pursuit clamp fraction of the half width.
    const avoidMax = halfWidth * CONFIG.ai.targetEdgeFrac;
    // Sand strips (M12): shift off the slow mid-road patches first - a
    // centre-line kart rolls through at the sand cap, which both costs
    // ~1 s per strip and breaks the sweeper arrival prediction. The
    // sweeper brake plans its crossing on the line the kart will
    // actually hold, so this must come first.
    const sandShift = this.sandAvoidShift(n, lateral);
    lateral = clamp(lateral + sandShift, -avoidMax, avoidMax);
    // Sweeper timing (M12): computed before the hazard line shift - the
    // brake plans the crossing on the current line, and it owns the
    // crossing outright (see sweeperThrottle).
    const sweepCap = this.sweeperThrottle(kart, n, lateral);
    const hazardShift = this.hazardAvoidShift(kart, n, lateral);
    lateral = clamp(lateral + hazardShift, -avoidMax, avoidMax);

    // --- Traffic aggression (M12) -------------------------------------------
    // Aggression shifts the racing line: blocking covers an overtaking
    // chaser, squeezing pushes an alongside kart towards the edge, ramming
    // lunges at a nearby kart. Everything is clamped inside the road.
    const rivals = this.scanRivals(kart, n);
    if (rivals.length > 0 && this.persona > 0) {
      if (this.aggressionAllowed) {
        this.updateAggression(kart, n, rivals, lateral, hazardShift, dt);
      } else {
        this.releaseAggression(dt);
      }
    } else {
      this.releaseAggression(dt);
    }
    lateral = clamp(lateral + this.aggroShift, -avoidMax, avoidMax);

    // Pure pursuit: steer towards a lookahead point on the racing line. The
    // lookahead grows with speed (§4.6). While committed to a branch the
    // pursuit point follows that route (M11). The drift reference looks
    // closer ahead (M12): a skilled drifter ties the line to the apex.
    const speedRatio = clamp(Math.abs(kart.speed) / CONFIG.kart.maxSpeed, 0, 1);
    const lookaheadMul = this.options.autopilot?.drift ? 0.7 : 1;
    const lookahead =
      lerp(CONFIG.ai.lookaheadMin, CONFIG.ai.lookaheadMax, speedRatio) * lookaheadMul;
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
    // through corners above the threshold once at drifting speed. The
    // difficulty caps the mini-turbo level the AI charges to and spaces
    // re-drifts (M12): Easy rarely reaches level 1, Normal often level 2,
    // Hard re-arms almost immediately aiming for level 3.
    const tangentAngle = Math.atan2(n.tangent.x, n.tangent.z);
    const dTheta = Math.abs(angleDelta(this.prevTangentAngle, tangentAngle));
    this.prevTangentAngle = tangentAngle;
    const ds = Math.max(Math.abs(kart.speed) * dt, 1e-6);
    const curvature = dTheta / ds;
    const driftThreshold = CONFIG.ai.driftCurvature * this.preset.driftCurvatureMul;
    // Never drift into a launch ramp (M12): a drifting launch lands
    // sideways and tumbles. Straighten up before jumping, like any
    // skilled driver - check the current spot and the approach to the
    // next ramp zone.
    const rampAhead =
      this.options.track.jumpRampAt(n.t, n.route) ||
      this.options.track.jumpRampAt(
        this.options.track.pointAhead(n.t, CONFIG.ramps.zoneLength + 10, n.route).t,
        n.route,
      );
    this.driftReArm = Math.max(0, this.driftReArm - dt);
    // Gate timing (M12): a 'tactical' driver braking for a timed gate also
    // straightens out of any drift - a fresh mini-turbo payout right
    // before a closed gate is exactly how a good run gets spun out.
    // Sweeper timing (M12) makes the same trade for tumbleweeds.
    const gateCap = this.gateThrottle(kart, n);
    const brakeCap =
      gateCap === null ? sweepCap : sweepCap === null ? gateCap : Math.min(gateCap, sweepCap);
    // A sliding kart (lateral grip halved) cannot hold a precision dodge
    // line, so skilled drivers straighten up to thread a nearby hazard -
    // releasing early still pays out the mini-turbo reached so far (M12).
    const dodgeAhead = this.activeDodgeU < CONFIG.ai.hazardDodgeDriftFreeU;
    let drift =
      this.driftReArm <= 0 &&
      !rampAhead &&
      !dodgeAhead &&
      brakeCap === null &&
      curvature > driftThreshold &&
      speedRatio >= CONFIG.drift.minSpeedRatio;
    if (
      kart.drifting &&
      (dodgeAhead || brakeCap !== null || kart.driftLevel >= this.preset.driftMaxLevel)
    ) {
      // Releasing fires the mini-turbo, and while boosted effMax sits at
      // 1.35x top speed for the whole payout - a brake plan gateThrottle
      // computed for the current speed does not survive that, so a
      // release near a timed gate converts the payout straight into a
      // spin-out (M12). Instead HOLD the drift through the gate zone: a
      // sliding kart brakes fine, and the level-cap payout is delayed
      // until the gate is behind us, not lost. Elsewhere, release at the
      // cap to fire the mini-turbo, then re-arm.
      const boostReach =
        CONFIG.kart.maxSpeed *
          CONFIG.race.boostSpeedMultiplier *
          (CONFIG.drift.levelBoostSec[Math.max(0, kart.driftLevel) - 1] ?? 0) +
        12;
      if (brakeCap !== null || this.gateWithin(kart, n, boostReach)) {
        drift = true;
      } else {
        drift = false;
        this.driftReArm = this.preset.driftReArmSec;
      }
    }

    // Rubber-band against the player, then the difficulty preset. The
    // autopilot presets carry zero rubber band (scale 1) and their own
    // speedMul: 1.0 for the clean reference, CONFIG.ai.reference
    // .driftSpeedMul for the drifting one (M12/M17).
    const gap = this.options.playerProgress() - this.options.ownProgress();
    const speedScale = rubberBandScale(gap, this.preset) * this.preset.speedMul;

    // A skilled drifting driver keeps the throttle pinned and drifts
    // through; everyone else (including the clean-line reference) eases
    // off when the line is far off the heading at speed.
    const cautious = Math.abs(headingErr) > 1.0 && speedRatio > 0.7;
    let throttle = cautious && !(this.options.autopilot?.drift ?? false) ? 0.4 : 1;
    if (brakeCap !== null && brakeCap < throttle) throttle = brakeCap;

    // Item use (§4.3, M12): schedule a delay when an item arrives, then
    // fire - immediately on 'random', when the situation fits on
    // 'sensible'/'tactical' (chasers get oil and shields, karts ahead get
    // orbs, Nitro needs a straight), and anyway once the item goes stale.
    const hasItem = kart.item !== null && kart.itemRollTimer === 0;
    if (hasItem && !this.prevHadItem) {
      this.itemUseAt =
        this.elapsed +
        this.options.rng.range(CONFIG.ai.itemUseDelaySec[0], CONFIG.ai.itemUseDelaySec[1]);
      this.itemReceivedAt = this.elapsed;
    }
    this.prevHadItem = hasItem;
    // Item straights (M12): a straight for Nitro is "flat enough to hold
    // at boost speed", not "below my personal drift threshold" - a
    // drifter with a low drift threshold would otherwise hoard Nitro on
    // flowy tracks (dune-canyon) that Hard AI happily boost through. The
    // max keeps it never tighter than the driver's own threshold, so Easy
    // still waits for near-dead-straight road.
    const onStraight = curvature < Math.max(driftThreshold, CONFIG.ai.driftCurvature * 0.75);
    const useItem =
      hasItem && this.elapsed >= this.itemUseAt && this.itemWanted(kart, rivals, onStraight, n);
    if (useItem) {
      // Space out multi-charge items (Triple Nitro): boost() refreshes the
      // timer instead of stacking, so firing charges back-to-back wastes
      // them. A skilled player waits for one boost to run out first (M12).
      const spacing =
        kart.item === 'nitro' || kart.item === 'tripleNitro'
          ? CONFIG.items.nitroBoostSec + 0.15
          : 0;
      this.itemUseAt = Math.max(this.itemUseAt, this.elapsed + spacing);
    }

    return { throttle, steer, drift, useItem, speedScale };
  }

  /**
   * Fairness gate (M12): no blocking, squeezing or ramming during the
   * countdown or the first `fairnessStartSec` after GO. `elapsed` starts
   * with the countdown, hence the offset.
   */
  private get aggressionAllowed(): boolean {
    return this.elapsed >= CONFIG.race.countdownSec + CONFIG.ai.aggression.fairnessStartSec;
  }

  /** A kart aggression may be directed at (M12 fairness rules). */
  private attackable(kart: Kart): boolean {
    return (
      !kart.falling && !kart.respawning && !kart.spinning && !kart.invulnerable && !kart.shielded
    );
  }

  /**
   * Rivals in this kart's local track frame (M12). Offsets are measured
   * from the kart's own position (not the nearest spline sample, whose
   * arc resolution would quantize the along-track reading by a full
   * sample spacing) and projected on the smooth tangent/normal at the
   * nearest sample. Karts beyond `scanRangeU` (Euclidean) are ignored -
   * traffic aggression and item tactics are close-quarters systems - and
   * karts on another deck (bridge crossings) are excluded by height so
   * nobody attacks or targets items across a gap.
   */
  private scanRivals(kart: Kart, n: RoutedNearest): RivalInfo[] {
    const rivals = this.options.rivals?.() ?? [];
    const rangeSq = CONFIG.ai.scanRangeU * CONFIG.ai.scanRangeU;
    // This kart's own lateral offset from the centre line (u).
    const selfLat = (kart.x - n.pos.x) * n.normal.x + (kart.z - n.pos.z) * n.normal.z;
    const out: RivalInfo[] = [];
    for (const other of rivals) {
      if (other === kart) continue;
      if (Math.abs(other.y - kart.y) > 2.5) continue;
      const dx = other.x - kart.x;
      const dz = other.z - kart.z;
      if (dx * dx + dz * dz > rangeSq) continue;
      out.push({
        kart: other,
        forward: dx * n.tangent.x + dz * n.tangent.z,
        lateral: dx * n.normal.x + dz * n.normal.z + selfLat,
      });
    }
    return out;
  }

  /**
   * Traffic aggression (M12): computes this tick's desired lateral shift
   * from blocking and squeezing, overrides it with a ram lunge, then moves
   * the applied shift towards it at the configured rate (beatable with a
   * feint). Ram lunges are faster and may use the full road width, but the
   * final lateral clamp in update() keeps them inside the road.
   */
  private updateAggression(
    kart: Kart,
    n: RoutedNearest,
    rivals: readonly RivalInfo[],
    lateral: number,
    hazardShift: number,
    dt: number,
  ): void {
    const A = CONFIG.ai.aggression;
    let desired = this.blockDesired(rivals, lateral) + this.squeezeDesired(rivals, lateral);

    this.updateRam(kart, n, rivals, lateral, hazardShift);
    if (this.ramTarget !== null) {
      const info = rivals.find((r) => r.kart === this.ramTarget);
      if (info) {
        const edge = (n.width / 2) * CONFIG.ai.targetEdgeFrac;
        desired = clamp(info.lateral, -edge, edge) - lateral;
      }
    }

    const rate = (this.ramTarget !== null ? A.ramShiftRateU : A.shiftRateU) * dt;
    this.aggroShift += clamp(desired - this.aggroShift, -rate, rate);
    if (this.ramTarget === null) {
      this.aggroShift = clamp(this.aggroShift, -A.maxShiftU, A.maxShiftU);
    }
  }

  /** Decay the aggression shift back to zero (fairness gate closed). */
  private releaseAggression(dt: number): void {
    const decay = CONFIG.ai.aggression.shiftRateU * dt;
    this.aggroShift += clamp(-this.aggroShift, -decay, decay);
    if (this.ramTarget !== null) this.endRam(false);
    this.blockRival = null;
  }

  /**
   * Blocking (M12): a chaser within `blockRangeU` behind that has moved out
   * to overtake gets covered - the line shifts towards the chaser's side,
   * rate-limited and clamped, so the move is smooth and a feint beats it.
   * Engagement is re-rolled at most twice a second while a qualifying
   * chaser is behind; Easy engages rarely, Normal mostly, Hard always.
   */
  private blockDesired(rivals: readonly RivalInfo[], lateral: number): number {
    const A = CONFIG.ai.aggression;
    const qualifies = (r: RivalInfo): boolean =>
      this.attackable(r.kart) &&
      r.forward < -0.5 &&
      r.forward > -A.blockRangeU &&
      Math.abs(r.lateral - lateral) > A.blockOvertakeLateralU;

    let info: RivalInfo | undefined;
    if (this.blockRival !== null) {
      const held = rivals.find((r) => r.kart === this.blockRival);
      if (held && qualifies(held)) {
        info = held;
      } else {
        this.blockRival = null;
      }
    }
    if (info === undefined) {
      // Closest qualifying chaser behind (least negative forward).
      let cand: RivalInfo | undefined;
      for (const r of rivals) {
        if (!qualifies(r)) continue;
        if (cand === undefined || r.forward > cand.forward) cand = r;
      }
      // The retry timer only advances when a qualifying chaser exists, so
      // one appearing gets its engagement roll immediately.
      if (cand === undefined) return 0;
      if (this.elapsed < this.blockCheckAt) return 0;
      this.blockCheckAt = this.elapsed + 0.5;
      if (!this.options.rng.chance(this.preset.blockEngage * this.persona)) return 0;
      this.blockRival = cand.kart;
      this.blockCount++;
      info = cand;
    }
    return clamp(info.lateral - lateral, -A.maxShiftU, A.maxShiftU);
  }

  /**
   * Squeezing (M12): a kart alongside gets drifted towards, pushing it to
   * the edge or the grass. The shift scales with the effective aggression
   * (difficulty x personality), so Easy barely squeezes.
   */
  private squeezeDesired(rivals: readonly RivalInfo[], lateral: number): number {
    const A = CONFIG.ai.aggression;
    for (const r of rivals) {
      if (Math.abs(r.forward) > A.squeezeAlongU) continue;
      if (!this.attackable(r.kart)) continue;
      const sep = r.lateral - lateral;
      if (Math.abs(sep) < 0.5 || Math.abs(sep) > 4) continue;
      return Math.sign(sep) * A.squeezeShiftU * this.preset.aggression * this.persona;
    }
    return 0;
  }

  /**
   * Ramming (M12): with a per-second probability (difficulty x personality)
   * the AI lunges laterally at a nearby kart for up to `ramDurationSec`;
   * the normal kart-vs-kart collision resolves the bump. One rammer per
   * target (shared claims). Easy/Normal never pick a target on an open
   * edge - or themselves standing on one - where the bump could push the
   * kart off the track; Hard may. A ram is aborted the moment the target
   * stops being fair game or a hazard appears on the line.
   */
  private updateRam(
    kart: Kart,
    n: RoutedNearest,
    rivals: readonly RivalInfo[],
    lateral: number,
    hazardShift: number,
  ): void {
    const A = CONFIG.ai.aggression;
    const claims = this.options.ramClaims;

    if (this.ramTarget !== null) {
      const info = rivals.find((r) => r.kart === this.ramTarget);
      // Fairness: abort the moment the target stops being fair game, and
      // never carry an attack into a hazard.
      if (info === undefined || !this.attackable(info.kart) || hazardShift !== 0) {
        this.endRam(false);
        return;
      }
      // Connected: the pair overlap, the collision system does the rest.
      const dx = info.kart.x - kart.x;
      const dz = info.kart.z - kart.z;
      const contactR = 2 * CONFIG.collision.radius;
      if (dx * dx + dz * dz < contactR * contactR) {
        this.ramLog.push(this.elapsed);
        this.endRam(true);
        return;
      }
      // Missed: the maneuver timed out or the target pulled away.
      if (this.elapsed >= this.ramUntil || Math.abs(info.forward) > A.ramRangeU * 1.5) {
        this.endRam(false);
        return;
      }
      claims?.set(this.ramTarget.id, { by: kart.id, at: this.elapsed });
      return;
    }

    if (this.elapsed < this.ramCooldownUntil) return;
    const p = this.preset.ramChancePerSec * this.persona;
    if (p <= 0 || !this.options.rng.chance(p * DT)) return;
    const hard = (this.options.difficulty ?? CONFIG.ai.defaultDifficulty) === 'hard';
    let best: RivalInfo | undefined;
    for (const r of rivals) {
      if (Math.abs(r.forward) > A.ramRangeU) continue;
      if (Math.abs(r.lateral - lateral) < 0.8) continue;
      if (!this.attackable(r.kart)) continue;
      const claim = claims?.get(r.kart.id);
      if (claim && claim.by !== kart.id && this.elapsed - claim.at < A.ramClaimTtlSec) continue;
      if (!hard) {
        // Open-edge safety (M12): never ram where the bump could throw the
        // target off - the target's stretch or this kart's own.
        const targetT = n.t + r.forward / this.options.track.lengthU;
        if (!this.wallSafe(n.t, n.route) || !this.wallSafe(targetT, n.route)) continue;
      }
      if (best === undefined || Math.abs(r.forward) < Math.abs(best.forward)) best = r;
    }
    if (best === undefined) return;
    this.ramTarget = best.kart;
    this.ramUntil = this.elapsed + this.options.rng.range(A.ramDurationSec[0], A.ramDurationSec[1]);
    claims?.set(best.kart.id, { by: kart.id, at: this.elapsed });
  }

  /**
   * Ends the current ram and starts the cooldown: the long one after a
   * connected bump, the short one after a miss (the target dodged or got
   * away) so a feint still beats the lunge without locking the AI out.
   */
  private endRam(connected: boolean): void {
    if (this.ramTarget !== null) this.options.ramClaims?.delete(this.ramTarget.id);
    this.ramTarget = null;
    const A = CONFIG.ai.aggression;
    const range = connected ? A.ramCooldownSec : A.ramMissCooldownSec;
    this.ramCooldownUntil = this.elapsed + this.options.rng.range(range[0], range[1]);
  }

  /**
   * True when walls line the track here and for `openEdgeMarginU` ahead
   * (M12 open-edge ram safety).
   */
  private wallSafe(t: number, route: number): boolean {
    const { track } = this.options;
    const ahead = CONFIG.ai.aggression.openEdgeMarginU / track.lengthU;
    const wrap = (x: number): number => ((x % 1) + 1) % 1;
    return track.wallAt(wrap(t), route) && track.wallAt(wrap(t + ahead), route);
  }

  /**
   * Item tactics (M12). 'random' fires when the delay ends. 'sensible' and
   * 'tactical' wait for the situation: Oil Slick for a close chaser, Shield
   * when danger sits right behind, orbs (and the Storm Cloud) for a kart
   * ahead in range, Nitro on straights; anything stale is fired anyway.
   * The reference autopilot either never uses items or only Nitro.
   */
  private itemWanted(
    kart: Kart,
    rivals: readonly RivalInfo[],
    onStraight: boolean,
    n: RoutedNearest,
  ): boolean {
    const item = kart.item;
    if (item === null) return false;
    const ap = this.options.autopilot;
    // The clean reference never touches items; the drift reference falls
    // through to the tactical rules below - a skilled player Shields the
    // chaser dumping oil, Oils a pursuer back and Orbs the kart ahead.
    if (ap && !ap.items) return false;
    if (item === 'nitro' || item === 'tripleNitro') {
      if (!onStraight) return false;
      // Never fire into a timed gate the boost would carry us into (M12):
      // a boosted arrival beats the per-tick brake estimate, and the hit
      // costs far more than waiting half a straight for a clear window.
      const reach =
        CONFIG.items.nitroBoostSec * CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier + 15;
      return !this.gateWithin(kart, n, reach);
    }
    if (this.preset.itemIQ === 'random') return true;
    if (this.elapsed >= this.itemReceivedAt + CONFIG.ai.itemTactics.staleSec) return true;
    const T = CONFIG.ai.itemTactics;
    switch (item) {
      case 'oilSlick':
        return rivals.some((r) => r.forward < 0 && r.forward > -T.oilChaserRangeU);
      case 'shield':
        // Danger on both sides (M12): a chaser rams and orbs, but the
        // Oil Slick that actually spins you is dropped by a rival just
        // AHEAD of you - they fire backwards at their own chaser. Only
        // a tactical driver reads that; a sensible player shields the
        // threat they are actually watching - the chaser.
        if (this.preset.itemIQ === 'tactical') {
          return rivals.some((r) => Math.abs(r.forward) < T.shieldDangerRangeU);
        }
        return rivals.some((r) => r.forward < 0 && r.forward > -T.shieldDangerRangeU);
      case 'bouncer':
      case 'seeker':
      case 'storm':
        return rivals.some((r) => r.forward > 0 && r.forward < T.orbRangeU);
      default:
        return true;
    }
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
   * Sand-strip dodge (M12): the slow patches sit symmetrically across
   * the middle of the road, and a centre-line kart rolls through at the
   * sand cap - ~1 s lost per strip on dune-canyon, and the cap breaks
   * the sweeper arrival prediction (a capped kart arrives ~0.6 s later
   * than planned). Shift the line clear of the strip, choosing the side
   * once per approach; the strips are symmetric, so either side works.
   *
   * Sight tiers with IQ (M12), mirroring the gate/sweeper lookahead:
   * 'tactical' (Hard, the reference autopilot) reads the strips early
   * and clears them whole; 'sensible' (Normal) only reacts close in,
   * clips the edge and pays cap time - part of what separates the
   * difficulties; 'random' (Easy) never reads them and plows through.
   */
  private sandAvoidShift(n: RoutedNearest, lateral: number): number {
    const zones = this.options.sandZones?.();
    if (!zones || zones.length === 0) return 0;
    const sightU =
      this.preset.itemIQ === 'tactical'
        ? CONFIG.ai.sandLookaheadU
        : this.preset.itemIQ === 'sensible'
          ? CONFIG.ai.sandLookaheadU * 0.5
          : 0;
    if (sightU <= 0) return 0;
    const lengthU = this.options.track.lengthU;
    let shift = 0;
    let sawSand = false;
    for (const z of zones) {
      // Engage from the approach through the exit: the shift must be
      // established before the nose enters the strip and held until the
      // kart is fully past it.
      const entryAhead = loopDelta(n.t, z.fromT) * lengthU;
      const exitAhead = loopDelta(n.t, z.toT) * lengthU;
      if (entryAhead > sightU || exitAhead < -2) continue;
      sawSand = true;
      const target = z.latHalf + CONFIG.ai.sandMarginU;
      if (Math.abs(lateral) >= target - 0.2) continue; // already clear
      if (this.sandDodgeSide === 0) {
        this.sandDodgeSide = Math.sign(lateral) || Math.sign(this.baseLateral) || 1;
      }
      const want = this.sandDodgeSide * target - lateral;
      if (Math.abs(want) > Math.abs(shift)) shift = want;
    }
    if (!sawSand) this.sandDodgeSide = 0;
    return shift;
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
    this.activeDodgeU = Infinity;
    if (!hazards || hazards.length === 0) {
      this.movingDodgeSide = 0;
      return 0;
    }
    const kartR = CONFIG.collision.radius;
    // Anticipation (M12): Normal/Hard AI and the reference autopilot dodge
    // where a moving hazard will be when they arrive; Easy AI react to
    // where it is now. Closed gates are handled by gateThrottle instead.
    const anticipate = this.preset.itemIQ !== 'random';
    // Boost-aware (M12): a kart under a pad/Nitro/mini-turbo pins effMax
    // at 1.35x top speed, so it arrives at the hazard EARLIER than the
    // raw speed suggests - the band dodge would aim for a sweep phase
    // that has already moved on, which is exactly how an edged dodge
    // target still gets clipped (dune-canyon weed spins).
    const speed = Math.max(
      Math.abs(kart.speed),
      kart.boosting ? CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier : 0,
      8,
    );
    let shift = 0;
    let sawMoving = false;
    for (const h of hazards) {
      if (h.opensInSec !== undefined || h.closesInSec !== undefined) continue;
      if (Math.abs(h.y - kart.y) > 2.5) continue; // other deck (M12)
      // Path distance along the lap (true approach measure, M12); fall
      // back to the Euclidean projection for hazards without a t.
      const forward0 =
        h.t !== undefined
          ? loopDelta(n.t, h.t) * this.options.track.lengthU
          : (h.x - kart.x) * n.tangent.x + (h.z - kart.z) * n.tangent.z;
      // Tumbleweeds sweep the whole road on a long period, so they are
      // readable (and dodgeable) from much further out than a bale - the
      // same far lookahead the gate timing uses (M12).
      const lookahead = h.predict ? CONFIG.ai.gateLookaheadU : CONFIG.ai.hazardLookaheadU;
      if (forward0 <= 0 || forward0 > lookahead) continue;
      let hx = h.x;
      let hz = h.z;
      const moving = h.predict !== undefined && anticipate;
      if (h.predict && anticipate) {
        const p = h.predict(forward0 / speed);
        hx = p.x;
        hz = p.z;
      }
      const forward = (hx - kart.x) * n.tangent.x + (hz - kart.z) * n.tangent.z;
      if (forward <= 0 || forward > lookahead) continue;
      // Hazard offset from the centre line, in the same frame as `lateral`.
      const hLat = (hx - n.pos.x) * n.normal.x + (hz - n.pos.z) * n.normal.z;
      const clearance = h.radius + kartR + 0.3;
      if (moving && h.predict) {
        // Sweepers (M12): anticipating drivers ('sensible'/'tactical')
        // never band-dodge - the timing brake owns the crossing within
        // their sight range (sweeperThrottle), and a lateral dodge
        // fighting that plan shoves the kart into the weed. Only Easy
        // ('random') falls back to the naive band dodge. (M17 probe: even
        // a dodge restricted to crossings the brake plan abandoned
        // re-phases arrivals into the weed - the stand-down stands.)
        if (this.preset.itemIQ !== 'random') continue;
        sawMoving = true;
        // A road-spanning sweeper's arrival point is too noisy to dodge:
        // half a second of arrival error is several units of lateral
        // error. Dodge clear of the whole band the sweeper can occupy
        // around our arrival, on the side with the most room.
        // The arrival estimate folds in a pending mini-turbo (M12): the
        // dodge suppression releases the drift, the payout fires, and the
        // kart arrives up to ~0.4 s early - early enough to dodge into
        // the wrong side of the sweep the band was computed for.
        const pending =
          kart.drifting && kart.driftLevel >= 1
            ? (CONFIG.race.boostSpeedMultiplier - 1) *
              speed *
              (CONFIG.drift.levelBoostSec[kart.driftLevel - 1] ?? 0)
            : 0;
        const tArr = Math.max(0.1, (forward0 - pending) / speed);
        const pa = h.predict(Math.max(0, tArr - CONFIG.ai.sweeperWindowSec));
        const pb = h.predict(tArr + CONFIG.ai.sweeperWindowSec);
        const la = (pa.x - n.pos.x) * n.normal.x + (pa.z - n.pos.z) * n.normal.z;
        const lb = (pb.x - n.pos.x) * n.normal.x + (pb.z - n.pos.z) * n.normal.z;
        const wMin = Math.min(la, lb) - clearance;
        const wMax = Math.max(la, lb) + clearance;
        if (lateral >= wMin - 0.5 && lateral <= wMax + 0.5) {
          const avoidMax = (n.width / 2) * CONFIG.ai.targetEdgeFrac;
          const leftRoom = wMin + avoidMax;
          const rightRoom = avoidMax - wMax;
          // Sticky side (hysteresis): a near tie in room must not flip the
          // dodge target every tick, or the line oscillates into the band.
          if (this.movingDodgeSide === 0) {
            this.movingDodgeSide = leftRoom >= rightRoom ? -1 : 1;
          } else if (
            (this.movingDodgeSide < 0 && rightRoom > leftRoom + 1) ||
            (this.movingDodgeSide > 0 && leftRoom > rightRoom + 1)
          ) {
            this.movingDodgeSide *= -1;
          }
          const target =
            this.movingDodgeSide < 0
              ? Math.max(-avoidMax, wMin - 0.6)
              : Math.min(avoidMax, wMax + 0.6);
          // Full commitment by ~1s out: a lane change needs about that
          // long to complete at race speed. The ramp only covers the last
          // stretch (sweeperShiftU, M12): the band was predicted from far
          // out, but holding the shifted line through the whole approach
          // costs more lap time than the dodge saves.
          const urgency = clamp(
            (CONFIG.ai.sweeperShiftU - forward) / Math.max(1, CONFIG.ai.sweeperShiftU - 35),
            0,
            1,
          );
          shift += (target - lateral) * urgency;
          this.activeDodgeU = Math.min(this.activeDodgeU, forward);
        }
        continue;
      }
      const margin = clearance;
      // Engage from the hazard's own frame when known (M12): projecting
      // the hazard into the kart's frame rotates through corner
      // approaches, so corner-inside bales mis-report as far away and
      // the dodge never fires until the kart is already alongside.
      const hLatE = h.lateral ?? hLat;
      // Engagement includes the racing line's swing envelope (M12): the
      // pursuit path cuts several units inside/outside the nominal line
      // through corners, so a hazard just beyond `margin` of the line is
      // still a live threat (meadow bales sit at the fringe and get
      // clipped by the swing). The swing is a drift-line artefact - the
      // clean-line reference (driftMaxLevel 0) never apex-cuts, so for
      // it fringe engagement is pure lost lap time - and solids (bridge
      // pillars) sit clear of the racing line, so only own-framed
      // hazards (bales) get the swing margin.
      const swing =
        h.lateral !== undefined && this.preset.driftMaxLevel > 0 ? CONFIG.ai.hazardSwingU : 0;
      if (Math.abs(hLatE - lateral) > margin + swing) continue;
      const urgency = 1 - forward / lookahead;
      const away = lateral >= hLatE ? 1 : -1;
      // Push the line clear of the whole contact band (M12): the old
      // fixed nudge could not clear a slick lined up with the line, only
      // one already being missed. The margin-based need ramps in with
      // urgency like the nudge, so distant hazards barely move the line.
      const needed = margin + 0.4 - away * (lateral - hLatE);
      shift += away * Math.max(CONFIG.ai.hazardAvoidShiftU * urgency, needed * urgency);
      this.activeDodgeU = Math.min(this.activeDodgeU, forward);
    }
    if (!sawMoving) this.movingDodgeSide = 0;
    return shift;
  }

  /**
   * Any same-deck timed gate within `distU` ahead (M12)? Used by the item
   * rules: Nitro fired under a closed gate converts the boost straight
   * into a spin-out, because the boosted arrival beats the per-tick
   * brake estimate in gateThrottle.
   */
  private gateWithin(kart: Kart, n: RoutedNearest, distU: number): boolean {
    const hazards = this.options.hazards?.();
    if (!hazards) return false;
    for (const h of hazards) {
      if (h.opensInSec === undefined && h.closesInSec === undefined) continue;
      if (Math.abs(h.y - kart.y) > 2.5) continue; // other deck (M12)
      const forward =
        h.t !== undefined
          ? loopDelta(n.t, h.t) * this.options.track.lengthU
          : (h.x - kart.x) * n.tangent.x + (h.z - kart.z) * n.tangent.z;
      if (forward > 0 && forward <= distU) return true;
    }
    return false;
  }

  /**
   * Timed-gate anticipation (M12): a closed gate blocks the whole road, so
   * the only skilled play is timing - ease off to arrive just after it
   * opens instead of ploughing into the spin-out. Only a mild slowdown is
   * worth it: crawling to a near stop to wait out a gate costs more than
   * the spin-out itself, so deep waits are taken on the chin. Returns a
   * throttle cap, or null when no gate ahead is a concern.
   */
  private gateThrottle(kart: Kart, n: RoutedNearest): number | null {
    // Gate rhythm is a mastery skill (M12): 'tactical' drivers (Hard AI,
    // the reference autopilot) read the cycle from far out and time
    // their arrival; 'sensible' drivers only see the closed gate late
    // and stand on the brakes - they still dodge the spin, but the late
    // stoppage costs them lap time; 'random' (Easy) blunder straight in
    // like a player who has not learned the track yet.
    const lookaheadU =
      this.preset.itemIQ === 'tactical'
        ? this.options.autopilot
          ? AUTOPILOT_GATE_LOOKAHEAD_U
          : CONFIG.ai.gateLookaheadU
        : this.preset.itemIQ === 'sensible'
          ? CONFIG.ai.gateLookaheadU * 0.45
          : 0;
    if (lookaheadU <= 0) return null;
    const hazards = this.options.hazards?.();
    if (!hazards) return null;
    // Boost-aware (M12): boost pads and Nitro pin effMax at 1.35x top
    // speed regardless of any throttle cap, so while boosted the arrival
    // is planned at boost speed - engaging the brake earlier is the only
    // way the open-time math still holds when a pad fires close to a gate.
    const speed = Math.max(
      Math.abs(kart.speed),
      kart.boosting ? CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier : 0,
      8,
    );
    let cap: number | null = null;
    for (const h of hazards) {
      if (h.opensInSec === undefined && h.closesInSec === undefined) continue;
      if (Math.abs(h.y - kart.y) > 2.5) continue; // other deck (M12)
      // Path distance along the lap, not the Euclidean projection: a
      // gate around a bend projects poorly (or even behind the local
      // tangent), and must be braked for before it comes into view.
      const forward =
        h.t !== undefined
          ? loopDelta(n.t, h.t) * this.options.track.lengthU
          : (h.x - kart.x) * n.tangent.x + (h.z - kart.z) * n.tangent.z;
      if (forward <= 0 || forward > lookaheadU) continue;
      const arrival = forward / speed;
      // Time from now until the gate is open and stays open past our
      // arrival: already open, opening in time, or reopening after a
      // close that would catch us.
      let opensIn: number;
      if (h.opensInSec !== undefined) {
        opensIn = h.opensInSec;
      } else if (h.closesInSec! < arrival) {
        opensIn = h.closesInSec! + CONFIG.hazards.gateClosedFrac * CONFIG.hazards.gatePeriodSec;
      } else {
        continue; // open through our arrival: keep the hammer down
      }
      if (arrival >= opensIn + CONFIG.ai.gateArriveMarginSec) continue;
      // Aim to arrive comfortably after the open (M12): the brake/coast
      // cap oscillates around the target speed, and a thin margin turns
      // that jitter into arriving a tick before the gate opens. The
      // guard above uses the same margin - an arrival inside it still
      // touches the gate's contact zone (gateZoneHalfU before the
      // plane), so it must brake, not "keep the hammer down" (M17).
      const targetSpeed = forward / (opensIn + CONFIG.ai.gateArriveMarginSec);
      // A near standstill costs more than the hit does - but the bar is
      // low (M12): a spin-out freezes the kart and restarts it from a
      // crawl anyway, so braking hard to a third of top speed still beats
      // ploughing in. Path-distance lookahead (90 u) leaves enough road
      // to make that braking reliable.
      if (targetSpeed < CONFIG.kart.maxSpeed * 0.3) continue;
      if (targetSpeed >= Math.abs(kart.speed)) continue;
      // Well above the arrival speed: brake; nearly there: coast.
      cap = Math.min(cap ?? 1, Math.abs(kart.speed) > targetSpeed + 3 ? -1 : 0);
    }
    return cap;
  }

  /**
   * Sweeper timing (M12): a road-spanning tumbleweed crosses the whole
   * road plus its reach every half period, faster than any lane change
   * can buy room, so no lateral dodge is reliable - the skilled play
   * is crossing the anchor while the weed works the far side: delay
   * arrival into the next clean window with a mild brake, the same
   * trade gateThrottle makes for a closed gate. Anticipating drivers
   * never band-dodge a sweeper (hazardAvoidShift stands down for
   * them); this plan owns the crossing outright. Easy AI ('random')
   * never read the sweep and take the hit; a wait longer than ~1.35 s
   * costs more than the spin-out.
   */
  private sweeperThrottle(kart: Kart, n: RoutedNearest, lateral: number): number | null {
    if (this.preset.itemIQ === 'random') return null;
    const hazards = this.options.hazards?.();
    if (!hazards) return null;
    // Short-horizon speed estimate (M12): while accelerating (launch,
    // corner exit) a constant-current-speed arrival estimate lags the
    // real arrival, so the crossing window is judged at the wrong weed
    // phase - the start-line weed clips the reference at launch. Fold
    // in 1.5 s of the current acceleration, capped at the speed the
    // kart is actually heading for (boost max under boost, preset
    // cruise otherwise); braking keeps the plain current speed.
    const speedAbs = Math.abs(kart.speed);
    const accel = speedAbs - this.prevSpeedU;
    this.prevSpeedU = speedAbs;
    const cruise = kart.boosting
      ? CONFIG.kart.maxSpeed * CONFIG.race.boostSpeedMultiplier
      : CONFIG.kart.maxSpeed * this.preset.speedMul;
    const speed = Math.max(Math.min(speedAbs + Math.max(0, accel) * 1.5, cruise), 8);
    // Sight range mirrors gateThrottle's IQ tiering (M12): 'tactical'
    // (Hard, the reference) reads the sweep from far out and modulates
    // early; 'sensible' (Normal) only sees it late and stands on the
    // brakes - the lost momentum is part of what separates the
    // difficulties.
    const lookaheadU =
      this.preset.itemIQ === 'tactical'
        ? CONFIG.ai.gateLookaheadU
        : CONFIG.ai.gateLookaheadU * 0.45;
    let cap: number | null = null;
    for (const h of hazards) {
      if (h.predictLateral === undefined || h.t === undefined) continue;
      if (Math.abs(h.y - kart.y) > 2.5) continue; // other deck (M12)
      const forward = loopDelta(n.t, h.t) * this.options.track.lengthU;
      if (forward <= 0 || forward > lookaheadU) continue;
      const arrival = forward / speed;
      // Passing the anchor keeps the kart within contact range for
      // ~0.15 s; sweeperWindowSec guards the arrival estimate on both
      // sides, so the whole crossing window must clear the weed.
      const w = CONFIG.ai.sweeperWindowSec;
      const safe = h.radius + CONFIG.collision.radius + 0.8;
      // Window cleanliness is judged with an extra plan margin (M12):
      // the arrival estimate carries ~0.5 s of error (boost endings,
      // deceleration ramps), and at sweep speed that is several units
      // of weed phase. The margin also absorbs the live line-tracking
      // error: mid-dodge (sand strips shift the line by several units)
      // the kart is not yet ON the line the window is judged against,
      // and the plan must clear the weed of the kart it actually has.
      const trackErr = Math.abs(n.lateral - lateral);
      const planSafe = safe + CONFIG.ai.sweeperPlanMarginU + trackErr;
      const dirty = (t0: number): boolean => {
        for (let t = t0 - w; t <= t0 + w + 1e-9; t += 0.1) {
          if (Math.abs(h.predictLateral!(Math.max(0, t)) - lateral) < planSafe) return true;
        }
        return false;
      };
      // The timing brake owns this crossing outright for anticipating
      // drivers - hazardAvoidShift never band-dodges a sweeper for them
      // (see sweeperThrottle doc). A window clean at the line needs no
      // cap, so the brake plan alone covers partial sweepers too.
      if (!dirty(arrival)) continue;
      // Find the nearest later arrival with a clean window. The cap is
      // ~1.35 s: a road-spanning sweeper's clean windows alternate
      // every half period (2.5 s), so a shorter cap sometimes finds no
      // delay at all and the kart plows into the weed at speed - which
      // costs more than the wait (launch-line weed vs the reference).
      let delay = 0;
      let found = false;
      for (let d = 0.15; d <= 1.35 + 1e-9; d += 0.15) {
        if (!dirty(arrival + d)) {
          delay = d;
          found = true;
          break;
        }
      }
      if (!found) continue;
      const targetSpeed = forward / (arrival + delay + 0.15);
      if (targetSpeed < CONFIG.kart.maxSpeed * 0.3) continue;
      if (targetSpeed >= Math.abs(kart.speed)) continue;
      // Well above the arrival speed: brake; nearly there: coast.
      cap = Math.min(cap ?? 1, Math.abs(kart.speed) > targetSpeed + 3 ? -1 : 0);
    }
    return cap;
  }
}
