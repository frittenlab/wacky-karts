import { CONFIG } from '../config/sim';
import { clamp, damp, lerp, lerpAngle } from '../core/math';
import type { NearestPoint, TrackPoint } from '../track/spline';
import type { OffroadSurface } from '../track/TrackDef';
import type { ForkInfo, RoutedNearest } from '../track/TrackQuery';
import { surfaceHeightAt } from '../track/surface';
import { DriftCharge } from './drift';
import { NEUTRAL_STATS, type ResolvedStats } from './roster';
import type { ItemType } from '../items/rollTable';

/** Per-tick control input for one kart, produced by a controller. */
export interface KartInput {
  /** -1 (brake/reverse) .. 0 .. 1 (accelerate). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  drift: boolean;
  useItem: boolean;
  /** Max-speed scale for this tick (AI rubber-banding); default 1. */
  speedScale?: number;
}

/** Anything that can drive a kart: the player or an AI (M4). */
export interface KartController {
  update(dt: number): KartInput;
}

/** The slice of track data kart physics needs (implemented by TrackQuery.ts). */
export interface TrackQuery {
  /** Route-aware nearest point: main loop = route 0, branches above (M11). */
  nearest(x: number, z: number, hint?: number, y?: number): RoutedNearest;
  readonly offroadSpeedFactor: number;
  /** Surface beyond the road edge (M9): drives the kart's ground height. */
  readonly offroadSurface: OffroadSurface;
  /** Total arc length of the loop (u). */
  readonly lengthU: number;
  /** Point on the centre line at arc position t of a route (M9, M11). */
  pointAt(t: number, route?: number): TrackPoint;
  /** True when a boost pad (§4.4) covers arc position t on the route. */
  boostPadAt(t: number, route?: number): boolean;
  /** True when a jump-ramp launch lip (§4.4) covers arc position t. */
  jumpRampAt(t: number, route?: number): boolean;
  /** True when walls line the track at t; false in no-wall gaps (§4.4). */
  wallAt(t: number, route?: number): boolean;
  /** Number of routable splines: 1 + alternative routes (M11). */
  readonly routeCount: number;
  /** Speed factor for driving on a route's road (grass/sand, M11). */
  routeSpeedFactor(route: number): number;
  /** The next fork ahead of main-route t (M11 AI route choice). */
  nextFork(t: number): ForkInfo | null;
  /** Point `distU` ahead of t along a route (M11 AI route choice). */
  pointAhead(t: number, distU: number, route?: number): TrackPoint;
  /**
   * Move back `distU` along a route from t (M11 respawn planning): stays on
   * the branch, dropping to the main loop before the fork if it runs off
   * the branch start.
   */
  pullBack(t: number, route: number, distU: number): { t: number; route: number };
  /**
   * Drivable-patch height of the sample `offset` steps along the route
   * from a query's sample, at (x, z): reads the flanking sample directly,
   * without re-associating (the surface is piecewise per sample, M11).
   * Null when the offset runs off an open branch's end.
   */
  patchSurfaceAt(n: RoutedNearest, x: number, z: number, offset: number): number | null;
}

export interface KartOptions {
  id: number;
  name: string;
  /** M14 character/kart stats; omitted = pre-M14 neutral physics. */
  stats?: ResolvedStats;
}

export interface KartRenderState {
  x: number;
  y: number;
  z: number;
  heading: number;
  steerAngle: number;
} /**
 * Arcade kart physics (PLAN.md §4.2). Pure simulation state - no three.js.
 *
 * The kart stores its previous-tick position so the renderer can interpolate
 * with the fixed-timestep alpha.
 */
export class Kart {
  readonly id: number;
  readonly name: string;
  /**
   * M14 character/kart physics multipliers. Read-only after
   * construction; the neutral default keeps pre-M14 behaviour for
   * every stats-less Kart (all M1-M13 tests).
   */
  readonly stats: ResolvedStats;

