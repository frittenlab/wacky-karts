/**
 * Menu screens (PLAN.md §4.7, M6): title, main menu, race setup with track
 * minimap previews, and the controls reference. Plain DOM, keyboard-driven;
 * cursor state lives here, input handling in core/Game.
 */

import { CONFIG, GAME_TITLE } from '../config';
import { makeLogoCanvas } from '../render/logo';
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

/** "WACKY KARTS - press Enter" splash. */
export class TitleScreen {
  private readonly root: HTMLElement;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-title hidden';
    this.root.innerHTML = `
      <div class="title-logo"></div>
      <div class="title-sub">an arcade kart racer</div>
      <div class="screen-hint">Press ENTER</div>
    `;
    // M13: the title screen shows the drawn logo (render/logo.ts) - the
    // same wordmark the gantry and billboards carry, from the single
    // GAME_TITLE source of truth.
    const host = this.root.querySelector<HTMLElement>('.title-logo');
    host?.appendChild(makeLogoCanvas(960, 280));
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

/** Main menu: Single Race / Grand Prix / Controls / Options. */
export class MainMenu {
  private static readonly ITEMS = ['Single Race', 'Grand Prix', 'Controls', 'Options'] as const;
  private readonly root: HTMLElement;
  private readonly rows: readonly HTMLElement[];
  private index = 0;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-menu hidden';
    this.root.innerHTML = `
      <div class="menu-title">${GAME_TITLE.toUpperCase()}</div>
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
  /** Centerline sample paths per track - main loop plus branches (M11). */
  private readonly paths: readonly { x: number; y: number; z: number }[][][];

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
      const paths = [spline.samples.map((s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z }))];
      // Alt-route branches (M11): open splines, drawn as dimmer lines.
      for (const alt of def.altRoutes ?? []) {
        const branch = new Spline(alt.points, 16, false);
        paths.push(branch.samples.map((s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z })));
      }
      return paths;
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
    const paths = this.paths[this.trackIndex]!;
    const def = this.tracks[this.trackIndex]!;
    if (paths.length === 0 || paths[0]!.length < 2) return;

    // Fit the main loop and every branch into the canvas at one scale.
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of paths.flat()) {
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

    // Height-sorted segments across all paths (M11): where the layout
    // crosses itself the upper roadway draws over the lower one. The main
    // loop is index 0 (closed); branches are open and drawn slightly dimmer
    // so the fork reads as a shortcut.
    const segments: {
      ax: number;
      ay: number;
      bx: number;
      by: number;
      y: number;
      main: boolean;
    }[] = [];
    paths.forEach((path, pathIdx) => {
      const count = pathIdx === 0 ? path.length : path.length - 1;
      for (let i = 0; i < count; i++) {
        const a = path[i]!;
        const b = path[(i + 1) % path.length]!;
        const ca = toCanvas(a);
        const cb = toCanvas(b);
        segments.push({
          ax: ca.x,
          ay: ca.y,
          bx: cb.x,
          by: cb.y,
          y: Math.min(a.y, b.y),
          main: pathIdx === 0,
        });
      }
    });
    segments.sort((p, q) => p.y - q.y);

    // Road band, then a bright centerline in the track accent colour.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [width, mainColor, branchColor] of [
      [10, 'rgba(255, 255, 255, 0.25)', 'rgba(255, 255, 255, 0.16)'],
      [4, `#${def.theme.accentColor.toString(16).padStart(6, '0')}`, 'rgba(255, 255, 255, 0.45)'],
    ] as const) {
      for (const main of [true, false]) {
        ctx.strokeStyle = main ? mainColor : branchColor;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (const seg of segments) {
          if (seg.main !== main) continue;
          ctx.moveTo(seg.ax, seg.ay);
          ctx.lineTo(seg.bx, seg.by);
        }
        ctx.stroke();
      }
    }

    // Start line: a white dot at the main path origin.
    const first = toCanvas(paths[0]![0]!);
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
      ['M', 'toggle music'],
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

/** Structural view of audio/settings' AudioSettings, kept local so ui/
 * does not import from audio/ (Game passes the data across the layers). */
export interface AudioSettingsView {
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
}

/** Structural view of render/graphicsSettings's quality choice (M15). */
export interface GraphicsSettingsView {
  quality: string;
}

