import { CONFIG } from '../config';
import type { Kart, TrackQuery } from '../kart/Kart';
import type { Spline } from './spline';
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

/** A blocking hazard the AI steers around (M11 §4.6). */
export interface HazardAvoidInfo {
  x: number;
  z: number;
  radius: number;
}

export class HazardSystem {
  /** Simulation time driving all moving hazards (deterministic, M11). */
  time = 0;

  private readonly plan: HazardPlan;
  /** Plan obstacles plus injected ones (gantry posts, M11). */
  private readonly obstacles: readonly StaticObstacle[];
  private readonly surface: OffroadSurface;
  private readonly lengthU: number;
  private readonly hints = new Map<number, number>();
  private readonly obstacleCooldown = new Map<number, number>();

  constructor(
    def: Pick<TrackDef, 'hazards' | 'offroadSurface'>,
    spline: Spline,
    /** Extra static obstacles with collision (gantry posts, M11). */
    extraObstacles: readonly StaticObstacle[] = [],
  ) {
    this.plan = planHazards(def, spline);
    this.obstacles = [...this.plan.obstacles, ...extraObstacles];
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

    for (const kart of karts) {
      if (kart.falling || kart.respawning || kart.invulnerable) continue;
      const hint = this.hints.get(kart.id);
      const n = track.nearest(kart.x, kart.z, hint, kart.y);
      this.hints.set(kart.id, n.index);

      this.applyObstacles(kart);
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
      out.push({ x: o.x, z: o.z, radius: o.radius });
    }
    for (const h of this.renderState()) {
      if (h.kind === 'tumbleweed' || (h.kind === 'gate' && h.active)) {
        out.push({
          x: h.x,
          z: h.z,
          radius: Math.max(h.halfWidth, CONFIG.hazards.tumbleweedRadius),
        });
      }
    }
    return out;
  }
}
