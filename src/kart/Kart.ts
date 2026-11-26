import { CONFIG } from '../config';
import { clamp, damp, lerp, lerpAngle } from '../core/math';
import type { NearestPoint } from '../track/spline';
import { DriftCharge } from './drift';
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
  nearest(x: number, z: number, hint?: number): NearestPoint;
  readonly offroadSpeedFactor: number;
  /** True when a boost pad (§4.4) covers arc position t. */
  boostPadAt(t: number): boolean;
  /** True when a jump-ramp launch lip (§4.4) covers arc position t. */
  jumpRampAt(t: number): boolean;
  /** True when walls line the track at t; false in no-wall gaps (§4.4). */
  wallAt(t: number): boolean;
}

export interface KartOptions {
  id: number;
  name: string;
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

  /** Vertical velocity while airborne (u/s). */
  private vy = 0;
  /** Remaining respawn delay after falling off (s; 0 = active). */
  private respawnTimer = 0;
  /** Where the kart reappears once the respawn delay elapses. */
  private respawnX = 0;
  private respawnY = 0;
  private respawnZ = 0;
  private respawnHeading = 0;
  /** Ramp-zone latch: launch only when entering the zone, not every tick. */
  private wasInRampZone = false;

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
  /** Remaining spin-out time (hit by Oil Slick / orb). */
  private spinTimer = 0;
  /** Remaining Storm Cloud slow time. */
  private stormTimer = 0;
  /** Remaining Shield Bubble time; absorbs exactly one hit. */
  private shieldTimer = 0;

  /** Remaining boost time (s); boosted karts exceed normal top speed. */
  private boostTimer = 0;
  /** Drift + mini-turbo charge state (PLAN.md §4.2). */
  private readonly drift = new DriftCharge(
    CONFIG.drift.levelChargeSec,
    CONFIG.drift.levelBoostSec,
    CONFIG.drift.minSpeedRatio,
    CONFIG.drift.minSteer,
  );

  /** Hint for the nearest-point query; updated every tick. */
  private nearestIndex = 0;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private prevHeading = 0;

