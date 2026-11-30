import { CONFIG } from '../config/sim';
import type { Rng } from '../core/rng';
import type { Kart, KartInput, TrackQuery } from '../kart/Kart';
import type { Spline } from '../track/spline';
import type { HazardAvoidInfo } from '../track/hazards';
import { rollItem } from './rollTable';

/**
 * Item system (PLAN.md §4.3). Pure simulation, no three.js (§4.9 layering).
 *
 * Owns item boxes (rows spread across the road, 3 s respawn), oil slicks and
 * projectiles (Bouncer / Seeker Orbs), resolves pickups against the seeded
 * roll table, and applies item effects to karts via Kart's effect methods.
 * Rendering reads `renderState` every frame; it never mutates anything.
 */

interface ItemBox {
  x: number;
  y: number;
  z: number;
  active: boolean;
  /** Seconds left until respawn; 0 while active. */
  timer: number;
}

interface OilSlick {
  x: number;
  y: number;
  z: number;
  ownerId: number;
  age: number;
}

interface Projectile {
  kind: 'bouncer' | 'seeker';
  ownerId: number;
  /** Target kart id for seekers; -1 when the shooter led the race. */
  targetId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  bouncesLeft: number;
  age: number;
}

/** Read-only snapshot consumed by the render layer. */
export interface ItemRenderState {
  boxes: readonly { x: number; y: number; z: number; active: boolean }[];
  slicks: readonly { x: number; y: number; z: number }[];
  projectiles: readonly { x: number; y: number; z: number; kind: 'bouncer' | 'seeker' }[];
}

export class ItemSystem {
  private readonly boxes: ItemBox[] = [];
  private readonly slicks: OilSlick[] = [];
  private readonly projectiles: Projectile[] = [];

  constructor(
    rows: readonly { t: number; count: number }[],
    spline: Spline,
    private readonly rng: Rng,
  ) {
    for (const row of rows) {
      const sample = spline.getPointAt(row.t);
      const half = (sample.width / 2) * 0.7;
      for (let i = 0; i < row.count; i++) {
        const lateral = row.count === 1 ? 0 : -half + (2 * half * i) / (row.count - 1) || 0;
        this.boxes.push({
          x: sample.pos.x + sample.normal.x * lateral,
          y: sample.pos.y,
          z: sample.pos.z + sample.normal.z * lateral,
          active: true,
          timer: 0,
        });
      }
    }
  }

  /** Advance the item simulation one fixed tick. */
  update(
    dt: number,
    karts: readonly Kart[],
    inputs: readonly KartInput[],
    track: TrackQuery,
    /** Kart id -> current race position (1-based). */
    positions: ReadonlyMap<number, number>,
  ): void {
    // --- Boxes: respawn + pickup + roll completion ------------------------
    for (const box of this.boxes) {
      if (!box.active) {
        box.timer -= dt;
        if (box.timer <= 0) box.active = true;
      }
    }
    for (let i = 0; i < karts.length; i++) {
      const kart = karts[i]!;
      // A kart waiting to respawn (§4.4) cannot pick up or use items.
      if (kart.respawning) continue;

      if (kart.itemRollTimer > 0) {
        kart.itemRollTimer = Math.max(0, kart.itemRollTimer - dt);
        if (kart.itemRollTimer === 0) this.finishRoll(kart, positions, karts.length);
      } else if (kart.item === null) {
        for (const box of this.boxes) {
          if (!box.active) continue;
          const dx = kart.x - box.x;
          const dz = kart.z - box.z;
          if (dx * dx + dz * dz <= CONFIG.items.boxPickupRadius ** 2) {
            box.active = false;
            box.timer = CONFIG.items.boxRespawnSec;
            kart.itemRollTimer = CONFIG.items.rollDurationSec;
            break;
          }
        }
      }

      const input = inputs[i]!;
      if (input.useItem && kart.item !== null && kart.itemRollTimer === 0 && !kart.spinning) {
        this.useItem(kart, karts, positions);
      }
    }

    this.updateSlicks(dt, karts);
    this.updateProjectiles(dt, karts, track);
  }

