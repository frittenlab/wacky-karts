import { Input } from './input';
import { Kart } from '../kart/Kart';
import { PlayerController } from '../kart/PlayerController';
import { AIController } from '../kart/AIController';
import type { KartController, KartInput } from '../kart/Kart';
import { ItemSystem } from '../items/ItemSystem';
import { RaceView } from '../render/raceView';
import { Spline } from '../track/spline';
import { SplineTrackQuery } from '../track/TrackQuery';
import { testOval } from '../track/tracks/testOval';
import { Rng } from './rng';
import { Race } from '../race/Race';
import { Hud } from '../ui/hud';
import { ResultsScreen } from '../ui/results';
import { PauseOverlay } from '../ui/pause';
import { CONFIG } from '../config';

/**
 * Top-level game state machine (PLAN.md §3):
 * Menu -> Loading -> Countdown -> Racing -> Results (and Paused from Racing).
 *
 * M4: solo race against 7 AI opponents on the test oval. Menus, the Grand
 * Prix flow, items and the other tracks arrive in M5/M6.
 *
 * This class is the composition root: it wires simulation (kart/, race/),
 * rendering (render/raceView) and UI (ui/) together, but contains no
 * rendering code itself (PLAN.md §4.9 layering rule).
 */

export type GameState = 'menu' | 'loading' | 'countdown' | 'racing' | 'paused' | 'results';

/** Base RNG seed for AI behaviour; +1 per race keeps runs varied but
 *  still deterministic. */
const AI_SEED_BASE = 0x5eed;
/** Base RNG seed for item rolls; +1 per race, same idea. */
const ITEM_SEED_BASE = 0x17e7;

export class Game {
  private state: GameState = 'countdown';
  private readonly view: RaceView;
  private readonly input = new Input();
  private readonly trackQuery: SplineTrackQuery;
  private readonly spline: Spline;
  private readonly hud: Hud;
  private readonly results: ResultsScreen;
  private readonly pause: PauseOverlay;

  /** Player first, then the AI roster; grid slots come from the track. */
  private readonly karts: readonly Kart[];
  /** Kart body colours, parallel to `karts` (look data for render/ and ui/). */
  private readonly colors: readonly number[];
  private controllers: readonly KartController[];
  private race: Race;
  private items: ItemSystem;
  private raceCount = 0;

  private readonly onBlur = (): void => {
    // PLAN.md §4.1: losing focus clears keys and pauses the race.
    if ((this.state === 'racing' || this.state === 'countdown') && !this.isPaused()) {
      this.setPaused(true);
    }
  };

  constructor(container: HTMLElement) {
    const def = testOval;
    this.spline = new Spline(def.points);
    this.trackQuery = new SplineTrackQuery(def, this.spline);

    this.view = new RaceView(container);
    this.view.loadTrack(def, this.spline);

    // --- Karts: the player plus the AI roster on the 8-slot grid ---------
    const totalSlots = 1 + CONFIG.ai.count;
    const playerSlot = CONFIG.ai.playerGridSlot;
    this.karts = [
      new Kart({ id: 0, name: CONFIG.player.name }),
      ...CONFIG.ai.roster.map((r, i) => new Kart({ id: i + 1, name: r.name })),
    ];
    this.colors = [CONFIG.player.color, ...CONFIG.ai.roster.map((r) => r.color)];
    for (const color of this.colors) this.view.addKart(color);
    this.placeKartsOnGrid(playerSlot, totalSlots);

    this.controllers = [];
    this.race = this.createRace();
    this.createControllers();
    this.items = this.createItems();

    this.view.snapBehind(this.player.renderState(1));

    this.hud = new Hud(container);
    this.hud.setTrackPath(this.spline.samples.map((s) => s.pos));
    this.results = new ResultsScreen(container);
    this.pause = new PauseOverlay(container);

    this.input.attach();
    window.addEventListener('blur', this.onBlur);
    console.info(`[game] state -> ${this.state} (track: ${def.name}, ${totalSlots} karts)`);
  }

  private get player(): Kart {
    return this.karts[0]!;
  }

  /** Exposed for headless smoke tests (Playwright) and debugging. */
  get phase(): GameState {
    return this.state;
  }

  get playerSpeed(): number {
    return this.player.speed;
  }

  get playerBoosting(): boolean {
    return this.player.boosting;
  }

  get playerHeading(): number {
    return this.player.heading;
  }

  /** Held item of the player kart (smoke-test helper; §4.3). */
  get playerItem(): string | null {
    return this.player.item;
  }

  /**
   * Signed lateral offset of the player from the centerline (positive =
   * left of travel). Smoke-test helper for steering towards the line.
   */
  get playerLateral(): number {
    return this.trackQuery.nearest(this.player.x, this.player.z).lateral;
  }

  /**
   * Positions of all item boxes and whether they are currently active
   * (smoke-test helper; the pickup test steers towards an active box).
   */
  get itemBoxes(): { x: number; z: number; active: boolean }[] {
    return this.items.renderState.boxes.map((b) => ({ x: b.x, z: b.z, active: b.active }));
  }

  /** Player position (smoke-test helper). */
  get playerPosition(): { x: number; z: number } {
    return { x: this.player.x, z: this.player.z };
  }

  /**
   * Heading of the track tangent at the player's position (smoke-test
   * helper for the steering controller).
   */
  get playerTrackTangentHeading(): number {
    const n = this.trackQuery.nearest(this.player.x, this.player.z);
    return Math.atan2(n.tangent.x, n.tangent.z);
  }

  /** Uses left on the held item (smoke-test helper; §4.3). */
  get playerItemUses(): number {
    return this.player.itemUses;
  }

