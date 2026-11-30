import * as THREE from 'three';
import { CHARACTERS, KART_BODIES, displayStats } from '../kart/roster';
import type { CharacterDef, KartBodyDef } from '../kart/roster';
import type { Selection } from '../core/selection';
import type { AssetLibrary } from '../render/assets';
import { createKartModel } from '../render/kartModel';

/**
 * Character + kart select screen (PLAN.md M14): a two-stage keyboard-only
 * flow - pick one of 8 characters (4x2 grid), then one of 4 karts - with
 * live stat bars and a 3D turntable preview of the current combination.
 *
 * Like SetupScreen, this class is pure DOM/three.js cursor state: input
 * handling, persistence and the transition into the race live in
 * core/Game, which reads `selection` after the final confirm.
 */

/** Character grid layout: 4 columns x 2 rows. */
const GRID_COLS = 4;
const GRID_ROWS = Math.ceil(CHARACTERS.length / GRID_COLS);

const STAT_ROWS: readonly [keyof ReturnType<typeof displayStats>, string][] = [
  ['speed', 'SPEED'],
  ['accel', 'ACCEL'],
  ['handling', 'HANDLE'],
  ['weight', 'WEIGHT'],
];

/** Where the Esc key should take the player, per stage. */
export type SelectBack = 'character-stage' | 'setup';

/**
 * The 3D turntable: a small dedicated WebGL context (its own scene,
 * lights and camera) rendering the selected character in the selected
 * kart, spinning slowly. Runs its own rAF loop while the screen is shown;
 * the race renderer is idle at that point, so the two never coexist.
 */
class Turntable {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private model: ReturnType<typeof createKartModel> | null = null;
  private raf = 0;
  private lastTime = 0;
  private clock = 0;

  constructor(
    canvas: HTMLCanvasElement,
    /** M15: committed glTF models for the preview, when loaded. */
    private readonly assets: AssetLibrary | null = null,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(canvas.width, canvas.height, false);
    // Same light rig as the race renderer: hemi + ambient + one sun.
    this.scene.add(new THREE.HemisphereLight(0xdff0ff, 0x50603c, 0.6));
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.3));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.3);
    sun.position.set(4, 7, 3);
    this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
    this.camera.position.set(3.6, 2.5, 4.4);
    this.camera.lookAt(0, 0.85, 0);
  }

  /** Swap the shown racer (shared geometries make this cheap). */
  set(color: number, bodyId: KartBodyDef['id'], characterId: string): void {
    if (this.model) this.scene.remove(this.model.group);
    this.model = createKartModel(color, bodyId, characterId, this.assets ?? undefined);
    this.scene.add(this.model.group);
  }

  start(): void {
    if (this.raf) return;
    this.lastTime = performance.now();
    const frame = (now: number): void => {
      this.raf = requestAnimationFrame(frame);
      const dt = Math.min((now - this.lastTime) / 1000, 0.1);
      this.lastTime = now;
      this.clock += dt;
      if (this.model) {
        this.model.group.rotation.y += dt * 0.9;
        // Idle sway so the driver reads as alive on the turntable.
        this.model.updateDriver(dt, {
          lean: Math.sin(this.clock * 1.3) * 0.35,
          lookBack: false,
          flailing: false,
          landing: 0,
          finishPlace: null,
        });
      }
      this.renderer.render(this.scene, this.camera);
    };
    this.raf = requestAnimationFrame(frame);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  dispose(): void {
    this.stop();
    if (this.model) this.scene.remove(this.model.group);
    this.renderer.dispose();
  }
}

export class SelectScreen {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly gridEl: HTMLElement;
  private readonly kartRowEl: HTMLElement;
  private readonly nameEl: HTMLElement;
  private readonly classEl: HTMLElement;
  private readonly statBars: readonly HTMLElement[];
  private readonly turntable: Turntable;
  private readonly tiles: HTMLElement[] = [];
  private readonly kartTiles: HTMLElement[] = [];

  private stage: 'character' | 'kart' = 'character';
  private charIndex = 0;
  private kartIndex = 0;
  /** Livery colour for the custom racer (the setup-screen palette). */
  private playerColor = 0xffffff;

  constructor(container: HTMLElement, assets?: AssetLibrary) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-select hidden';
    this.root.innerHTML = `
      <div class="menu-title"></div>
      <div class="select-panel">
        <div class="select-left">
          <div class="select-grid"></div>
          <div class="select-karts"></div>
        </div>
        <div class="select-right">
          <canvas class="select-preview" width="320" height="320"></canvas>
          <div class="select-name"></div>
          <div class="select-class"></div>
          <div class="select-stats"></div>
        </div>
      </div>
      <div class="screen-hint">ARROWS choose &nbsp;·&nbsp; ENTER confirm &nbsp;·&nbsp; ESC back</div>
    `;
    container.appendChild(this.root);
    this.titleEl = this.require('.menu-title');

    this.gridEl = this.require('.select-grid');
    for (const character of CHARACTERS) {
      const tile = document.createElement('div');
      tile.className = 'select-tile';
      const swatch = document.createElement('span');
      swatch.className = 'select-swatch';
      const name = document.createElement('span');
      name.textContent = character.name;
      tile.append(swatch, name);
      this.gridEl.appendChild(tile);
      this.tiles.push(tile);
    }

