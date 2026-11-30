import { CONFIG } from '../config/sim';
import type { Kart, TrackQuery } from '../kart/Kart';
import type { Spline } from './spline';
import type { SolidShape } from './solids';
import type { OffroadSurface, TrackDef } from './TrackDef';
import { surfaceHeightAt } from './surface';
import { tInRange } from './TrackQuery';

/**
 * Track hazards (M11 §4.4), pure simulation like ItemSystem: hay bales
 * (static, slow on contact), sand pits (slow patches), tumbleweeds (roll
 * across the road, spin-out) and timed gates (moving barriers / laser
 * gates). All timing derives from race time plus per-hazard phases from the
 * track definition - never runtime randomness - so behaviour is
 * deterministic and unit-testable. Rendering reads `renderState()` every
 * frame and never mutates anything (§4.9).
 */

/** A static circular obstacle: hay bale or gantry post (M11). */
export interface StaticObstacle {
  kind: 'bale' | 'post';
  x: number;
  y: number;
  z: number;
  radius: number;
  /**
   * Lateral offset in the hazard's own track frame (u, M12): known at
   * plan time for bales. The AI uses it to engage its dodge from the
   * hazard's frame - projecting into the kart's frame rotates through
   * corner approaches and mis-reports corner-inside bales.
   */
  lateral?: number;
}

/** A slow sand patch across (part of) the road (M11). */
export interface SandZone {
  from: number;
  to: number;
  /** Fraction of the road half-width the patch covers. */
  widthFrac: number;
  /** Render anchor: centre sample of the patch (M11). */
  x: number;
  y: number;
  z: number;
  /** Track heading at the patch centre (rad). */
  heading: number;
  /** Road width at the patch centre (u), for the renderer (M11). */
  width: number;
}

/**
 * Sand strip for AI line planning (M12): arc range plus the half of the
 * across-road coverage the patch actually slows (widthFrac of the road
 * half-width around the centreline).
 */
export interface SandZoneInfo {
  fromT: number;
  toT: number;
  /** Half of the across-road coverage around the centreline (u). */
  latHalf: number;
}

/** Anchor of a moving hazard: everything but the lateral offset (M11). */
export interface MovingAnchor {
  kind: 'tumbleweed' | 'gate';
  t: number;
  phase: number;
  pos: { x: number; y: number; z: number };
  normal: { x: number; z: number };
  tangent: { x: number; z: number };
  width: number;
  bank: number;
}

/** Deterministic hazard layout derived from the track def (M11). */
export interface HazardPlan {
  readonly obstacles: readonly StaticObstacle[];
  readonly sand: readonly SandZone[];
  readonly anchors: readonly MovingAnchor[];
}

/**
 * Plan the static hazard layout (pure): bales at (t, lateral) standing on
 * the blended surface, sand zones from CONFIG lengths, and moving-hazard
 * anchors snapped to spline samples.
 */
export function planHazards(
  def: Pick<TrackDef, 'hazards' | 'offroadSurface'>,
  spline: Spline,
): HazardPlan {
  const surface: OffroadSurface = def.offroadSurface ?? { kind: 'deck' };
  const obstacles: StaticObstacle[] = [];
  const anchors: MovingAnchor[] = [];
  const sand: SandZone[] = [];

  const halfZone = CONFIG.hazards.sandZoneLengthU / 2 / spline.totalLength;
  for (const h of def.hazards ?? []) {
    if (h.kind === 'bale') {
      const p = spline.getPointAt(h.t);
      const lateral = h.lateral;
      obstacles.push({
        kind: 'bale',
        x: p.pos.x + p.normal.x * lateral,
        y: surfaceHeightAt(surface, {
          pos: p.pos,
          width: p.width,
          lateral,
          bank: p.bank,
        }),
        z: p.pos.z + p.normal.z * lateral,
        radius: CONFIG.hazards.baleRadius,
        lateral,
      });
    } else if (h.kind === 'sand') {
      const from = h.t - halfZone;
      const mid = spline.getPointAt(h.t);
      sand.push({
        from,
        to: h.t + halfZone,
        widthFrac: h.widthFrac,
        x: mid.pos.x,
        y: mid.pos.y,
        z: mid.pos.z,
        heading: Math.atan2(mid.tangent.x, mid.tangent.z),
        width: mid.width,
      });
    } else {
      const p = spline.getPointAt(h.t);
      anchors.push({
        kind: h.kind,
        t: h.t,
        phase: h.phase,
        pos: { ...p.pos },
        normal: { x: p.normal.x, z: p.normal.z },
        tangent: { x: p.tangent.x, z: p.tangent.z },
        width: p.width,
        bank: p.bank,
      });
    }
  }
  return { obstacles, sand, anchors };
}

