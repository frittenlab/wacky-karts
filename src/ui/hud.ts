/**
 * In-race HUD (PLAN.md §4.8): position, lap counter, race timer, countdown,
 * banners (GO! / FINAL LAP / WRONG WAY) and the minimap. Plain DOM + one 2D
 * canvas, no framework. All values are pushed in via update().
 */
import { CONFIG } from '../config';
import { ITEM_TYPES, type ItemType } from '../items/rollTable';

/** Item slot labels and colours (look data; ui layer only, §4.9). */
const ITEM_LABELS: Record<ItemType, { label: string; color: string }> = {
  nitro: { label: 'NITRO', color: '#4dd8ff' },
  tripleNitro: { label: 'NITRO', color: '#4dd8ff' },
  oilSlick: { label: 'OIL', color: '#c8cdd6' },
  bouncer: { label: 'BOUNCE', color: '#ff8c42' },
  seeker: { label: 'SEEKER', color: '#ff4de0' },
  shield: { label: 'SHIELD', color: '#7dffb0' },
  storm: { label: 'STORM', color: '#b08cff' },
};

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
  /** Held item of the player kart, and uses left (§4.3). */
  item: ItemType | null;
  itemUses: number;
  /** True during the 1 s roll animation after a box pickup. */
  itemRolling: boolean;
  /** Smoothed frames per second (M8 performance readout). */
  fps: number;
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
  private readonly itemEl: HTMLElement;
  private readonly itemLabelEl: HTMLElement;
  private readonly itemUsesEl: HTMLElement;
  private readonly minimap: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly fpsEl: HTMLElement;
  /** Timestamp of the last FPS readout refresh (throttled). */
  private fpsShownAt = 0;
  /** F3 (M15) toggles the FPS readout; starts visible (M8 behaviour). */
  private fpsVisible = true;

  /**
   * Offscreen minimap layer (REVIEW M-23): the static track polyline and
   * start-line marker are drawn here once per track load (height-sorted
   * so upper roadways draw over lower ones, M11); the per-frame draw is
   * one drawImage plus the kart dots. Null until setTrackPath runs.
   */
  private mapLayer: HTMLCanvasElement | null = null;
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
      <div class="hud-item" hidden><span class="hud-item-label"></span><span class="hud-item-uses" hidden></span></div>
      <canvas class="hud-minimap" width="200" height="200"></canvas>
      <div class="hud-fps" hidden></div>
    `;
    container.appendChild(this.root);

    this.positionEl = this.require('.hud-position');
    this.lapEl = this.require('.hud-lap');
    this.timerEl = this.require('.hud-timer');
    this.countdownEl = this.require('.hud-countdown');
    this.bannerEl = this.require('.hud-banner');
    this.driftEl = this.require('.hud-drift');
    this.driftPips = Array.from(this.driftEl.querySelectorAll<HTMLElement>('.pip'));
    this.itemEl = this.require('.hud-item');
    this.itemLabelEl = this.require('.hud-item-label');
    this.itemUsesEl = this.require('.hud-item-uses');
    const minimap = this.root.querySelector<HTMLCanvasElement>('.hud-minimap');
    if (!minimap) throw new Error('Hud: minimap canvas missing');
    this.minimap = minimap;
    this.ctx = minimap.getContext('2d');
    this.fpsEl = this.require('.hud-fps');
  }

  /**
   * Precompute the minimap from spline centerline samples: a fitted, padded,
   * uniform-scale top-down view of the track. M11: takes the alt-route
   * branch paths too, and splits every path into height-sorted segments so
   * bridge crossings read correctly (upper road on top).
   */
  setTrackPath(
    main: readonly { x: number; y: number; z: number }[],
    branches: readonly { x: number; y: number; z: number }[][] = [],
  ): void {
    const size = this.minimap.width;
    const pad = 14;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of [...main, ...branches.flat()]) {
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

    const segments: { ax: number; ay: number; bx: number; by: number; y: number }[] = [];
    const addPath = (
      points: readonly { x: number; y: number; z: number }[],
      closed: boolean,
    ): void => {
      const count = closed ? points.length : points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = points[i]!;
        const b = points[(i + 1) % points.length]!;
        const ca = this.worldToCanvas(a.x, a.z);
        const cb = this.worldToCanvas(b.x, b.z);
        segments.push({ ax: ca.x, ay: ca.y, bx: cb.x, by: cb.y, y: Math.min(a.y, b.y) });
      }
    };
    addPath(main, true);
    for (const branch of branches) addPath(branch, false);
    segments.sort((p, q) => p.y - q.y);

    // REVIEW M-23: bake the static polyline + start marker into an
    // offscreen canvas once; drawMinimap then blits it per frame.
    const layer = document.createElement('canvas');
    layer.width = size;
    layer.height = size;
    const lctx = layer.getContext('2d');
    if (lctx) {
      lctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      lctx.lineWidth = 5;
      lctx.lineCap = 'round';
      lctx.beginPath();
      for (const seg of segments) {
        lctx.moveTo(seg.ax, seg.ay);
        lctx.lineTo(seg.bx, seg.by);
      }
      lctx.stroke();
      if (main.length > 0) {
        const start = this.worldToCanvas(main[0]!.x, main[0]!.z);
        lctx.fillStyle = '#ffffff';
        lctx.beginPath();
        lctx.arc(start.x, start.y, 3, 0, Math.PI * 2);
        lctx.fill();
      }
    }
    this.mapLayer = layer;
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

    // Item slot (§4.3): rolling cycles through labels for 1 s, then shows
    // the rolled item; Triple Nitro shows a uses badge.
    const rolling = state.itemRolling;
    const showItem = rolling || state.item !== null;
    this.itemEl.hidden = !showItem;
    this.itemEl.classList.toggle('rolling', rolling);
    if (showItem) {
      const info = rolling
        ? ITEM_LABELS[ITEM_TYPES[Math.floor(performance.now() / 90) % ITEM_TYPES.length]!]
        : state.item !== null
          ? ITEM_LABELS[state.item]
          : null;
      if (info) {
        this.itemLabelEl.textContent = info.label;
        this.itemEl.style.color = info.color;
        this.itemEl.style.borderColor = info.color;
      }
      const uses = rolling ? 0 : state.itemUses;
      this.itemUsesEl.hidden = uses <= 1;
      this.itemUsesEl.textContent = `x${uses}`;
    }

    // FPS readout (M8): refreshed at most every hudFpsIntervalSec; the
    // element stays hidden when the interval is 0. F3 (M15) toggles the
    // readout; it starts visible (M8 behaviour).
    const interval = CONFIG.performance.hudFpsIntervalSec;
    if (interval > 0 && this.fpsVisible) {
      const now = performance.now();
      if (now - this.fpsShownAt >= interval * 1000) {
        this.fpsShownAt = now;
        this.fpsEl.hidden = false;
        this.fpsEl.textContent = `${Math.round(state.fps)} FPS`;
      }
    } else {
      this.fpsEl.hidden = true;
    }

    this.drawMinimap(state.karts);
  }

  show(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  /** F3 (M15): toggle the FPS readout. Returns the new visibility. */
  toggleFps(): boolean {
    this.fpsVisible = !this.fpsVisible;
    this.fpsEl.hidden = !this.fpsVisible;
    return this.fpsVisible;
  }

  dispose(): void {
    this.root.remove();
  }

  private drawMinimap(karts: readonly HudKartDot[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const size = this.minimap.width;
    ctx.clearRect(0, 0, size, size);

    // Static track layer (REVIEW M-23): one blit instead of re-stroking
    // the whole polyline every frame.
    if (this.mapLayer) ctx.drawImage(this.mapLayer, 0, 0);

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