    this.kartRowEl = this.require('.select-karts');
    for (const body of KART_BODIES) {
      const tile = document.createElement('div');
      tile.className = 'select-kart';
      tile.textContent = body.name;
      this.kartRowEl.appendChild(tile);
      this.kartTiles.push(tile);
    }

    this.nameEl = this.require('.select-name');
    this.classEl = this.require('.select-class');
    const statsEl = this.require('.select-stats');
    const bars: HTMLElement[] = [];
    for (const [, label] of STAT_ROWS) {
      const row = document.createElement('div');
      row.className = 'stat-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'stat-label';
      labelEl.textContent = label;
      const bar = document.createElement('span');
      bar.className = 'stat-bar';
      for (let i = 0; i < 5; i++) {
        bar.appendChild(document.createElement('i'));
      }
      row.append(labelEl, bar);
      statsEl.appendChild(row);
      bars.push(bar);
    }
    this.statBars = bars;

    const canvas = this.root.querySelector<HTMLCanvasElement>('.select-preview');
    if (!canvas) throw new Error('SelectScreen: preview canvas missing');
    this.turntable = new Turntable(canvas, assets);
  }

  private require(selector: string): HTMLElement {
    const el = this.root.querySelector(selector);
    if (!el) throw new Error(`SelectScreen: ${selector} missing`);
    return el as HTMLElement;
  }

  /** The currently highlighted combination. */
  get selection(): Selection {
    return {
      character: CHARACTERS[this.charIndex]!,
      kart: KART_BODIES[this.kartIndex]!,
    };
  }

  /** Current stage (Game keys its Esc behaviour off this). */
  get stageOf(): 'character' | 'kart' {
    return this.stage;
  }

  /** Show the screen with a preselected combination (the last choice). */
  show(initial: Selection, playerColor: number): void {
    this.charIndex = Math.max(
      0,
      CHARACTERS.findIndex((c) => c.id === initial.character.id),
    );
    this.kartIndex = Math.max(
      0,
      KART_BODIES.findIndex((k) => k.id === initial.kart.id),
    );
    this.playerColor = playerColor;
    this.stage = 'character';
    this.root.classList.remove('hidden');
    this.refresh();
    this.turntable.start();
  }

  hide(): void {
    this.root.classList.add('hidden');
    this.turntable.stop();
  }

  dispose(): void {
    this.turntable.dispose();
    this.root.remove();
  }

  /**
   * Move the cursor. In the character stage the grid is 2D (dx/dy); in
   * the kart stage only left/right (dx) moves, wrapping around.
   */
  move(dx: number, dy: number): void {
    if (this.stage === 'character') {
      const col = ((this.charIndex % GRID_COLS) + dx + GRID_COLS) % GRID_COLS;
      const row = (Math.floor(this.charIndex / GRID_COLS) + dy + GRID_ROWS) % GRID_ROWS;
      this.charIndex = row * GRID_COLS + col;
    } else {
      this.kartIndex = (this.kartIndex + dx + KART_BODIES.length) % KART_BODIES.length;
    }
    this.refresh();
  }

  /**
   * Enter: character stage moves on to the kart stage; kart stage
   * confirms and returns the selection (null = keep going).
   */
  advance(): Selection | null {
    if (this.stage === 'character') {
      this.stage = 'kart';
      this.refresh();
      return null;
    }
    return this.selection;
  }

  /** Esc: back one stage. Returns where the player ended up. */
  back(): SelectBack {
    if (this.stage === 'kart') {
      this.stage = 'character';
      this.refresh();
      return 'character-stage';
    }
    return 'setup';
  }

  /** Livery colour of a character (the custom racer takes the palette). */
  private colorOf(character: CharacterDef): number {
    return character.isPlayerDefault ? this.playerColor : character.color;
  }

  private refresh(): void {
    this.titleEl.textContent =
      this.stage === 'character' ? 'CHOOSE YOUR RACER' : 'CHOOSE YOUR KART';
    const character = CHARACTERS[this.charIndex]!;
    const kart = KART_BODIES[this.kartIndex]!;

    // Character tiles: selected in stage 1, "picked" (kept highlighted)
    // while choosing the kart.
    this.tiles.forEach((tile, i) => {
      const swatch = tile.querySelector('.select-swatch') as HTMLElement;
      swatch.style.background = `#${this.colorOf(CHARACTERS[i]!).toString(16).padStart(6, '0')}`;
      tile.classList.toggle('selected', this.stage === 'character' && i === this.charIndex);
      tile.classList.toggle('picked', this.stage === 'kart' && i === this.charIndex);
    });
    this.kartTiles.forEach((tile, i) => {
      tile.classList.toggle('selected', this.stage === 'kart' && i === this.kartIndex);
    });

    // Live stat bars: the final combined stats of character + kart.
    const stats = displayStats(character, kart.id);
    this.statBars.forEach((bar, row) => {
      const value = stats[STAT_ROWS[row]![0]];
      const segments = bar.children;
      for (let i = 0; i < segments.length; i++) {
        segments[i]!.classList.toggle('on', i < value);
      }
    });
    this.nameEl.textContent = `${character.name} · ${kart.name}`;
    this.classEl.textContent = `${character.weightClass} weight · ${kart.name} frame`;
    this.turntable.set(this.colorOf(character), kart.id, character.id);
  }
}