/** Tumbleweed lateral offset at a given time (u, signed; deterministic). */
export function tumbleweedLateral(anchor: MovingAnchor, timeSec: number): number {
  const half = anchor.width / 2 + CONFIG.hazards.tumbleweedReachU;
  const phase = (timeSec / CONFIG.hazards.tumbleweedPeriodSec + anchor.phase) % 1;
  // Triangle sweep: linear roll across the road and back, like a rolling
  // object rather than a sinusoidal float.
  const tri = 1 - Math.abs(1 - 2 * phase);
  return -half + 2 * half * tri;
}

/** True when a timed gate is closed at a given time (deterministic). */
export function gateClosed(anchor: MovingAnchor, timeSec: number): boolean {
  const phase = (timeSec / CONFIG.hazards.gatePeriodSec + anchor.phase) % 1;
  return phase < CONFIG.hazards.gateClosedFrac;
}

/** Per-frame hazard state for the renderer (M11); indices are stable. */
export interface HazardRenderState {
  kind: 'bale' | 'post' | 'sand' | 'tumbleweed' | 'gate';
  x: number;
  y: number;
  z: number;
  /** Gate bar heading across the road (rad). */
  heading: number;
  /** Gate/post span or patch half-width across the road (u). */
  halfWidth: number;
  /**
   * Sand only: full across-road extent of the patch (u); `halfWidth` is
   * the half length ALONG the road (M11 renderer).
   */
  acrossU?: number;
  /** Gates: true while closed (bar up / laser on). */
  active: boolean;
}

/**
 * A blocking hazard the AI steers around (M11 §4.6). Moving hazards add
 * anticipation fields (M12): the AI dodges where a tumbleweed will be,
 * and times its arrival at closed gates instead of ploughing into them.
 */
export interface HazardAvoidInfo {
  x: number;
  z: number;
  /**
   * Lateral offset in the hazard's own track frame (u, signed; M12):
   * bales carry their plan-time offset, tumbleweeds their current sweep
   * position. Frame-stable, unlike projecting into the kart's frame.
   */
  lateral?: number;
  /**
   * Road height at the hazard (M12): multi-deck tracks reuse the air
   * above/below other road sections, so far-ahead checks (gate timing)
   * must skip hazards on another deck (|dy| > 2.5 u).
   */
  y: number;
  radius: number;
  /**
   * Moving hazard (M12): predicted centre `dtSec` from now. Static
   * hazards omit it.
   */
  predict?: (dtSec: number) => { x: number; z: number };
  /**
   * Moving hazard (M12): predicted lateral offset `dtSec` from now, in
   * the hazard's own track frame - frame-stable, unlike projecting the
   * world position into the kart's rotating frame. Tumbleweeds only.
   */
  predictLateral?: (dtSec: number) => number;
  /**
   * Timed gate (M12): seconds until the gate opens. Present only while
   * closed - the gate blocks the whole road, so there is no lateral
   * dodge; the only skilled play is arriving after it opens.
   */
  opensInSec?: number;
  /**
   * Timed gate (M12): seconds until the gate closes. Present only while
   * open, so anticipating AI can see a gate closing in front of them.
   */
  closesInSec?: number;
  /**
   * Normalized main-loop track parameter of a moving hazard (M12): path
   * distance along the lap is the true approach measure - the Euclidean
   * projection underestimates it around bends and even points behind the
   * local tangent, so a gate around a corner would be seen too late.
   */
  t?: number;
}

export class HazardSystem {
  /** Simulation time driving all moving hazards (deterministic, M11). */
  time = 0;

  private readonly plan: HazardPlan;
  /** Plan obstacles plus injected ones (gantry posts, M11). */
  private readonly obstacles: readonly StaticObstacle[];
  /** Physics-owned solid structures (M11 play-test fix): pillars, walls... */
  private readonly solids: readonly SolidShape[];
  private readonly surface: OffroadSurface;
  private readonly lengthU: number;
  private readonly hints = new Map<number, number>();
  private readonly obstacleCooldown = new Map<number, number>();
  private readonly solidCooldown = new Map<number, number>();