  x = 0;
  y = 0;
  z = 0;
  /** Heading in radians; forward = (sin h, 0, cos h). */
  heading = 0;
  /** Forward speed (u/s); negative when reversing. */
  speed = 0;
  /** Sideways speed along the kart's right axis (u/s). */
  lateralVel = 0;
  /** Smoothed steering angle, [-1, 1]. */
  steerAngle = 0;
  offRoad = false;
  airborne = false;
  /** True while falling off the track into a no-wall gap (§4.4). */
  falling = false;
  /** Seconds spent falling so far (drives the M9 rescue timing). */
  fallElapsed = 0;
  /** Tumble rotation accumulated while falling (rad); the render layer reads it. */
  tumbleAngle = 0;
  /** Arc position t where the kart fell; Race plans the respawn from it (M9). */
  fallT = 0;
  /** Remaining post-respawn invulnerability (s, M9): blinking, no hits/pushes. */
  invulnTimer = 0;
  /**
   * Ground pitch for the render layer (rad, nose-up positive): slope of the
   * surface actually driven over this tick (M9 cause #5).
   */
  groundPitch = 0;
  /**
   * Ground roll for the render layer (rad, M11): road banking at the
   * driven-over sample; positive raises the left edge.
   */
  groundRoll = 0;
  /**
   * Route the kart is currently driving (M11): 0 = main loop, i = the
   * (i-1)-th alternative route. Updated every tick from the nearest query;
   * Race reads it for route-aware respawn planning.
   */
  routeIndex = 0;

  /** Vertical velocity while airborne (u/s). */
  private vy = 0;
  /** Remaining respawn delay after falling off (s; 0 = active). */
  private respawnTimer = 0;
  /** Where the kart reappears once the respawn delay elapses. */
  private respawnX = 0;
  private respawnY = 0;
  private respawnZ = 0;
  private respawnHeading = 0;
  /** Nearest-sample hint at the respawn point (M9: no global rescan there). */
  private respawnIndex = 0;
  /** Route the respawn point sits on (M11 branches). */
  private respawnRoute = 0;
  /** Road height at the point the kart fell from (rescue drop check, M9). */
  private fallRoadY = 0;
  /** Ramp-zone latch: launch only when entering the zone, not every tick. */
  private wasInRampZone = false;
  /**
   * Cooldown between wall-hit speed cuts (M11 play-test fix): a kart
   * leaning on the wall must not re-cut every tick and grind to a halt.
   */
  private wallHitCooldown = 0;

  // --- Per-tick event flags (read by audio / Race; cleared each update) ---
  /** Launched off a jump ramp this tick (§4.4). */
  justLaunched = false;
  /** Touched down this tick. */
  justLanded = false;
  /** Started falling off the track this tick (§4.4). */
  justFell = false;
  /** Respawned on track this tick (§4.4). */
  justRespawned = false;
  /** Caught a boost pad (or fired a mini-turbo) this tick. */
  justBoosted = false;

  /** Held item; mutated by items/ItemSystem, read by HUD and AI (§4.3). */
  item: ItemType | null = null;
  /** Uses left (Triple Nitro has 3). */
  itemUses = 0;
  /** Remaining item-roll animation time; the item is usable at 0. */
  itemRollTimer = 0;
  /** Remaining spin-out time (hit by Oil Slick / orb / track hazard). */
  private spinTimer = 0;
  /** Total length of the current spin-out, for the phase (M11 hazards). */
  private spinTotalSec: number = CONFIG.items.spinOutSec;
  /** Remaining Storm Cloud slow time. */
  private stormTimer = 0;
  /** Remaining Shield Bubble time; absorbs exactly one hit. */
  private shieldTimer = 0;

  /** Remaining boost time (s); boosted karts exceed normal top speed. */
  private boostTimer = 0;
  /** Drift + mini-turbo charge state (PLAN.md §4.2); built per stats. */
  private readonly drift: DriftCharge;

  /** Hint for the nearest-point query; updated every tick. */
  private nearestIndex = 0;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private prevHeading = 0;

  /**
   * Read-only view of the nearest-sample hint: the kart's associated
   * route frame. Tests use it to measure containment in the same frame
   * the kart is simulated in (stacked decks resolve wrongly without it).
   */
  get nearestHint(): number {
    return this.nearestIndex;
  }

  constructor(options: KartOptions) {
    this.id = options.id;
    this.name = options.name;
    this.stats = options.stats ?? NEUTRAL_STATS;
    // Higher handling charges mini-turbos faster (M14): charge times
    // shrink by the drift-charge multiplier.
    const charge = CONFIG.drift.levelChargeSec;
    this.drift = new DriftCharge(
      [
        charge[0]! / this.stats.driftChargeMul,
        charge[1]! / this.stats.driftChargeMul,
        charge[2]! / this.stats.driftChargeMul,
      ],
      CONFIG.drift.levelBoostSec,
      CONFIG.drift.minSpeedRatio,
      CONFIG.drift.minSteer,
    );
  }