/**
 * Audio options (PLAN.md §4.8, M10): master / music / SFX volume sliders
 * and a mute toggle, plus the M15 graphics quality row. Pure DOM cursor
 * state like SetupScreen; input handling and persistence live in
 * core/Game, which reads `settings` after every change and applies +
 * saves them.
 */
export class OptionsScreen {
  /** Volume step per left/right press. */
  private static readonly STEP = 0.1;
  /** Quality preset cycle order (M15). */
  private static readonly QUALITIES = ['low', 'medium', 'high'] as const;

  private readonly root: HTMLElement;
  private readonly rows: HTMLElement[] = [];
  private readonly valueEls: HTMLElement[] = [];
  private readonly labels: readonly (keyof AudioSettingsView | 'quality')[] = [
    'master',
    'music',
    'sfx',
    'muted',
    'quality',
  ];
  private cursor = 0;
  private view: AudioSettingsView & GraphicsSettingsView = {
    master: 0.8,
    music: 0.7,
    sfx: 0.9,
    muted: false,
    quality: 'medium',
  };

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    // Own screen class: e2e tests locate the setup screen by
    // `.screen-setup`, so the options screen must not shadow it.
    this.root.className = 'screen screen-options hidden';
    this.root.innerHTML = `
      <div class="menu-title">OPTIONS</div>
      <div class="setup-panel">
        <div class="setup-rows"></div>
      </div>
      <div class="screen-hint">↑↓ select &nbsp;·&nbsp; ←→ change &nbsp;·&nbsp; ESC back</div>
    `;
    container.appendChild(this.root);
    const rowsEl = require(this.root, '.setup-rows');
    for (const label of ['Master volume', 'Music volume', 'SFX volume', 'Mute', 'Graphics']) {
      const row = document.createElement('div');
      row.className = 'setup-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'setup-label';
      labelEl.textContent = label;
      const valueEl = document.createElement('span');
      valueEl.className = 'setup-value';
      row.append(labelEl, valueEl);
      rowsEl.appendChild(row);
      this.rows.push(row);
      this.valueEls.push(valueEl);
    }
  }

  /** Current values (the Game applies and persists these). */
  get settings(): AudioSettingsView & GraphicsSettingsView {
    return { ...this.view };
  }

  show(settings: AudioSettingsView & GraphicsSettingsView): void {
    this.view = { ...settings };
    this.cursor = 0;
    this.root.classList.remove('hidden');
    this.refresh();
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  move(delta: number): void {
    const n = this.rows.length;
    this.cursor = (this.cursor + delta + n) % n;
    this.highlight();
  }

  /** Adjust the selected row: volumes step, the mute row toggles, the
   * quality row cycles Low -> Medium -> High (M15). */
  adjust(delta: number): void {
    const key = this.labels[this.cursor]!;
    if (key === 'muted') {
      if (delta !== 0) this.view.muted = !this.view.muted;
    } else if (key === 'quality') {
      const order = OptionsScreen.QUALITIES;
      const at = Math.max(0, order.indexOf(this.view.quality as (typeof order)[number]));
      this.view.quality = order[(at + Math.sign(delta) + order.length) % order.length]!;
    } else {
      const clamped = Math.min(1, Math.max(0, this.view[key] + delta * OptionsScreen.STEP));
      this.view[key] = Math.round(clamped * 10) / 10;
    }
    this.refresh();
  }

  /** Confirm on the mute/quality rows cycles them (like SetupScreen). */
  confirm(): boolean {
    const key = this.labels[this.cursor]!;
    if (key !== 'muted' && key !== 'quality') return false;
    if (key === 'quality') {
      this.adjust(1);
    } else {
      this.view.muted = !this.view.muted;
      this.refresh();
    }
    return true;
  }

  dispose(): void {
    this.root.remove();
  }

  private refresh(): void {
    for (const [i, key] of this.labels.entries()) {
      const el = this.valueEls[i]!;
      if (key === 'muted') {
        el.textContent = this.view.muted ? 'On' : 'Off';
      } else if (key === 'quality') {
        const q = this.view.quality;
        el.textContent = q.charAt(0).toUpperCase() + q.slice(1);
      } else {
        el.textContent = `${Math.round(this.view[key] * 100)}%`;
      }
    }
    this.highlight();
  }

  private highlight(): void {
    this.rows.forEach((row, i) => row.classList.toggle('selected', i === this.cursor));
  }
}