  constructor(
    def: Pick<TrackDef, 'hazards' | 'offroadSurface'>,
    spline: Spline,
    /** Extra static obstacles with collision (gantry posts, M11). */
    extraObstacles: readonly StaticObstacle[] = [],
    /**
     * Solid structures planned by track/solids.ts (bridge pillars, tunnel
     * walls, ramp flanks, scenery): pushed out with a one-time speed cut.
     */
    solids: readonly SolidShape[] = [],
  ) {
    this.plan = planHazards(def, spline);
    this.obstacles = [...this.plan.obstacles, ...extraObstacles];
    this.solids = solids;
    this.surface = def.offroadSurface ?? { kind: 'deck' };
    this.lengthU = spline.totalLength;
  }

  /** Advance hazards and apply their effects to the karts (M11). */
  update(dt: number, karts: readonly Kart[], track: TrackQuery): void {
    this.time += dt;
    for (const [id, cooldown] of this.obstacleCooldown) {
      const left = cooldown - dt;
      if (left > 0) this.obstacleCooldown.set(id, left);
      else this.obstacleCooldown.delete(id);
    }
    for (const [id, cooldown] of this.solidCooldown) {
      const left = cooldown - dt;
      if (left > 0) this.solidCooldown.set(id, left);
      else this.solidCooldown.delete(id);
    }

    for (const kart of karts) {
      if (kart.falling || kart.respawning || kart.invulnerable) continue;
      const hint = this.hints.get(kart.id);
      const n = track.nearest(kart.x, kart.z, hint, kart.y);
      this.hints.set(kart.id, n.index);

      this.applyObstacles(kart);
      this.applySolids(kart);
      this.applySand(kart, dt, n.t, Math.abs(n.lateral), n.width / 2);
      this.applyMoving(kart, n);
    }
  }