  /** Grant (or extend) a boost, e.g. countdown start boost or mini-turbo. */
  boost(seconds: number): void {
    this.boostTimer = Math.max(this.boostTimer, seconds);
    this.justBoosted = true;
  }

  get boosting(): boolean {
    return this.boostTimer > 0;
  }

  /** True while a drift is being held. */
  get drifting(): boolean {
    return this.drift.active;
  }

  /** Current mini-turbo level (0-3); sparks appear from level 1. */
  get driftLevel(): number {
    return this.drift.level;
  }

  /** Locked drift direction: +1 right, -1 left, 0 not drifting. */
  get driftDirection(): number {
    return this.drift.direction;
  }

  /** Charge progress towards level 3, in [0, 1]. */
  get driftCharge(): number {
    return this.drift.chargeFraction;
  }

  /** True while spun out: no control, strong drag, visual spin (§4.3). */
  get spinning(): boolean {
    return this.spinTimer > 0;
  }

  /** Spin-out progress in [0, 1]; the render layer spins the model. */
  get spinPhase(): number {
    if (this.spinTimer <= 0) return 0;
    return 1 - this.spinTimer / this.spinTotalSec;
  }

  /** True while a Shield Bubble is up; it absorbs exactly one hit. */
  get shielded(): boolean {
    return this.shieldTimer > 0;
  }

  /** True while slowed by a Storm Cloud. */
  get stormSlowed(): boolean {
    return this.stormTimer > 0;
  }

  /** True while waiting to respawn after falling off (§4.4). */
  get respawning(): boolean {
    return this.respawnTimer > 0;
  }

  /** True while blink-invulnerable after a respawn (M9). */
  get invulnerable(): boolean {
    return this.invulnTimer > 0;
  }

  /** Where the kart will reappear, for the rescue-beam effect (M9); null while active. */
  get respawnTarget(): { x: number; y: number; z: number } | null {
    return this.respawnTimer > 0 ? { x: this.respawnX, y: this.respawnY, z: this.respawnZ } : null;
  }

  /** Seconds left on the respawn delay (0 while active); drives the fade. */
  get respawnRemaining(): number {
    return this.respawnTimer;
  }

  /**
   * Spin the kart out (Oil Slick / orb hit / M11 track hazard). The default
   * length is the item spin-out; track hazards pass their own (0.5 s,
   * §4.4). Re-hits extend nothing.
   */
  spinOut(durationSec: number = CONFIG.items.spinOutSec): void {
    if (this.spinTimer <= 0) {
      this.spinTimer = durationSec;
      this.spinTotalSec = durationSec;
    }
  }

  /** Raise a Shield Bubble for CONFIG.items.shieldSec. */
  activateShield(): void {
    this.shieldTimer = CONFIG.items.shieldSec;
  }

  /** Apply the Storm Cloud slow. */
  stormSlow(): void {
    this.stormTimer = CONFIG.items.stormDurationSec;
  }

  /**
   * Register an incoming hit. Returns true when it lands; a standing Shield
   * Bubble absorbs the hit instead (and is consumed). A blink-invulnerable
   * kart (just respawned, M9) cannot be hit at all.
   */
  tryHit(): boolean {
    if (this.invulnTimer > 0) return false;
    if (this.shieldTimer > 0) {
      this.shieldTimer = 0;
      return false;
    }
    return true;
  }

  /** Drop the held item (called by items/ItemSystem after use). */
  consumeItem(): void {
    this.item = null;
    this.itemUses = 0;
  }

  /**
   * Place the kart (e.g. on the start grid) without interpolating.
   * `nearestIndex` seeds the track-section hint so the first tick after
   * placement does not need a global nearest rescan (M9). The default -1
   * means no hint: the first query then runs the global route-aware scan,
   * which associates a kart placed on an alternative route correctly
   * (M11) - a hard-coded main-route sample 0 would pin a branch spawn to
   * the main loop.
   */
  resetTo(x: number, y: number, z: number, heading: number, nearestIndex = -1): void {
    this.x = x;
    this.y = y;
    this.z = z;
    this.heading = heading;
    this.speed = 0;
    this.lateralVel = 0;
    this.steerAngle = 0;
    this.boostTimer = 0;
    this.drift.reset();
    this.item = null;
    this.itemUses = 0;
    this.itemRollTimer = 0;
    this.spinTimer = 0;
    this.stormTimer = 0;
    this.shieldTimer = 0;
    this.clearVertical();
    this.prevX = x;
    this.prevY = y;
    this.prevZ = z;
    this.prevHeading = heading;
    this.nearestIndex = nearestIndex;
    this.routeIndex = 0;
    this.groundPitch = 0;
    this.groundRoll = 0;
  }

