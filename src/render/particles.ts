import * as THREE from 'three';
import { CONFIG } from '../config';
import { makeCanvasTexture } from './canvasTexture';

/**
 * M15 Phase D ambient particles (PLAN.md §7 M15): off-road dust kicked
 * up behind karts and boost exhaust flames, rendered as camera-facing
 * billboard points, plus the ambient sand drifting through the air on
 * the desert track. The drift sparks stay in sparks.ts. Rates and
 * counts scale with the quality preset's particleScale, so the Low
 * preset halves everything.
 *
 * Rendering only - the update methods read interpolated kart state and
 * never touch simulation.
 */

/** Soft radial sprite shared by every particle system in this module. */
let spriteTexture: THREE.Texture | null = null;

/**
 * Paint the shared soft-circle sprite onto a 64x64 2D context: a radial
 * white-to-transparent gradient (pure function so the M16 particle test
 * can pin the softness contract without a real canvas).
 */
export function paintSoftSprite(ctx: CanvasRenderingContext2D): void {
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
}

/**
 * The shared soft-circle sprite (canvas, created once per page): a
 * radial white-to-transparent gradient. Every particle material in the
 * game must sample this (or an equally soft radial sprite) so particles
 * render as round fading motes, never untextured square quads - the M16
 * Dune Canyon play-test caught the ambient sand drawing as floating
 * translucent boxes. The M16 particle test pins this contract.
 */
export function softSpriteTexture(): THREE.Texture {
  if (spriteTexture) return spriteTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) paintSoftSprite(ctx);
  const texture = makeCanvasTexture(canvas);
  spriteTexture = texture;
  return texture;
}

/** Interpolated kart state the particles follow (mirrors sparks.ts). */
export interface ParticleKartState {
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** How one batch's particles move after spawning. */
interface ParticleMotion {
  /** Lifetime (s). */
  life: number;
  /** Backwards speed along the kart heading (u/s). */
  back: number;
  /** Rise speed (u/s). */
  rise: number;
  /** Lateral spawn offset and velocity spread (u / u per s). */
  spread: number;
  /** Spawn distance behind the kart centre (u). */
  spawnOffset: number;
}

/**
 * One kart's dust + flame systems: two pooled Points batches. Dust is
 * tinted by the track style (CONFIG.particles.dustColors; no entry
 * means no dust), boost flames tint toward the kart's livery colour.
 * `particleScale` comes from the active quality preset.
 */
export class KartParticles {
  private readonly dust: ParticleBatch;
  private readonly flames: ParticleBatch;

  constructor(
    liveryColor: number,
    /** CONFIG.particles.dustColors entry; undefined disables dust. */
    dustColor: number | undefined,
    particleScale: number,
  ) {
    const p = CONFIG.particles;
    this.dust = new ParticleBatch({
      count: Math.ceil(p.dustPoolPerKart * particleScale),
      startScale: p.dustStartScale,
      endScale: p.dustEndScale,
      color: dustColor ?? 0xffffff,
      opacity: p.dustOpacity,
      additive: false,
      motion: {
        life: p.dustLifeSec,
        back: 2.5,
        rise: p.dustRiseSpeed,
        spread: 1.1,
        spawnOffset: -1.1,
      },
    });
    // Boost flame tint: warm orange pulled toward the livery colour.
    const flameTint = new THREE.Color(p.flameColor).lerp(new THREE.Color(liveryColor), 0.4);
    this.flames = new ParticleBatch({
      count: Math.ceil(p.flamePoolPerKart * particleScale),
      startScale: p.flameScale,
      endScale: p.flameScale * 0.3,
      color: flameTint.getHex(),
      opacity: 0.9,
      additive: true,
      motion: {
        life: p.flameLifeSec,
        back: p.flameSpeed,
        rise: 0.4,
        spread: 0.25,
        spawnOffset: -1.35,
      },
    });
  }

  /** Both Points objects; visibility is managed per frame in update. */
  get objects(): THREE.Points[] {
    return [this.dust.points, this.flames.points];
  }

  /**
   * Advance one frame. `offRoad` and `boosting` come straight from the
   * kart; `speed` gates dust (standing still in the dirt raises none).
   */
  update(
    dt: number,
    state: ParticleKartState,
    offRoad: boolean,
    boosting: boolean,
    speed: number,
    particleScale: number,
  ): void {
    const p = CONFIG.particles;
    const emitDust = offRoad && speed > 6;
    this.dust.update(dt, emitDust ? p.dustRatePerSec * particleScale : 0, state);
    this.flames.update(dt, boosting ? p.flameRatePerSec * particleScale : 0, state);
  }