  constructor(options: KartOptions) {
    this.id = options.id;
    this.name = options.name;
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
    return 1 - this.spinTimer / CONFIG.items.spinOutSec;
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

  /** Spin the kart out (Oil Slick / orb hit). Re-hits extend nothing. */
  spinOut(): void {
    if (this.spinTimer <= 0) this.spinTimer = CONFIG.items.spinOutSec;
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
   * Bubble absorbs the hit instead (and is consumed).
   */
  tryHit(): boolean {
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

  /** Place the kart (e.g. on the start grid) without interpolating. */
  resetTo(x: number, y: number, z: number, heading: number): void {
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
    this.nearestIndex = 0;
  }

  /** Reset vertical + respawn state (shared by resetTo and respawning). */
  private clearVertical(): void {
    this.vy = 0;
    this.airborne = false;
    this.falling = false;
    this.respawnTimer = 0;
    this.wasInRampZone = false;
    this.justLaunched = false;
    this.justLanded = false;
    this.justFell = false;
    this.justRespawned = false;
    this.justBoosted = false;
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
    this.nearestIndex = 0;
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

    // --- Respawn after falling off (§4.4) ----------------------------------
    // The kart is frozen (and hidden by the renderer) until the delay ends.
    if (this.respawnTimer > 0) {
      this.respawnTimer = Math.max(0, this.respawnTimer - dt);
      if (this.respawnTimer === 0) {
        this.placeAt(this.respawnX, this.respawnY, this.respawnZ, this.respawnHeading);
        this.speed = CONFIG.fall.speedAfter;
        this.justRespawned = true;
      }
      return;
    }

    // While spun out the kart has no control and bleeds speed hard.
    const spinning = this.spinTimer > 0;
    const throttle = spinning ? 0 : input.throttle;
    const steer = spinning ? 0 : clamp(input.steer, -1, 1);

    // --- Drift (PLAN.md §4.2) ------------------------------------------------
    // A release this tick fires the mini-turbo boost for the level reached.
    const speedRatio = Math.abs(this.speed) / CONFIG.kart.maxSpeed;
    const release = this.drift.update(dt, spinning ? false : input.drift, steer, speedRatio);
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
    const turnRate = CONFIG.kart.turnRate * (drifting ? CONFIG.drift.turnRateMul : 1);
    this.heading -= this.steerAngle * turnRate * authority * dir * dt;

    // --- Surface ----------------------------------------------------------
    let nearest = track.nearest(this.x, this.z, this.nearestIndex);
    this.nearestIndex = nearest.index;
    const roadHalf = nearest.width / 2;
    this.offRoad = Math.abs(nearest.lateral) > roadHalf;
    const boostMul = this.boostTimer > 0 ? CONFIG.race.boostSpeedMultiplier : 1;
    const speedScale = clamp(input.speedScale ?? 1, 0, 2);
    const stormMul = this.stormTimer > 0 ? CONFIG.items.stormSlowFactor : 1;
    const effMax =
      CONFIG.kart.maxSpeed *
      boostMul *
      speedScale *
      stormMul *
      (this.offRoad ? track.offroadSpeedFactor : 1);

    // --- Longitudinal -----------------------------------------------------
    if (throttle > 0) {
      const ease = 1 - clamp(this.speed / Math.max(effMax, 0.01), 0, 1);
      this.speed += CONFIG.kart.engineAccel * ease * dt;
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
      this.speed *= Math.exp(-CONFIG.items.spinOutDrag * dt);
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

    // --- Ground height / vertical (jump ramps, falls; §4.4) ----------------
    nearest = track.nearest(this.x, this.z, this.nearestIndex);
    this.nearestIndex = nearest.index;
    const roadHalfNow = nearest.width / 2;
    if (this.airborne) {
      this.vy -= CONFIG.kart.gravity * dt;
      this.y += this.vy * dt;
      // A falling kart is already below the road: it must not "land" on it.
      if (!this.falling && this.vy < 0 && this.y <= nearest.pos.y) {
        this.y = nearest.pos.y;
        this.vy = 0;
        this.airborne = false;
        this.justLanded = true;
      }
    } else {
      this.y = nearest.pos.y;

      // Jump ramps: launch when entering the lip zone (latched, so a kart
      // sitting on the lip does not re-launch every tick).
      const inRamp =
        track.jumpRampAt(nearest.t) &&
        Math.abs(nearest.lateral) <= roadHalfNow * CONFIG.ramps.widthFrac;
      if (inRamp && !this.wasInRampZone) {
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
        track.boostPadAt(nearest.t) &&
        Math.abs(nearest.lateral) <= roadHalfNow * CONFIG.pads.widthFrac;
      if (onPad) this.boost(CONFIG.pads.boostSec);

      // No-wall gaps (§4.4): beyond the road edge there is nothing to stop
      // for - the kart becomes airborne and falls.
      if (
        !track.wallAt(nearest.t) &&
        Math.abs(nearest.lateral) > roadHalfNow + CONFIG.track.wallMargin
      ) {
        this.airborne = true;
        this.falling = true;
        this.vy = 0;
        this.justFell = true;
      }
    }

    // Fell far enough below the road: schedule the respawn (§4.4).
    if (this.falling && this.y < nearest.pos.y - CONFIG.fall.depth) {
      this.respawnTimer = CONFIG.fall.respawnSec;
      this.respawnX = nearest.pos.x;
      this.respawnY = nearest.pos.y;
      this.respawnZ = nearest.pos.z;
      this.respawnHeading = Math.atan2(nearest.tangent.x, nearest.tangent.z);
      this.falling = false;
      this.airborne = false;
      this.vy = 0;
      this.speed = 0;
      this.lateralVel = 0;
    }

    // --- Walls (PLAN.md §4.2) ----------------------------------------------
    // Airborne karts fly over wall lines; landing outside pushes them back.
    const boundary = roadHalfNow + CONFIG.track.wallMargin;
    if (!this.airborne && Math.abs(nearest.lateral) > boundary) {
      this.resolveWallHit(nearest, boundary, fx, fz, rx, rz);
    }

    this.boostTimer = Math.max(0, this.boostTimer - dt);
  }

  /**
   * Push the kart back inside the wall line, reflect the velocity component
   * that points into the wall and cut speed by CONFIG.kart.wallSpeedCut.
   */
  private resolveWallHit(
    nearest: NearestPoint,
    boundary: number,
    fx: number,
    fz: number,
    rx: number,
    rz: number,
  ): void {
    const sign = Math.sign(nearest.lateral);
    // Push back onto the wall line.
    this.x = nearest.pos.x + nearest.normal.x * sign * boundary;
    this.z = nearest.pos.z + nearest.normal.z * sign * boundary;
    this.y = nearest.pos.y;

    // World velocity.
    let vx = fx * this.speed + rx * this.lateralVel;
    let vz = fz * this.speed + rz * this.lateralVel;

    // Reflect the component pointing out of the track.
    const vn = vx * nearest.normal.x + vz * nearest.normal.z;
    if (vn * sign > 0) {
      const k = 1 + CONFIG.kart.wallRestitution;
      vx -= k * vn * nearest.normal.x;
      vz -= k * vn * nearest.normal.z;
    }

    // Back to kart-local axes, with the speed cut applied to forward speed.
    this.speed = (vx * fx + vz * fz) * (1 - CONFIG.kart.wallSpeedCut);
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
