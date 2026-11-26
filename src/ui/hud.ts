/**
 * In-race HUD (PLAN.md §4.8): position, lap counter, race timer, countdown,
 * banners (GO! / FINAL LAP / WRONG WAY) and the minimap. Plain DOM + one 2D
 * canvas, no framework. All values are pushed in via update().
 */
import { CONFIG } from '../config';

export interface HudKartDot {
  x: number;
  z: number;
  color: number;
  isPlayer: boolean;
}

export interface HudState {
  position: number;
  totalKarts: number;
  lap: number;
  totalLaps: number;
  /** Race time in seconds since GO. */
  time: number;
  countdown: number | 'GO' | null;
  finalLap: boolean;
  wrongWay: boolean;
  karts: readonly HudKartDot[];
  /** Drift state of the player kart, for the spark-colour indicator (§4.8). */
  drifting: boolean;
  /** Mini-turbo level reached so far (0-3). */
  driftLevel: number;
  /** Charge progress towards level 3, in [0, 1]. */
  driftCharge: number;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** World (x, z) -> minimap canvas coordinates. */
interface MinimapTransform {
  scale: number;
  cx: number;
  cz: number;
  size: number;
}

export class Hud {
  private readonly root: HTMLElement;
  private readonly positionEl: HTMLElement;
  private readonly lapEl: HTMLElement;
  private readonly timerEl: HTMLElement;
  private readonly countdownEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly driftEl: HTMLElement;
  private readonly driftPips: readonly HTMLElement[];
  private readonly minimap: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;

  /** Minimap track path in canvas coordinates, set once by setTrackPath. */
  private trackPath: readonly { x: number; y: number }[] = [];
  private transform: MinimapTransform | null = null;
  private bannerText = '';

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="hud-timer"></div>
      <div class="hud-lap"></div>
      <div class="hud-position"></div>
      <div class="hud-countdown" hidden></div>
      <div class="hud-banner" hidden></div>
      <div class="hud-drift" hidden><span class="pip"></span><span class="pip"></span><span class="pip"></span></div>
      <canvas class="hud-minimap" width="200" height="200"></canvas>
    `;
    container.appendChild(this.root);

    this.positionEl = this.require('.hud-position');
    this.lapEl = this.require('.hud-lap');
    this.timerEl = this.require('.hud-timer');
    this.countdownEl = this.require('.hud-countdown');
    this.bannerEl = this.require('.hud-banner');
    this.driftEl = this.require('.hud-drift');
    this.driftPips = Array.from(this.driftEl.querySelectorAll<HTMLElement>('.pip'));
    const minimap = this.root.querySelector<HTMLCanvasElement>('.hud-minimap');
    if (!minimap) throw new Error('Hud: minimap canvas missing');
    this.minimap = minimap;
    this.ctx = minimap.getContext('2d');
  }

  /**
   * Precompute the minimap from spline centerline samples: a fitted, padded,
   * uniform-scale top-down view of the track.
   */
  setTrackPath(samples: readonly { x: number; z: number }[]): void {
    const size = this.minimap.width;
    const pad = 14;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    this.transform = {
      scale: (size - pad * 2) / span,
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      size,
    };
    this.trackPath = samples.map((s) => this.worldToCanvas(s.x, s.z));
    this.drawMinimap([]);
  }

  update(state: HudState): void {
    this.positionEl.textContent = `${ordinal(state.position)}${state.totalKarts > 1 ? `/${state.totalKarts}` : ''}`;
    this.lapEl.textContent = `Lap ${state.lap}/${state.totalLaps}`;
    this.timerEl.textContent = formatTime(state.time);

    if (state.countdown === null) {
      this.countdownEl.hidden = true;
    } else {
      this.countdownEl.hidden = false;
      this.countdownEl.textContent = String(state.countdown);
      this.countdownEl.classList.toggle('go', state.countdown === 'GO');
    }

    let banner = '';
    if (state.wrongWay) banner = 'WRONG WAY';
    else if (state.finalLap) banner = 'FINAL LAP';
    if (banner !== this.bannerText) {
      this.bannerText = banner;
      this.bannerEl.hidden = banner === '';
      this.bannerEl.textContent = banner;
      this.bannerEl.classList.toggle('wrong-way', banner === 'WRONG WAY');
    }

    // Drift spark indicator: three pips that light up with the charge and
    // take the mini-turbo level colours (§4.8).
    this.driftEl.hidden = !state.drifting;
    if (state.drifting) {
      const thresholds = CONFIG.drift.levelChargeSec;
      this.driftPips.forEach((pip, i) => {
        const threshold = thresholds[i] ?? 0;
        const lit = state.driftCharge * thresholds[thresholds.length - 1]! >= threshold;
        pip.classList.toggle('lit', lit);
        const color = `#${(CONFIG.drift.sparkColors[i] ?? 0xffffff).toString(16).padStart(6, '0')}`;
        pip.style.backgroundColor = lit ? color : '';
        pip.style.color = lit ? color : '';
      });
    }

    this.drawMinimap(state.karts);
  }

  show(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  dispose(): void {
    this.root.remove();
  }

  private drawMinimap(karts: readonly HudKartDot[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const size = this.minimap.width;
    ctx.clearRect(0, 0, size, size);

    if (this.trackPath.length > 1) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const first = this.trackPath[0]!;
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < this.trackPath.length; i++) {
        const p = this.trackPath[i]!;
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.stroke();
    }

    for (const kart of karts) {
      const p = this.worldToCanvas(kart.x, kart.z);
      ctx.fillStyle = `#${kart.color.toString(16).padStart(6, '0')}`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, kart.isPlayer ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      if (kart.isPlayer) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  private worldToCanvas(x: number, z: number): { x: number; y: number } {
    const t = this.transform ?? { scale: 1, cx: 0, cz: 0, size: this.minimap.width };
    return {
      x: t.size / 2 + (x - t.cx) * t.scale,
      y: t.size / 2 + (z - t.cz) * t.scale,
    };
  }

  private require(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Hud: element ${selector} missing`);
    return el;
  }
}