  /** Reset vertical + respawn state (shared by resetTo and respawning). */
  private clearVertical(): void {
    this.vy = 0;
    this.airborne = false;
    this.falling = false;
    this.fallElapsed = 0;
    this.tumbleAngle = 0;
    this.respawnTimer = 0;
    this.invulnTimer = 0;
    this.wasInRampZone = false;
    this.wallHitCooldown = 0;
    this.justLaunched = false;
    this.justLanded = false;
    this.justFell = false;
    this.justRespawned = false;
    this.justBoosted = false;
  }

  /**
   * Override the respawn placement (M9): Race computes the last-checkpoint
   * respawn point and injects it here while the kart is still falling or
   * waiting; without an override the kart reappears at the fall point.
   * `route` keeps the respawn on the branch the kart fell from (M11).
   */
  setRespawnPoint(
    x: number,
    y: number,
    z: number,
    heading: number,
    nearestIndex: number,
    route = 0,
  ): void {
    this.respawnX = x;
    this.respawnY = y;
    this.respawnZ = z;
    this.respawnHeading = heading;
    this.respawnIndex = nearestIndex;
    this.respawnRoute = route;
  }

  /**
   * Respawn placement (§4.4): like resetTo but keeps the held item and any
   * standing shield, and zeroes speed (the fall's speed penalty).
   */
  private placeAt(x: number, y: number, z: number, heading: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
    this.heading = heading;
    this.speed = 0;
    this.lateralVel = 0;
    this.steerAngle = 0;
    this.boostTimer = 0;
    this.spinTimer = 0;
    this.drift.reset();
    this.clearVertical();
    this.prevX = x;
    this.prevY = y;
    this.prevZ = z;
    this.prevHeading = heading;
    this.nearestIndex = this.respawnIndex;
    this.routeIndex = this.respawnRoute;
  }

  /** Advance the simulation by one fixed tick. */
  update(dt: number, input: KartInput, track: TrackQuery): void {
    // Snapshot for render interpolation.
    this.prevX = this.x;
    this.prevY = this.y;
    this.prevZ = this.z;
    this.prevHeading = this.heading;

    // Per-tick event flags (audio / effects read these between ticks).
    this.justLaunched = false;
    this.justLanded = false;
    this.justFell = false;
    this.justRespawned = false;
    this.justBoosted = false;

    // --- Item effects (§4.3; state mutated by items/ItemSystem) ------------
    if (this.spinTimer > 0) this.spinTimer = Math.max(0, this.spinTimer - dt);
    if (this.stormTimer > 0) this.stormTimer = Math.max(0, this.stormTimer - dt);
    if (this.shieldTimer > 0) this.shieldTimer = Math.max(0, this.shieldTimer - dt);
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);

    // --- Respawn after falling off (§4.4) ----------------------------------
    // The kart is frozen (and hidden by the renderer) until the delay ends.
    if (this.respawnTimer > 0) {
      this.respawnTimer = Math.max(0, this.respawnTimer - dt);
      if (this.respawnTimer === 0) {
        this.placeAt(this.respawnX, this.respawnY, this.respawnZ, this.respawnHeading);
        this.speed = CONFIG.fall.speedAfter;
        this.invulnTimer = CONFIG.fall.invulnSec;
        this.justRespawned = true;
      }
      return;
    }

    // While spun out or falling the kart has no control (M9: steering and
    // accelerating do nothing while falling).
    const spinning = this.spinTimer > 0;
    const uncontrollable = spinning || this.falling;
    const throttle = uncontrollable ? 0 : input.throttle;
    const steer = uncontrollable ? 0 : clamp(input.steer, -1, 1);

    // --- Drift (PLAN.md §4.2) ------------------------------------------------
    // A release this tick fires the mini-turbo boost for the level reached.
    const speedRatio = Math.abs(this.speed) / (CONFIG.kart.maxSpeed * this.stats.speedMul);
    const release = this.drift.update(dt, uncontrollable ? false : input.drift, steer, speedRatio);
    // A spin-out cancels the drift without paying out its mini-turbo.
    if (release && release.boostSec > 0 && !spinning) this.boost(release.boostSec);
    const drifting = this.drifting;