  dispose(): void {
    this.dust.dispose();
    this.flames.dispose();
  }
}

/**
 * A pooled billboard batch: CPU positions/ages, one Points draw.
 * Billboards are sized by age in the vertex shader (dust grows and
 * fades, flames shrink), so only positions and ages move between CPU
 * and GPU each frame. Inactive batches (no dust colour for the style)
 * never emit and stay invisible.
 */
class ParticleBatch {
  readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly ages: Float32Array;
  private readonly seeds: Float32Array;
  private readonly velocities: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly motion: ParticleMotion;
  private readonly dragPerSec: number;
  private emitAccumulator = 0;

  constructor(spec: {
    count: number;
    startScale: number;
    endScale: number;
    color: number;
    opacity: number;
    additive: boolean;
    motion: ParticleMotion;
  }) {
    const count = Math.max(spec.count, 1);
    this.positions = new Float32Array(count * 3);
    this.ages = new Float32Array(count);
    this.seeds = new Float32Array(count);
    this.velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) this.positions[i * 3 + 1] = -1000;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('age', new THREE.BufferAttribute(this.ages, 1));
    this.geometry.setAttribute('seed', new THREE.BufferAttribute(this.seeds, 1));
    this.motion = spec.motion;
    // Dust decelerates as it rises; flames fly straight back.
    this.dragPerSec = spec.additive ? 0 : 2.2;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: softSpriteTexture() },
        color: { value: new THREE.Color(spec.color) },
        life: { value: spec.motion.life },
        time: { value: 0 },
        startScale: { value: spec.startScale },
        endScale: { value: spec.endScale },
        opacity: { value: spec.opacity },
        maxPx: { value: CONFIG.particles.maxPointPx },
      },
      transparent: true,
      depthWrite: false,
      blending: spec.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */ `
        attribute float age;
        attribute float seed;
        uniform float life;
        uniform float time;
        uniform float startScale;
        uniform float endScale;
        uniform float maxPx;
        varying float vFade;
        void main() {
          float t = clamp(age / life, 0.0, 1.0);
          vFade = 1.0 - t;
          float scale = mix(startScale, endScale, t);
          // A touch of turbulence so plumes do not look solid.
          vec3 p = position;
          p.x += sin(time * 6.0 + seed * 40.0) * 0.12 * t;
          p.y += sin(time * 4.0 + seed * 31.0) * 0.08 * t;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          // Perspective size attenuation, capped: a kart-length plume
          // right at the camera must not cover the screen (M16).
          gl_PointSize = min(scale * 300.0 / -mv.z, maxPx);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        uniform vec3 color;
        uniform float opacity;
        varying float vFade;
        void main() {
          vec4 tex = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(color, tex.a * opacity * vFade);
        }
      `,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  update(dt: number, ratePerSec: number, state: ParticleKartState): void {
    this.material.uniforms['time']!.value = (this.material.uniforms['time']!.value as number) + dt;
    if (ratePerSec > 0) {
      this.emitAccumulator += ratePerSec * dt;
      while (this.emitAccumulator >= 1) {
        this.emitAccumulator -= 1;
        this.emit(state);
      }
    } else {
      this.emitAccumulator = 0;
    }

    let alive = 0;
    const life = this.motion.life;
    const drag = Math.exp(-this.dragPerSec * dt);
    for (let i = 0; i < this.ages.length; i++) {
      if (this.ages[i]! <= 0) continue;
      this.ages[i] = this.ages[i]! + dt;
      if (this.ages[i]! >= life) {
        this.ages[i] = 0;
        this.positions[i * 3 + 1] = -1000;
        continue;
      }
      alive++;
      this.velocities[i * 3]! *= drag;
      this.velocities[i * 3 + 2]! *= drag;
      this.positions[i * 3]! += this.velocities[i * 3]! * dt;
      this.positions[i * 3 + 1]! += this.velocities[i * 3 + 1]! * dt;
      this.positions[i * 3 + 2]! += this.velocities[i * 3 + 2]! * dt;
    }
    this.points.visible = alive > 0 || ratePerSec > 0;
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('age') as THREE.BufferAttribute).needsUpdate = true;
  }

  private emit(state: ParticleKartState): void {
    let slot = -1;
    for (let i = 0; i < this.ages.length; i++) {
      if (this.ages[i]! <= 0) {
        slot = i;
        break;
      }
    }
    if (slot === -1) return;

    const { back, rise, spread, spawnOffset } = this.motion;
    const fx = Math.sin(state.heading);
    const fz = Math.cos(state.heading);
    const rx = -fz;
    const rz = fx;
    const side = (Math.random() - 0.5) * 2 * spread;
    this.positions[slot * 3] = state.x + fx * spawnOffset + rx * side;
    this.positions[slot * 3 + 1] = state.y + 0.2;
    this.positions[slot * 3 + 2] = state.z + fz * spawnOffset + rz * side;
    const wobble = 0.85 + Math.random() * 0.3;
    this.velocities[slot * 3] = -fx * back * wobble + rx * side;
    this.velocities[slot * 3 + 1] = rise * (0.6 + Math.random() * 0.8);
    this.velocities[slot * 3 + 2] = -fz * back * wobble + rz * side;
    this.ages[slot] = 0.0001; // just born
    this.seeds[slot] = Math.random();
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Ambient sand drifting through the air (Dune Canyon): a small particle
 * field parented to the camera (positions are camera-relative), so the
 * grains surround the player everywhere on the track. Grains blow with
 * the wind and wrap around within the field, so the effect is endless.
 *
 * M16 particle fix: this used a plain PointsMaterial with no map, so
 * every grain drew as a 1.6 u translucent square - the floating boxes
 * in the Dune Canyon play-test (they appear on every preset; the Low
 * preset only halves the count). Now each grain is a small soft radial
 * sprite with perspective attenuation, a hard pixel cap, distance fade
 * over the outer half of the (much smaller) field, and depthWrite off.
 */
export class AmbientSand {
  readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly radius: number;
  private readonly material: THREE.ShaderMaterial;

  constructor(particleScale: number, sandColor: number) {
    const p = CONFIG.particles;
    const count = Math.max(Math.ceil(p.ambientSandCount * particleScale), 1);
    this.radius = p.ambientSandRadius;
    this.positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.positions[i * 3] = (Math.random() - 0.5) * 2 * this.radius;
      this.positions[i * 3 + 1] = -2 + Math.random() * p.ambientSandHeight;
      this.positions[i * 3 + 2] = (Math.random() - 0.5) * 2 * this.radius;
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: softSpriteTexture() },
        color: { value: new THREE.Color(sandColor) },
        size: { value: p.ambientSandSize },
        maxPx: { value: p.ambientSandMaxPx },
        opacity: { value: p.ambientSandOpacity },
        radius: { value: p.ambientSandRadius },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float size;
        uniform float maxPx;
        uniform float radius;
        varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          // Perspective attenuation with a hard pixel cap: a grain that
          // drifts right up to the camera stays a mote, not a sheet.
          gl_PointSize = min(size * 300.0 / -mv.z, maxPx);
          // Fade out over the outer half of the field so the wrap-around
          // boundary never pops and only near-camera grains are visible.
          float d = length(mv.xyz);
          vAlpha = 1.0 - smoothstep(radius * 0.5, radius, d);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        uniform vec3 color;
        uniform float opacity;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(color, tex.a * opacity * vAlpha);
        }
      `,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  /** Drift with the wind and wrap grains back into the field. */
  update(dt: number, camera: THREE.Camera): void {
    const p = CONFIG.particles;
    const dx = p.ambientSandSpeed * dt * 0.8;
    const dz = p.ambientSandSpeed * dt * 0.5;
    const r = this.radius;
    const height = p.ambientSandHeight;
    for (let i = 0; i < this.positions.length / 3; i++) {
      let x = this.positions[i * 3]! - dx;
      let z = this.positions[i * 3 + 2]! - dz;
      if (x > r) x -= 2 * r;
      else if (x < -r) x += 2 * r;
      if (z > r) z -= 2 * r;
      else if (z < -r) z += 2 * r;
      this.positions[i * 3] = x;
      this.positions[i * 3 + 2] = z;
      // Grains slowly settle, then respawn near the top.
      let y = this.positions[i * 3 + 1]! - dt * 0.35;
      if (y < -2) y = -2 + height;
      this.positions[i * 3 + 1] = y;
    }
    this.points.position.copy(camera.position);
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