  /** Snapshot for the render layer (boxes, slicks, projectiles). */
  get renderState(): ItemRenderState {
    return {
      boxes: this.boxes.map((b) => ({ x: b.x, y: b.y, z: b.z, active: b.active })),
      slicks: this.slicks.map((s) => ({ x: s.x, y: s.y, z: s.z })),
      projectiles: this.projectiles.map((p) => ({ x: p.x, y: p.y, z: p.z, kind: p.kind })),
    };
  }

  /**
   * Live oil slicks as avoid circles for AI hazard avoidance (M12): unlike
   * static hazards these move (they are dropped mid-race), so callers merge
   * them into the avoidance snapshot every tick. The owner dodges its own
   * slick too for the first moments - no immunity in the avoidance layer.
   */
  slickAvoidance(): HazardAvoidInfo[] {
    return this.slicks.map((s) => ({
      x: s.x,
      y: s.y,
      z: s.z,
      radius: CONFIG.items.oilRadius,
    }));
  }

  private finishRoll(kart: Kart, positions: ReadonlyMap<number, number>, total: number): void {
    const item = rollItem(this.rng, positions.get(kart.id) ?? 1, total);
    kart.item = item;
    kart.itemUses = item === 'tripleNitro' ? CONFIG.items.tripleNitroUses : 1;
  }

  private useItem(
    kart: Kart,
    karts: readonly Kart[],
    positions: ReadonlyMap<number, number>,
  ): void {
    const item = kart.item!;
    switch (item) {
      case 'nitro':
      case 'tripleNitro':
        kart.boost(CONFIG.items.nitroBoostSec);
        kart.itemUses -= 1;
        if (kart.itemUses <= 0) kart.consumeItem();
        return;
      case 'oilSlick': {
        const fx = Math.sin(kart.heading);
        const fz = Math.cos(kart.heading);
        this.slicks.push({
          x: kart.x - fx * 2.2,
          y: kart.y,
          z: kart.z - fz * 2.2,
          ownerId: kart.id,
          age: 0,
        });
        break;
      }
      case 'bouncer': {
        const fx = Math.sin(kart.heading);
        const fz = Math.cos(kart.heading);
        this.projectiles.push({
          kind: 'bouncer',
          ownerId: kart.id,
          targetId: -1,
          x: kart.x + fx * 1.8,
          y: kart.y + 0.35,
          z: kart.z + fz * 1.8,
          vx: fx * CONFIG.items.bouncerSpeed,
          vz: fz * CONFIG.items.bouncerSpeed,
          bouncesLeft: CONFIG.items.bouncerBounces,
          age: 0,
        });
        break;
      }
      case 'seeker': {
        const myPos = positions.get(kart.id) ?? 1;
        const target = karts.find((k) => positions.get(k.id) === myPos - 1) ?? null;
        const fx = Math.sin(kart.heading);
        const fz = Math.cos(kart.heading);
        this.projectiles.push({
          kind: 'seeker',
          ownerId: kart.id,
          targetId: target?.id ?? -1,
          x: kart.x + fx * 1.8,
          y: kart.y + 0.35,
          z: kart.z + fz * 1.8,
          vx: fx * CONFIG.items.seekerSpeed,
          vz: fz * CONFIG.items.seekerSpeed,
          bouncesLeft: 0,
          age: 0,
        });
        break;
      }
      case 'shield':
        kart.activateShield();
        break;
      case 'storm': {
        const myPos = positions.get(kart.id) ?? 1;
        for (const other of karts) {
          if (other === kart) continue;
          if ((positions.get(other.id) ?? myPos) < myPos && other.tryHit()) {
            other.stormSlow();
          }
        }
        break;
      }
    }
    kart.consumeItem();
  }