    // --- Steering ---------------------------------------------------------
    // Convention: steer +1 = right, -1 = left. Positive yaw (heading increase)
    // rotates the forward vector to the LEFT in this coordinate frame, so the
    // yaw rate is negated.
    this.steerAngle = damp(this.steerAngle, steer, CONFIG.kart.steerResponse, dt);
    const speedAbs = Math.abs(this.speed);
    const authority =
      (clamp(speedAbs / CONFIG.kart.steerSpeedRampup, 0, 1) /
        (1 + speedAbs / CONFIG.kart.turnDampSpeed)) *
      (this.airborne ? CONFIG.kart.airSteerMul : 1);
    const dir = this.speed >= 0 ? 1 : -1;
    const turnRate =
      CONFIG.kart.turnRate * this.stats.turnMul * (drifting ? CONFIG.drift.turnRateMul : 1);
    this.heading -= this.steerAngle * turnRate * authority * dir * dt;

    // --- Surface ----------------------------------------------------------
    // Height (y) only steers the nearest-point search while airborne
    // (stacked decks resolve by height). A grounded kart queries in 2D:
    // feeding back the y the ground clamp just set makes the sample choice
    // on cost-equidistant patch boundaries depend on which patch won last
    // tick, dithering the association (M11 upper switchbacks, M12 dune
    // ledge) - the true fix behind M17's tightened containment oracle.
    // The hinted search's continuity weighting alone keeps a kart on the
    // correct deck at self-crossings.
    let nearest = track.nearest(
      this.x,
      this.z,
      this.nearestIndex,
      this.airborne ? this.y : undefined,
    );
    this.nearestIndex = nearest.index;
    this.routeIndex = nearest.route;
    const roadHalf = nearest.width / 2;
    this.offRoad = Math.abs(nearest.lateral) > roadHalf;
    const boostMul = this.boostTimer > 0 ? CONFIG.race.boostSpeedMultiplier : 1;
    const speedScale = clamp(input.speedScale ?? 1, 0, 2);
    // Heavy karts shrug off the Storm Cloud slow (M14 weight stat).
    const stormMul =
      this.stormTimer > 0 ? 1 - (1 - CONFIG.items.stormSlowFactor) / this.stats.weightMul : 1;
    // A route may itself slow the kart (grass/sand shortcut, M11 §4.4).
    const surfaceMul = this.offRoad
      ? track.offroadSpeedFactor
      : track.routeSpeedFactor(nearest.route);
    const effMax =
      CONFIG.kart.maxSpeed * this.stats.speedMul * boostMul * speedScale * stormMul * surfaceMul;