  get kartCount(): number {
    return this.karts.length;
  }

  /** True once at least one AI opponent is rolling (smoke-test helper). */
  get anyAiMoving(): boolean {
    return this.karts.slice(1).some((kart) => Math.abs(kart.speed) > 5);
  }

  /** Fixed-timestep simulation tick. */
  update(dt: number): void {
    const canTogglePause =
      this.state === 'racing' || this.state === 'countdown' || this.state === 'paused';
    if (this.input.justPressed('pause') && canTogglePause) {
      this.setPaused(!this.isPaused());
    }
    if (this.isPaused()) {
      this.input.endTick();
      return;
    }

    if (this.state === 'results') {
      if (this.input.justPressed('confirm')) this.restartRace();
      this.input.endTick();
      return;
    }

    const inputs: KartInput[] = this.controllers.map((controller) => controller.update(dt));
    this.race.update(dt, this.karts, inputs, this.trackQuery);

    // Items run after the karts move, using this tick's standings.
    const positions = new Map(
      this.race.standings(this.karts).map((row) => [row.kart.id, row.position]),
    );
    this.items.update(dt, this.karts, inputs, this.trackQuery, positions);

    if (this.race.phase === 'finished') {
      this.showResults();
    }

    this.input.endTick();
  }

  /** Render one frame. */
  render(alpha: number, frameDt: number): void {
    this.view.syncItems(this.items.renderState, frameDt);
    this.view.render(this.karts, this.player, alpha, frameDt, this.input.isDown('lookBack'));
    if (this.state !== 'results') this.updateHud();
  }

  dispose(): void {
    window.removeEventListener('blur', this.onBlur);
    this.input.detach();
    this.hud.dispose();
    this.results.dispose();
    this.pause.dispose();
    this.view.dispose();
  }

  private isPaused(): boolean {
    return this.state === 'paused';
  }

  /** Reset every kart to its grid slot (player keeps `playerGridSlot`). */
  private placeKartsOnGrid(playerSlot: number, totalSlots: number): void {
    let aiIndex = 0;
    for (let slot = 0; slot < totalSlots; slot++) {
      const kart = slot === playerSlot ? this.player : this.karts[1 + aiIndex++]!;
      const grid = this.spline.gridPosition(slot, totalSlots);
      kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
    }
  }

  private gridT(kart: Kart): number {
    // The tracker seed is the kart's own arc position: the grid sits behind
    // the line, so the first crossing starts lap 1 for every kart.
    const n = this.spline.nearest(kart.x, kart.z);
    return n.t;
  }

  private createRace(): Race {
    return new Race(
      this.karts,
      testOval.laps,
      this.karts.map((kart) => this.gridT(kart)),
    );
  }

  private createControllers(): void {
    const rng = new Rng(AI_SEED_BASE + this.raceCount);
    const playerProgress = (): number => this.race.stateOf(this.player).tracker.progress;
    this.controllers = [
      new PlayerController(this.input),
      ...this.karts.slice(1).map(
        (kart) =>
          new AIController({
            kart,
            track: this.trackQuery,
            rng,
            playerProgress,
            ownProgress: () => this.race.stateOf(kart).tracker.progress,
          }),
      ),
    ];
  }

  private createItems(): ItemSystem {
    return new ItemSystem(
      testOval.itemBoxRows,
      this.spline,
      new Rng(ITEM_SEED_BASE + this.raceCount),
    );
  }

  private restartRace(): void {
    this.raceCount++;
    this.placeKartsOnGrid(CONFIG.ai.playerGridSlot, 1 + CONFIG.ai.count);
    this.race = this.createRace();
    this.createControllers();
    this.items = this.createItems();
    this.results.hide();
    this.state = 'countdown';
    this.view.snapBehind(this.player.renderState(1));
    console.info('[game] state -> countdown (restart)');
  }

  private showResults(): void {
    if (this.state === 'results') return;
    this.state = 'results';
    const state = this.race.stateOf(this.player);
    const standing = this.race.standings(this.karts).find((row) => row.kart === this.player)!;
    this.results.show({
      position: standing.position,
      totalKarts: this.karts.length,
      totalTime: state.finishTime ?? this.race.time,
      bestLap: state.bestLap,
      lapTimes: state.lapTimes,
    });
    console.info('[game] state -> results');
  }

  private updateHud(): void {
    const state = this.race.stateOf(this.player);
    const standing = this.race.standings(this.karts).find((row) => row.kart === this.player)!;
    this.hud.update({
      position: standing.position,
      totalKarts: this.karts.length,
      lap: state.tracker.currentLap,
      totalLaps: state.tracker.totalLaps,
      time: this.race.time,
      countdown: this.race.countdownDisplay(),
      finalLap: state.tracker.onFinalLap,
      wrongWay: this.race.wrongWay(state),
      karts: this.karts.map((kart, i) => ({
        x: kart.x,
        z: kart.z,
        color: this.colors[i]!,
        isPlayer: kart === this.player,
      })),
      drifting: this.player.drifting,
      driftLevel: this.player.driftLevel,
      driftCharge: this.player.driftCharge,
      item: this.player.item,
      itemUses: this.player.itemUses,
      itemRolling: this.player.itemRollTimer > 0,
    });
  }

  private setPaused(paused: boolean): void {
    if (paused === this.isPaused()) return;
    if (paused) {
      this.prePauseState = this.state;
      this.state = 'paused';
    } else {
      this.state = this.prePauseState;
    }
    this.input.clear();
    this.pause.setVisible(paused);
    console.info(`[game] ${paused ? 'paused' : 'resumed'}`);
  }

  /** State to restore when unpausing (countdown or racing). */
  private prePauseState: GameState = 'racing';
}
