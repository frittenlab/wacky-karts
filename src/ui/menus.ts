/**
 * Menu screens (PLAN.md §4.7, M6): title, main menu, race setup with track
 * minimap previews, and the controls reference. Plain DOM, keyboard-driven;
 * cursor state lives here, input handling in core/Game.
 */

import { CONFIG } from '../config';
import type { AiDifficulty } from '../kart/AIController';
import type { TrackDef } from '../track/TrackDef';
import { Spline } from '../track/spline';

const DIFFICULTIES: readonly AiDifficulty[] = ['easy', 'normal', 'hard'];
const DIFFICULTY_LABELS: Readonly<Record<AiDifficulty, string>> = {
  easy: 'Easy',
  normal: 'Normal',
  hard: 'Hard',
};

function require(root: HTMLElement, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Menus: element ${selector} missing`);
  return el;
}

/** Formats a lap time; null renders as a dash. */
function formatTime(seconds: number | null): string {
  if (seconds === null) return '-';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** "TURBO KARTS - press Enter" splash. */
export class TitleScreen {
  private readonly root: HTMLElement;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-title hidden';
    this.root.innerHTML = `
      <div class="title-logo">TURBO<span>KARTS</span></div>
      <div class="title-sub">an arcade kart racer</div>
      <div class="screen-hint">Press ENTER</div>
    `;
    container.appendChild(this.root);
  }

  show(): void {
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  dispose(): void {
    this.root.remove();
  }
}

/** Main menu: Single Race / Grand Prix / Controls. */
export class MainMenu {
  private static readonly ITEMS = ['Single Race', 'Grand Prix', 'Controls'] as const;
  private readonly root: HTMLElement;
  private readonly rows: readonly HTMLElement[];
  private index = 0;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-menu hidden';
    this.root.innerHTML = `
      <div class="menu-title">TURBO KARTS</div>
      <div class="menu-list"></div>
      <div class="screen-hint">↑↓ select &nbsp;·&nbsp; ENTER confirm</div>
    `;
    container.appendChild(this.root);
    const list = require(this.root, '.menu-list');
    this.rows = MainMenu.ITEMS.map((label) => {
      const row = document.createElement('div');
      row.className = 'menu-item';
      row.textContent = label;
      list.appendChild(row);
      return row;
    });
  }

  /** 0 = Single Race, 1 = Grand Prix, 2 = Controls. */
  get selected(): number {
    return this.index;
  }

  move(delta: number): void {
    const n = MainMenu.ITEMS.length;
    this.index = (this.index + delta + n) % n;
    this.highlight();
  }

  show(): void {
    this.root.classList.remove('hidden');
    this.index = 0;
    this.highlight();
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  dispose(): void {
    this.root.remove();
  }

  private highlight(): void {
    this.rows.forEach((row, i) => row.classList.toggle('selected', i === this.index));
  }
}

/**
 * Race setup: track (Single Race only, with a minimap preview and the best
 * lap), AI difficulty, kart colour and START. In GP mode the track row is
 * replaced by the cup's race list.
 */
export class SetupScreen {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly trackRow: HTMLElement;
  private readonly trackNameEl: HTMLElement;
  private readonly trackMetaEl: HTMLElement;
  private readonly trackBestEl: HTMLElement;
  private readonly gpRow: HTMLElement;
  private readonly gpListEl: HTMLElement;
  private readonly difficultyRow: HTMLElement;
  private readonly difficultyEl: HTMLElement;
  private readonly colorRow: HTMLElement;
  private readonly colorEl: HTMLElement;
  private readonly startRow: HTMLElement;
  private readonly preview: HTMLCanvasElement;
  private readonly previewCtx: CanvasRenderingContext2D | null;
  /** Centerline samples per track, for the minimap preview. */
  private readonly paths: readonly { x: number; z: number }[][];

  private mode: 'single' | 'gp' = 'single';
  private cursor = 0;
  private trackIndex = 0;
  private difficulty: AiDifficulty = CONFIG.ai.defaultDifficulty;
  private colorIndex = 0;
  /** Best lap per track id, for display only. */
  private bestLaps: Record<string, number> = {};

  constructor(
    container: HTMLElement,
    private readonly tracks: readonly TrackDef[],
  ) {
    this.paths = tracks.map((def) => {
      const spline = new Spline(def.points, 16);
      return spline.samples.map((s) => ({ x: s.pos.x, z: s.pos.z }));
    });

    this.root = document.createElement('div');
    this.root.className = 'screen screen-setup hidden';
    this.root.innerHTML = `
      <div class="menu-title"></div>
      <div class="setup-panel">
        <div class="setup-rows"></div>
        <canvas class="setup-preview" width="240" height="240"></canvas>
      </div>
      <div class="screen-hint">↑↓ select &nbsp;·&nbsp; ←→ change &nbsp;·&nbsp; ENTER confirm</div>
    `;
    container.appendChild(this.root);
    this.titleEl = require(this.root, '.menu-title');

    const rowsEl = require(this.root, '.setup-rows');
    const mkValue = (): HTMLElement => {
      const el = document.createElement('span');
      el.className = 'setup-value';
      return el;
    };
    const mkRow = (label: string, value: HTMLElement): HTMLElement => {
      const row = document.createElement('div');
      row.className = 'setup-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'setup-label';
      labelEl.textContent = label;
      row.append(labelEl, value);
      rowsEl.appendChild(row);
      return row;
    };

    this.trackRow = mkRow('Track', mkValue());
    this.trackNameEl = require(this.trackRow, '.setup-value');
    this.trackMetaEl = mkValue();
    this.trackRow.appendChild(this.trackMetaEl);
    this.trackBestEl = mkValue();
    this.trackRow.appendChild(this.trackBestEl);

    this.gpRow = mkRow('Races', mkValue());
    this.gpListEl = require(this.gpRow, '.setup-value');

    this.difficultyEl = mkValue();
    this.difficultyRow = mkRow('Difficulty', this.difficultyEl);

    this.colorEl = mkValue();
    this.colorRow = mkRow('Colour', this.colorEl);

    this.startRow = document.createElement('div');
    this.startRow.className = 'setup-row setup-start';
    this.startRow.textContent = 'START';
    rowsEl.appendChild(this.startRow);

    const preview = this.root.querySelector<HTMLCanvasElement>('.setup-preview');
    if (!preview) throw new Error('SetupScreen: preview canvas missing');
    this.preview = preview;
    this.previewCtx = preview.getContext('2d');
  }

  /**
   * Cursor rows in display order for the current mode. The GP races list is
   * informational only (all three tracks are fixed), so it is not part of
   * the cursor.
   */
  private get rowEls(): readonly HTMLElement[] {
    return this.mode === 'single'
      ? [this.trackRow, this.difficultyRow, this.colorRow, this.startRow]
      : [this.difficultyRow, this.colorRow, this.startRow];
  }

  get trackIndexOf(): number {
    return this.trackIndex;
  }

  get difficultyOf(): AiDifficulty {
    return this.difficulty;
  }

  get colorIndexOf(): number {
    return this.colorIndex;
  }

  /** True when the cursor sits on START (confirm should begin the race). */
  get onStart(): boolean {
    return this.rowEls[this.cursor] === this.startRow;
  }

  show(mode: 'single' | 'gp'): void {
    this.mode = mode;
    this.cursor = 0;
    this.root.classList.remove('hidden');
    this.titleEl.textContent = mode === 'single' ? 'SINGLE RACE' : 'GRAND PRIX';
    this.trackRow.classList.toggle('hidden', mode === 'gp');
    this.gpRow.classList.toggle('hidden', mode === 'single');
    this.refresh();
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  /** Best-lap records, re-read whenever a race may have set one. */
  setBestLaps(bestLaps: Record<string, number>): void {
    this.bestLaps = bestLaps;
    this.refresh();
  }

  move(delta: number): void {
    const n = this.rowEls.length;
    this.cursor = (this.cursor + delta + n) % n;
    this.highlight();
  }

  /** Adjust the selected row's value (left = -1, right = +1). */
  adjust(delta: number): void {
    const row = this.rowEls[this.cursor];
    if (row === this.trackRow) {
      this.trackIndex = (this.trackIndex + delta + this.tracks.length) % this.tracks.length;
    } else if (row === this.difficultyRow) {
      const i = DIFFICULTIES.indexOf(this.difficulty);
      this.difficulty = DIFFICULTIES[(i + delta + DIFFICULTIES.length) % DIFFICULTIES.length]!;
    } else if (row === this.colorRow) {
      this.colorIndex =
        (this.colorIndex + delta + CONFIG.player.palette.length) % CONFIG.player.palette.length;
    } else {
      return;
    }
    this.refresh();
  }

  dispose(): void {
    this.root.remove();
  }

  private refresh(): void {
    const def = this.tracks[this.trackIndex]!;
    this.trackNameEl.textContent = `${this.trackIndex + 1}/${this.tracks.length}  ${def.name}`;
    this.trackMetaEl.textContent = `${def.difficulty} · ${def.laps} laps`;
    this.trackBestEl.textContent = `Best lap: ${formatTime(this.bestLaps[def.id] ?? null)}`;

    this.gpListEl.textContent = this.tracks.map((t, i) => `${i + 1}. ${t.name}`).join('    ');

    this.difficultyEl.textContent = DIFFICULTY_LABELS[this.difficulty];

    this.colorEl.textContent = '';
    const swatch = document.createElement('span');
    swatch.className = 'setup-swatch';
    const color = CONFIG.player.palette[this.colorIndex]!;
    swatch.style.background = `#${color.toString(16).padStart(6, '0')}`;
    this.colorEl.appendChild(swatch);

    this.drawPreview();
    this.highlight();
  }

  private highlight(): void {
    this.rowEls.forEach((row, i) => row.classList.toggle('selected', i === this.cursor));
  }

  private drawPreview(): void {
    const ctx = this.previewCtx;
    if (!ctx) return;
    const size = this.preview.width;
    ctx.clearRect(0, 0, size, size);
    const path = this.paths[this.trackIndex]!;
    const def = this.tracks[this.trackIndex]!;
    if (path.length < 2) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of path) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    const pad = 18;
    const scale = (size - pad * 2) / Math.max(maxX - minX, maxZ - minZ, 1);
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const toCanvas = (p: { x: number; z: number }): { x: number; y: number } => ({
      x: size / 2 + (p.x - cx) * scale,
      y: size / 2 + (p.z - cz) * scale,
    });

    // Road band, then a bright centerline in the track accent colour.
    ctx.lineJoin = 'round';
    for (const [width, color] of [
      [10, 'rgba(255, 255, 255, 0.25)'],
      [4, `#${def.theme.accentColor.toString(16).padStart(6, '0')}`],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      path.forEach((p, i) => {
        const c = toCanvas(p);
        if (i === 0) ctx.moveTo(c.x, c.y);
        else ctx.lineTo(c.x, c.y);
      });
      ctx.closePath();
      ctx.stroke();
    }

    // Start line: a white dot at the path origin.
    const first = toCanvas(path[0]!);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(first.x, first.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Full controls reference, reachable from the main menu (§4.1). */
export class ControlsScreen {
  private readonly root: HTMLElement;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-controls hidden';
    const rows: [string, string][] = [
      ['SPACE / ↑ / W', 'accelerate'],
      ['↓ / S', 'brake / reverse'],
      ['← → / A D', 'steer'],
      ['SHIFT', 'drift / hop (hold while turning)'],
      ['E / X', 'use item'],
      ['Q', 'look back'],
      ['ESC / P', 'pause'],
    ];
    this.root.innerHTML = `
      <div class="menu-title">CONTROLS</div>
      <div class="controls-grid"></div>
      <div class="screen-hint">ESC / ENTER back</div>
    `;
    const grid = require(this.root, '.controls-grid');
    for (const [key, action] of rows) {
      const keyEl = document.createElement('span');
      keyEl.className = 'key';
      keyEl.textContent = key;
      const actionEl = document.createElement('span');
      actionEl.textContent = action;
      grid.append(keyEl, actionEl);
    }
    container.appendChild(this.root);
  }

  show(): void {
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  dispose(): void {
    this.root.remove();
  }
}