    // --- Longitudinal -----------------------------------------------------
    if (throttle > 0) {
      const ease = 1 - clamp(this.speed / Math.max(effMax, 0.01), 0, 1);
      this.speed += CONFIG.kart.engineAccel * this.stats.accelMul * ease * dt;
    } else if (throttle < 0) {
      if (this.speed > 0.1) {
        this.speed = Math.max(0, this.speed - CONFIG.kart.brakeDecel * dt);
      } else {
        this.speed = Math.max(
          -CONFIG.kart.reverseMaxSpeed,
          this.speed - CONFIG.kart.reverseAccel * dt,
        );
      }
    } else {
      const drag = CONFIG.kart.coastDrag * dt;
      this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), drag);
    }
    if (spinning) {
      // Light karts get dragged down harder by a spin-out (M14 weight).
      this.speed *= Math.exp(-(CONFIG.items.spinOutDrag / this.stats.weightMul) * dt);
    }
    // Off-road overspeed bleeds off quickly instead of clamping instantly.
    if (this.speed > effMax) {
      this.speed = Math.max(effMax, this.speed - CONFIG.kart.offroadDrag * dt);
    }

    // --- Lateral grip -----------------------------------------------------
    const grip = CONFIG.kart.lateralGrip * (drifting ? CONFIG.drift.lateralGripMul : 1);
    this.lateralVel *= Math.exp(-grip * dt);

    // --- Integrate --------------------------------------------------------
    const fx = Math.sin(this.heading);
    const fz = Math.cos(this.heading);
    const rx = -fz;
    const rz = fx;
    this.x += (fx * this.speed + rx * this.lateralVel) * dt;
    this.z += (fz * this.speed + rz * this.lateralVel) * dt;

    // --- Ground height / vertical (jump ramps, falls; §4.4, M9) --------------
    nearest = track.nearest(this.x, this.z, this.nearestIndex, this.airborne ? this.y : undefined);
    this.nearestIndex = nearest.index;
    this.routeIndex = nearest.route;
    const roadHalfNow = nearest.width / 2;
    // Drivable surface at the current lateral offset: banked road plane on
    // the tarmac, terrain blend (or deck level) in the runoff (M9 cause #4,
    // M11 banking).
    const surfaceY = surfaceHeightAt(track.offroadSurface, nearest);

    // Ground pitch and roll for the render layer (M9 cause #5, M11): road
    // slope along the kart's travel direction, so the nose dips on descents
    // while driving forwards and flips when reversing along the tangent;
    // the roll follows the road banking.
    if (!this.airborne) {
      const tanH = Math.hypot(nearest.tangent.x, nearest.tangent.z) || 1;
      const align = (fx * nearest.tangent.x + fz * nearest.tangent.z) / tanH;
      this.groundPitch = Math.atan((nearest.tangent.y / tanH) * align);
      this.groundRoll = nearest.bank;
    }

    if (this.airborne) {
      this.vy -= CONFIG.kart.gravity * dt;
      this.y += this.vy * dt;
      if (this.falling) {
        // Tumble while falling; rescue after the tumble beat or a deep
        // enough drop, whichever comes first (M9).
        this.fallElapsed += dt;
        this.tumbleAngle += CONFIG.fall.tumbleSpeed * dt;
        if (
          this.fallElapsed >= CONFIG.fall.rescueSec ||
          this.y < this.fallRoadY - CONFIG.fall.dropDepth
        ) {
          this.beginRespawn();
        }
      } else if (this.vy < 0 && this.y <= surfaceY) {
        this.y = surfaceY;
        this.vy = 0;
        this.airborne = false;
        this.justLanded = true;
      }
    } else {
      this.y = surfaceY;

      // Jump ramps: launch when entering the lip zone (latched, so a kart
      // sitting on the lip does not re-launch every tick), and only with
      // enough speed - a standstill kart must not hop off the minVy floor
      // (M9).
      const inRamp =
        track.jumpRampAt(nearest.t, nearest.route) &&
        Math.abs(nearest.lateral) <= roadHalfNow * CONFIG.ramps.widthFrac;
      if (inRamp && !this.wasInRampZone && Math.abs(this.speed) >= CONFIG.ramps.minLaunchSpeed) {
        this.vy = clamp(
          Math.abs(this.speed) * CONFIG.ramps.launchFactor,
          CONFIG.ramps.minVy,
          CONFIG.ramps.maxVy,
        );
        this.airborne = true;
        this.justLaunched = true;
      }
      this.wasInRampZone = inRamp;

      // Boost pads (§4.4): refreshing the timer each tick makes the boost
      // outlast the pad by exactly CONFIG.pads.boostSec.
      const onPad =
        track.boostPadAt(nearest.t, nearest.route) &&
        Math.abs(nearest.lateral) <= roadHalfNow * CONFIG.pads.widthFrac;
      if (onPad) this.boost(CONFIG.pads.boostSec);
    }

    // No-wall gaps (§4.4, M9): past the road edge (plus a small lip) there is
    // nothing to stop for - the kart tumbles and falls. Checked whether the
    // kart is grounded or airborne, so ramp jumps over a gap edge also fall.
    if (
      !this.falling &&
      !track.wallAt(nearest.t, nearest.route) &&
      Math.abs(nearest.lateral) > roadHalfNow + CONFIG.fall.edgeMargin
    ) {
      this.falling = true;
      this.fallElapsed = 0;
      this.fallT = nearest.t;
      this.fallRoadY = nearest.pos.y;
      this.airborne = true;
      this.justFell = true;
      // Default respawn: the fall point on the centre line. Race overrides
      // this with the last-checkpoint point while the kart tumbles (M9).
      this.setRespawnPoint(
        nearest.pos.x,
        nearest.pos.y,
        nearest.pos.z,
        Math.atan2(nearest.tangent.x, nearest.tangent.z),
        nearest.index,
        nearest.route,
      );
    }

    // --- Walls (PLAN.md §4.2, M9) --------------------------------------------
    // The wall line holds on walled sections whether the kart is grounded or
    // airborne: ramp launches used to fly over the boundary and land outside
    // (M9 root cause #2). No-wall sections are handled by the fall above.
    const boundary = roadHalfNow + CONFIG.track.wallMargin;
    if (
      !this.falling &&
      track.wallAt(nearest.t, nearest.route) &&
      Math.abs(nearest.lateral) > boundary
    ) {
      if (this.airborne) {
        // Position clamp plus outward-velocity reflection (no speed cut:
        // grinding along the top of a wall should not brake a jump).
        // Like resolveWallHit, pull back along the normal so along-wall
        // progress survives the clamp.
        const sign = Math.sign(nearest.lateral);
        const over = Math.abs(nearest.lateral) - boundary;
        this.x -= nearest.normal.x * sign * over;
        this.z -= nearest.normal.z * sign * over;
        let vx = fx * this.speed + rx * this.lateralVel;
        let vz = fz * this.speed + rz * this.lateralVel;
        const vn = vx * nearest.normal.x + vz * nearest.normal.z;
        if (vn * sign > 0) {
          const k = 1 + CONFIG.kart.wallRestitution;
          vx -= k * vn * nearest.normal.x;
          vz -= k * vn * nearest.normal.z;
        }
        this.speed = vx * fx + vz * fz;
        this.lateralVel = vx * rx + vz * rz;
      } else {
        this.resolveWallHit(nearest, surfaceY, boundary, fx, fz, rx, rz);
      }
    }

    this.boostTimer = Math.max(0, this.boostTimer - dt);
    this.wallHitCooldown = Math.max(0, this.wallHitCooldown - dt);
  }

  /** Freeze the kart and start the fade/beam beat before reappearing (M9). */
  private beginRespawn(): void {
    this.respawnTimer = Math.max(0, CONFIG.fall.totalSec - CONFIG.fall.rescueSec);
    this.falling = false;
    this.airborne = false;
    this.vy = 0;
    this.speed = 0;
    this.lateralVel = 0;
  }

  /**
   * Re-clamp the kart inside the wall lines after kart-vs-kart pushes (M9
   * root-cause #5 hardening). Cheap: the nearest hint is warm.
   */
  enforceWalls(track: TrackQuery): void {
    if (this.airborne || this.falling || this.respawning) return;
    // Grounded 2D query (see the surface section in update): no y feedback.
    const nearest = track.nearest(this.x, this.z, this.nearestIndex, undefined);
    this.nearestIndex = nearest.index;
    this.routeIndex = nearest.route;
    if (!track.wallAt(nearest.t, nearest.route)) return;
    const boundary = nearest.width / 2 + CONFIG.track.wallMargin;
    if (Math.abs(nearest.lateral) <= boundary) return;
    const fx = Math.sin(this.heading);
    const fz = Math.cos(this.heading);
    this.resolveWallHit(
      nearest,
      surfaceHeightAt(track.offroadSurface, nearest),
      boundary,
      fx,
      fz,
      -fz,
      fx,
    );
  }

  /**
   * Push the kart back inside the wall line and deflect its velocity
   * (§4.2): the outward component is reflected, so an angled hit slides
   * along the wall, and the kart's nose is realigned with the slide so
   * it keeps racing instead of grinding nose-first into the barrier.
   * Speed loss is a one-time cut scaled by the impact angle - grazing
   * contact costs (almost) nothing, and only a near head-on hit (impact
   * angle above CONFIG.kart.wallHeadOnAngle) nearly stops the kart.
   */
  private resolveWallHit(
    nearest: NearestPoint,
    groundY: number,
    boundary: number,
    fx: number,
    fz: number,
    rx: number,
    rz: number,
  ): void {
    const sign = Math.sign(nearest.lateral);
    // Pull back onto the wall line along the outward normal, keeping the
    // kart's own along-wall position. Teleporting to the sample's wall
    // point instead would erase forward progress every tick and pin any
    // kart that leans on the barrier (M11 play-test fix).
    const over = Math.abs(nearest.lateral) - boundary;
    this.x -= nearest.normal.x * sign * over;
    this.z -= nearest.normal.z * sign * over;
    this.y = groundY;

    // World velocity.
    let vx = fx * this.speed + rx * this.lateralVel;
    let vz = fz * this.speed + rz * this.lateralVel;

    // Outward wall normal and the velocity component driving into it: ~0
    // while sliding along the wall, large on a real hit.
    const nx = nearest.normal.x * sign;
    const nz = nearest.normal.z * sign;
    const vn = vx * nx + vz * nz;
    if (vn > 0) {
      const speed = Math.hypot(vx, vz);
      // Impact angle off the wall plane: 0 = grazing, ~pi/2 = head-on.
      const impact = Math.asin(Math.min(vn / Math.max(speed, 1e-6), 1));
      let loss = 0;
      if (impact >= CONFIG.kart.wallHeadOnAngle) {
        // Near head-on: nearly stop. No cooldown needed - only the tiny
        // tangential component survives the deflection below.
        loss = CONFIG.kart.wallSpeedCut;
      } else if (this.wallHitCooldown <= 0) {
        // Angled hit: a one-time scrape cut scaled by the impact angle;
        // repeated grinding contact waits out the cooldown.
        loss = CONFIG.kart.wallSlideSpeedLoss * (impact / CONFIG.kart.wallHeadOnAngle);
        this.wallHitCooldown = CONFIG.kart.wallHitCooldownSec;
      }

      // Deflect: reflect the outward component back into the track.
      const k = 1 + CONFIG.kart.wallRestitution;
      vx -= k * vn * nx;
      vz -= k * vn * nz;
      vx *= 1 - loss;
      vz *= 1 - loss;

      if (speed > 1) {
        // Slide (§4.2): realign the nose along the wall tangent, in the
        // direction the kart was travelling, so it keeps racing along the
        // barrier instead of grinding nose-first into it. On a head-on
        // hit the surviving tangential speed is near zero - the "nearly
        // stops" case - but the kart keeps full steering authority to
        // pull away, and a player leaning on the barrier still slides
        // forward (M11 play-test fix).
        const tl = Math.hypot(nearest.tangent.x, nearest.tangent.z) || 1;
        let tx = nearest.tangent.x / tl;
        let tz = nearest.tangent.z / tl;
        if (tx * fx + tz * fz < 0) {
          tx = -tx;
          tz = -tz;
        }
        this.heading = Math.atan2(tx, tz);
        const nfx = Math.sin(this.heading);
        const nfz = Math.cos(this.heading);
        this.speed = vx * nfx + vz * nfz;
        this.lateralVel = vx * -nfz + vz * nfx;
        return;
      }
    }

    this.speed = vx * fx + vz * fz;
    this.lateralVel = vx * rx + vz * rz;
  }

  /**
   * Deflect the kart's velocity off a solid structure (§4.2, M11
   * play-test fix): HazardSystem pushes the kart out of the shape and
   * calls this with the contact normal (pointing from the solid toward
   * the kart). The into-solid velocity component is reflected, so an
   * angled hit slides along the face - without this a full-throttle
   * kart kept re-entering the shape every tick and could thread
   * through the joints between neighbouring wall segments. Grounded
   * karts above crawling speed get their nose realigned along the face
   * tangent so they keep racing along the structure. Speed loss stays
   * the caller's business (cooldown-gated one-time cut).
   */
  deflectFromSolid(nx: number, nz: number, tangentX: number, tangentZ: number): void {
    const fx = Math.sin(this.heading);
    const fz = Math.cos(this.heading);
    const rx = -fz;
    const rz = fx;
    let vx = fx * this.speed + rx * this.lateralVel;
    let vz = fz * this.speed + rz * this.lateralVel;
    const vn = vx * nx + vz * nz;
    if (vn < 0) {
      const k = 1 + CONFIG.kart.wallRestitution;
      vx -= k * vn * nx;
      vz -= k * vn * nz;
      const speed = Math.hypot(vx, vz);
      if (!this.airborne && speed > 1) {
        // Slide along the face, in the direction the kart was travelling.
        const tl = Math.hypot(tangentX, tangentZ) || 1;
        let tx = tangentX / tl;
        let tz = tangentZ / tl;
        if (tx * fx + tz * fz < 0) {
          tx = -tx;
          tz = -tz;
        }
        this.heading = Math.atan2(tx, tz);
        const nfx = Math.sin(this.heading);
        const nfz = Math.cos(this.heading);
        this.speed = vx * nfx + vz * nfz;
        this.lateralVel = vx * -nfz + vz * nfx;
        return;
      }
    }
    this.speed = vx * fx + vz * fz;
    this.lateralVel = vx * rx + vz * rz;
  }

  /** Interpolated state for rendering between the last two ticks. */
  renderState(alpha: number): KartRenderState {
    return {
      x: lerp(this.prevX, this.x, alpha),
      y: lerp(this.prevY, this.y, alpha),
      z: lerp(this.prevZ, this.z, alpha),
      heading: lerpAngle(this.prevHeading, this.heading, alpha),
      steerAngle: this.steerAngle,
    };
  }
}