  private updateSlicks(dt: number, karts: readonly Kart[]): void {
    for (let i = this.slicks.length - 1; i >= 0; i--) {
      const slick = this.slicks[i]!;
      slick.age += dt;
      if (slick.age > CONFIG.items.oilLifetimeSec) {
        this.slicks.splice(i, 1);
        continue;
      }
      for (const kart of karts) {
        if (kart.spinning) continue;
        if (kart.id === slick.ownerId && slick.age < CONFIG.items.oilOwnerImmunitySec) continue;
        const dx = kart.x - slick.x;
        const dz = kart.z - slick.z;
        if (dx * dx + dz * dz <= CONFIG.items.oilRadius ** 2) {
          // A Shield Bubble absorbs the hit; the slick is used up either way.
          if (kart.tryHit()) kart.spinOut();
          this.slicks.splice(i, 1);
          break;
        }
      }
    }
  }

  private updateProjectiles(dt: number, karts: readonly Kart[], track: TrackQuery): void {
    const radius = CONFIG.items.projectileHitRadius;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      p.age += dt;
      const lifetime =
        p.kind === 'bouncer' ? CONFIG.items.bouncerLifetimeSec : CONFIG.items.seekerLifetimeSec;
      if (p.age > lifetime) {
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.kind === 'seeker') this.steerSeeker(p, karts, track);

      p.x += p.vx * dt;
      p.z += p.vz * dt;

      // Keep the orb on the road; Bouncer Orbs reflect off walls (§4.3).
      // Height-aware so orbs under a bridge stay on their own level (M11).
      const n = track.nearest(p.x, p.z, undefined, p.y);
      p.y = n.pos.y + 0.35;
      const wall = n.width / 2 - 0.4;
      if (Math.abs(n.lateral) > wall) {
        if (p.kind === 'seeker' || p.bouncesLeft <= 0) {
          this.projectiles.splice(i, 1);
          continue;
        }
        p.bouncesLeft -= 1;
        const sign = Math.sign(n.lateral);
        p.x = n.pos.x + n.normal.x * sign * wall;
        p.z = n.pos.z + n.normal.z * sign * wall;
        const vn = p.vx * n.normal.x + p.vz * n.normal.z;
        if (vn * sign > 0) {
          p.vx -= 2 * vn * n.normal.x;
          p.vz -= 2 * vn * n.normal.z;
        }
      }

      // Hit detection.
      for (const kart of karts) {
        if (kart.id === p.ownerId && p.age < CONFIG.items.projectileSelfGraceSec) continue;
        if (kart.spinning) continue;
        const dx = kart.x - p.x;
        const dz = kart.z - p.z;
        if (dx * dx + dz * dz <= radius * radius) {
          // A Shield Bubble absorbs the hit; the orb shatters either way.
          if (kart.tryHit()) kart.spinOut();
          this.projectiles.splice(i, 1);
          break;
        }
      }
    }
  }

  /**
   * Seeker Orbs home in on their target while following the spline: the
   * flight direction blends the direct line to the target with the track
   * tangent (§4.3). Without a target (shooter led the race) it flies on.
   */
  private steerSeeker(p: Projectile, karts: readonly Kart[], track: TrackQuery): void {
    const n = track.nearest(p.x, p.z, undefined, p.y);
    let dx = n.tangent.x;
    let dz = n.tangent.z;
    const target = p.targetId >= 0 ? karts.find((k) => k.id === p.targetId) : undefined;
    if (target) {
      const tx = target.x - p.x;
      const tz = target.z - p.z;
      const len = Math.hypot(tx, tz);
      if (len > 0.5) {
        const homing = CONFIG.items.seekerHoming;
        dx = tx / len + n.tangent.x * homing;
        dz = tz / len + n.tangent.z * homing;
      }
    }
    const len = Math.hypot(dx, dz) || 1;
    p.vx = (dx / len) * CONFIG.items.seekerSpeed;
    p.vz = (dz / len) * CONFIG.items.seekerSpeed;
  }
}