  /** Hay bales and gantry posts: push out and cut speed (M11 §4.4). */
  private applyObstacles(kart: Kart): void {
    const kartR = CONFIG.collision.radius;
    for (const o of this.obstacles) {
      const dx = kart.x - o.x;
      const dz = kart.z - o.z;
      const minDist = o.radius + kartR;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) continue;
      const dist = Math.sqrt(distSq) || 1e-6;
      // Push the kart back out of the circle, along the contact normal.
      kart.x = o.x + (dx / dist) * minDist;
      kart.z = o.z + (dz / dist) * minDist;
      // A bale costs speed once per cooldown window, not every tick.
      if (!this.obstacleCooldown.has(kart.id)) {
        kart.speed *= CONFIG.hazards.baleSpeedCut;
        this.obstacleCooldown.set(kart.id, CONFIG.hazards.baleCooldownSec);
      }
    }
  }

  /**
   * Solid structures (M11 §4.9 play-test fix): push the kart out of every
   * shape whose vertical span it overlaps, deflect its velocity off the
   * contact normal (§4.2 slide, so a full-throttle kart cannot grind
   * through the joints between wall segments) and apply a one-time speed
   * cut per cooldown window. Circles use the contact normal like
   * obstacles; boxes resolve in the box's local frame (closest face, or
   * the axis of least penetration when the centre is inside).
   */
  private applySolids(kart: Kart): void {
    const kartR = CONFIG.collision.radius;
    const tol = CONFIG.solids.verticalToleranceU;
    for (const s of this.solids) {
      if (kart.y < s.y - tol || kart.y > s.y + s.height + tol) continue;
      if (s.kind === 'circle') {
        const dx = kart.x - s.x;
        const dz = kart.z - s.z;
        const minDist = s.radius + kartR;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;
        const dist = Math.sqrt(distSq) || 1e-6;
        const nx = dx / dist;
        const nz = dz / dist;
        kart.x = s.x + nx * minDist;
        kart.z = s.z + nz * minDist;
        kart.deflectFromSolid(nx, nz, -nz, nx);
        this.solidSpeedCut(kart);
      } else {
        // Box-local frame: u along the heading axis, v across it.
        const sin = Math.sin(s.heading);
        const cos = Math.cos(s.heading);
        const dx = kart.x - s.x;
        const dz = kart.z - s.z;
        const u = dx * sin + dz * cos;
        const v = -dx * cos + dz * sin;
        if (Math.abs(u) <= s.halfU && Math.abs(v) <= s.halfV) {
          // Centre inside: push out along the axis of least penetration.
          const penU = s.halfU - Math.abs(u);
          const penV = s.halfV - Math.abs(v);
          const du = penU <= penV ? -Math.sign(u || 1) * (penU + kartR) : 0;
          const dv = penU <= penV ? 0 : -Math.sign(v || 1) * (penV + kartR);
          kart.x = s.x + (u + du) * sin - (v + dv) * cos;
          kart.z = s.z + (u + du) * cos + (v + dv) * sin;
          // Push-out normal along that axis, in world space.
          const su = Math.sign(u || 1);
          const sv = Math.sign(v || 1);
          const nx = penU <= penV ? -su * sin : sv * cos;
          const nz = penU <= penV ? -su * cos : -sv * sin;
          kart.deflectFromSolid(nx, nz, -nz, nx);
          this.solidSpeedCut(kart);
        } else {
          const cu = Math.max(-s.halfU, Math.min(s.halfU, u));
          const cv = Math.max(-s.halfV, Math.min(s.halfV, v));
          const nu = u - cu;
          const nv = v - cv;
          const dist = Math.hypot(nu, nv);
          if (dist >= kartR) continue;
          const push = (kartR - dist) / (dist || 1e-6);
          const nwx = nu * sin - nv * cos;
          const nwz = nu * cos + nv * sin;
          kart.x += nwx * push;
          kart.z += nwz * push;
          kart.deflectFromSolid(nwx, nwz, -nwz, nwx);
          this.solidSpeedCut(kart);
        }
      }
    }
  }

  /** A solid hit costs speed once per cooldown window, like a hay bale. */
  private solidSpeedCut(kart: Kart): void {
    if (this.solidCooldown.has(kart.id)) return;
    kart.speed *= 1 - CONFIG.solids.speedCut;
    this.solidCooldown.set(kart.id, CONFIG.solids.cooldownSec);
  }

  /** Sand pits: cap the kart at the sand speed while inside (M11 §4.4). */
  private applySand(kart: Kart, dt: number, t: number, lateralAbs: number, roadHalf: number): void {
    let inSand = false;
    for (const z of this.plan.sand) {
      if (tInRange(t, z) && lateralAbs <= roadHalf * z.widthFrac) {
        inSand = true;
        break;
      }
    }
    if (!inSand) return;
    const cap = CONFIG.kart.maxSpeed * CONFIG.hazards.sandSpeedFactor;
    if (kart.speed > cap) {
      kart.speed = Math.max(cap, kart.speed - CONFIG.kart.offroadDrag * dt);
    }
  }

  /** Sand strips (M12): arc ranges + lateral coverage for AI line planning. */
  sandAvoidance(): SandZoneInfo[] {
    return this.plan.sand.map((z) => ({
      fromT: z.from,
      toT: z.to,
      latHalf: (z.width / 2) * z.widthFrac,
    }));
  }

  /** Tumbleweeds and closed gates: spin-out on contact (M11 §4.4). */
  private applyMoving(kart: Kart, n: { t: number; lateral: number; width: number }): void {
    for (const a of this.plan.anchors) {
      if (a.kind === 'tumbleweed') {
        const lateral = tumbleweedLateral(a, this.time);
        const wx = a.pos.x + a.normal.x * lateral;
        const wz = a.pos.z + a.normal.z * lateral;
        const r = CONFIG.hazards.tumbleweedRadius + CONFIG.collision.radius;
        const dx = kart.x - wx;
        const dz = kart.z - wz;
        if (dx * dx + dz * dz < r * r && kart.tryHit()) {
          kart.spinOut(CONFIG.hazards.hazardSpinSec);
        }
      } else {
        // Gate: a thin barrier across the whole road width; only a closed
        // gate hits. Compare arc positions in world units.
        if (!gateClosed(a, this.time)) continue;
        let dt = (n.t - a.t) * this.lengthU;
        if (dt > this.lengthU / 2) dt -= this.lengthU;
        if (dt < -this.lengthU / 2) dt += this.lengthU;
        if (
          Math.abs(dt) <= CONFIG.hazards.gateZoneHalfU &&
          Math.abs(n.lateral) <= n.width / 2 + CONFIG.fall.edgeMargin &&
          kart.tryHit()
        ) {
          kart.spinOut(CONFIG.hazards.hazardSpinSec);
        }
      }
    }
  }

  /** Stable per-frame state for the renderer (M11). */
  renderState(): HazardRenderState[] {
    const out: HazardRenderState[] = [];
    for (const o of this.obstacles) {
      out.push({
        kind: o.kind,
        x: o.x,
        y: o.y,
        z: o.z,
        heading: 0,
        halfWidth: o.radius,
        active: true,
      });
    }
    for (const z of this.plan.sand) {
      out.push({
        kind: 'sand',
        x: z.x,
        y: z.y,
        z: z.z,
        heading: z.heading,
        halfWidth: ((z.to - z.from) * this.lengthU) / 2,
        acrossU: z.width * z.widthFrac,
        active: true,
      });
    }
    for (const a of this.plan.anchors) {
      if (a.kind === 'tumbleweed') {
        const lateral = tumbleweedLateral(a, this.time);
        const y =
          surfaceHeightAt(this.surface, {
            pos: a.pos,
            width: a.width,
            lateral,
            bank: a.bank,
          }) + CONFIG.hazards.tumbleweedRadius;
        out.push({
          kind: 'tumbleweed',
          x: a.pos.x + a.normal.x * lateral,
          y,
          z: a.pos.z + a.normal.z * lateral,
          heading: 0,
          halfWidth: CONFIG.hazards.tumbleweedRadius,
          active: true,
        });
      } else {
        out.push({
          kind: 'gate',
          x: a.pos.x,
          y: a.pos.y,
          z: a.pos.z,
          heading: Math.atan2(a.tangent.x, a.tangent.z),
          halfWidth: a.width / 2 + CONFIG.track.wallMargin * 0.5,
          active: gateClosed(a, this.time),
        });
      }
    }
    return out;
  }

  /** Blocking hazards for AI avoidance (M11 §4.6): bales, weeds, closed gates. */
  avoidanceInfo(): HazardAvoidInfo[] {
    const out: HazardAvoidInfo[] = [];
    for (const o of this.obstacles) {
      out.push({ x: o.x, y: o.y, z: o.z, radius: o.radius, lateral: o.lateral });
    }
    // Reachable solid structures (pillars, scenery): discrete obstacles
    // the AI steers around. Wall ribbons are excluded on purpose - they
    // run along the road and their circle approximations would push the
    // AI off its line (M11 play-test fix).
    for (const s of this.solids) {
      if (!s.avoid) continue;
      out.push({
        x: s.x,
        y: s.y,
        z: s.z,
        radius: s.kind === 'circle' ? s.radius : Math.max(s.halfU, s.halfV),
      });
    }
    for (const a of this.plan.anchors) {
      if (a.kind === 'tumbleweed') {
        const lateral = tumbleweedLateral(a, this.time);
        const y =
          surfaceHeightAt(this.surface, {
            pos: a.pos,
            width: a.width,
            lateral,
            bank: a.bank,
          }) + CONFIG.hazards.tumbleweedRadius;
        out.push({
          x: a.pos.x + a.normal.x * lateral,
          y,
          z: a.pos.z + a.normal.z * lateral,
          radius: CONFIG.hazards.tumbleweedRadius,
          t: a.t,
          lateral,
          // Where the weed will be: deterministic sweep, so the AI can
          // dodge the arrival position instead of the current one (M12).
          predict: (dtSec: number): { x: number; z: number } => {
            const l = tumbleweedLateral(a, this.time + dtSec);
            return { x: a.pos.x + a.normal.x * l, z: a.pos.z + a.normal.z * l };
          },
          predictLateral: (dtSec: number): number => tumbleweedLateral(a, this.time + dtSec),
        });
      } else {
        // Gates span the whole road: no dodge circle (the old huge radius
        // just shoved karts onto the wall), only the cycle timing so
        // anticipating AI can time their arrival (M12).
        const period = CONFIG.hazards.gatePeriodSec;
        const phase = (this.time / period + a.phase) % 1;
        if (phase < CONFIG.hazards.gateClosedFrac) {
          out.push({
            x: a.pos.x,
            y: a.pos.y,
            z: a.pos.z,
            radius: CONFIG.hazards.gateZoneHalfU,
            t: a.t,
            opensInSec: (CONFIG.hazards.gateClosedFrac - phase) * period,
          });
        } else {
          out.push({
            x: a.pos.x,
            y: a.pos.y,
            z: a.pos.z,
            radius: CONFIG.hazards.gateZoneHalfU,
            t: a.t,
            closesInSec: (1 - phase) * period,
          });
        }
      }
    }
    return out;
  }
}
