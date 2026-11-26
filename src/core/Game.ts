import { Input } from './input';
import { Kart } from '../kart/Kart';
import { PlayerController } from '../kart/PlayerController';
import { Renderer } from '../render/Renderer';
import { ChaseCamera } from '../render/ChaseCamera';
import { createKartModel } from '../render/kartModel';
import { buildTrack } from '../render/TrackBuilder';
import { Spline } from '../track/spline';
import { SplineTrackQuery } from '../track/TrackQuery';
import { testOval } from '../track/tracks/testOval';
import { Race } from '../race/Race';
import { Hud } from '../ui/hud';
import { ResultsScreen } from '../ui/results';
import { CONFIG } from '../config';

/**
 * Top-level game state machine (PLAN.md §3):
 * Menu -> Loading -> Countdown -> Racing -> Results (and Paused from Racing).
 *
 * M3: countdown -> racing -> results on the test oval, solo. Menus, the
 * Grand Prix flow and the other tracks arrive in M6; AI opponents in M4.
 */

export type GameState = 'menu' | 'loading' | 'countdown' | 'racing' | 'paused' | 'results';

const PLAYER_COLOR = 0xe0503c;

export class Game {
  private state: GameState = 'countdown';
  private readonly renderer: Renderer;
  private readonly input = new Input();
  private readonly kart: Kart;
  private readonly controller: PlayerController;
  private readonly trackQuery: SplineTrackQuery;
  private readonly spline: Spline;
  private readonly kartModel;
  private readonly chaseCamera: ChaseCamera;
  private readonly hud: Hud;
  private readonly results: ResultsScreen;
  private readonly pauseOverlay: HTMLElement;
  private race: Race;
  /** State to restore when unpausing (countdown or racing). */
  private prePauseState: GameState = 'racing';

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

    this.renderer = new Renderer(container);
    this.renderer.setTheme(def.theme);
    this.renderer.add(buildTrack(def, this.spline));

    const grid = this.spline.gridPosition(0, 1);
    this.kart = new Kart({ id: 0, name: 'Player', color: PLAYER_COLOR });
    this.kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
    this.race = this.createRace();

    this.controller = new PlayerController(this.input);
    this.kartModel = createKartModel(PLAYER_COLOR);
    this.renderer.add(this.kartModel.group);

    this.chaseCamera = new ChaseCamera(this.renderer.camera);
    this.chaseCamera.snapBehind(this.kart.renderState(1));

    this.hud = new Hud(container);
    this.hud.setTrackPath(this.spline.samples.map((s) => s.pos));
    this.results = new ResultsScreen(container);

    this.pauseOverlay = document.createElement('div');
    this.pauseOverlay.className = 'pause-overlay hidden';
    const pauseTitle = document.createElement('div');
    pauseTitle.className = 'pause-title';
    pauseTitle.textContent = 'PAUSED';
    this.pauseOverlay.appendChild(pauseTitle);
    container.appendChild(this.pauseOverlay);

    this.input.attach();
    window.addEventListener('blur', this.onBlur);
    console.info(`[game] state -> ${this.state} (track: ${def.name})`);
  }

  /** Exposed for headless smoke tests (Playwright) and debugging. */
  get phase(): GameState {
    return this.state;
  }

  get playerSpeed(): number {
    return this.kart.speed;
  }

  get playerBoosting(): boolean {
    return this.kart.boosting;
  }

  get playerHeading(): number {
    return this.kart.heading;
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

    const kartInput = this.controller.update(dt);
    this.race.update(dt, [this.kart], [kartInput], this.trackQuery);

    if (this.race.phase === 'finished') {
      this.showResults();
    }

    this.input.endTick();
  }

  /** Render one frame. */
  render(alpha: number, frameDt: number): void {
    const s = this.kart.renderState(alpha);
    this.kartModel.group.position.set(s.x, s.y, s.z);
    this.kartModel.group.rotation.y = s.heading;
    this.kartModel.setSteer(s.steerAngle);
    this.kartModel.spinWheels(this.kart.speed * frameDt);

    this.renderer.updateShadowTarget(s.x, s.z);
    this.chaseCamera.update(frameDt, s, this.input.isDown('lookBack'));

    // FOV widens slightly during a boost (PLAN.md §4.9).
    const targetFov = this.kart.boosting
      ? CONFIG.renderer.fovDeg * CONFIG.camera.boostFovMul
      : CONFIG.renderer.fovDeg;
    const camera = this.renderer.camera;
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-8 * frameDt));
    camera.updateProjectionMatrix();

    if (this.state !== 'results') this.updateHud();
    this.renderer.render();
  }

  dispose(): void {
    window.removeEventListener('blur', this.onBlur);
    this.input.detach();
    this.hud.dispose();
    this.results.dispose();
    this.pauseOverlay.remove();
    this.renderer.dispose();
  }

  private isPaused(): boolean {
    return this.state === 'paused';
  }

  private createRace(): Race {
    // The grid sits behind the line; seed the tracker with the slot's t so
    // the first line crossing is detected as the start of lap 1.
    const gridT = this.spline.gridPosition(0, 1).t;
    return new Race([this.kart], testOval.laps, gridT);
  }

  private restartRace(): void {
    const grid = this.spline.gridPosition(0, 1);
    this.kart.resetTo(grid.x, grid.y, grid.z, grid.heading);
    this.race = this.createRace();
    this.results.hide();
    this.state = 'countdown';
    this.chaseCamera.snapBehind(this.kart.renderState(1));
    console.info('[game] state -> countdown (restart)');
  }

  private showResults(): void {
    if (this.state === 'results') return;
    this.state = 'results';
    const state = this.race.stateOf(this.kart);
    const standing = this.race.standings([this.kart])[0]!;
    this.results.show({
      position: standing.position,
      totalKarts: 1,
      totalTime: state.finishTime ?? this.race.time,
      bestLap: state.bestLap,
      lapTimes: state.lapTimes,
    });
    console.info('[game] state -> results');
  }

  private updateHud(): void {
    const state = this.race.stateOf(this.kart);
    const standing = this.race.standings([this.kart])[0]!;
    this.hud.update({
      position: standing.position,
      totalKarts: 1,
      lap: state.tracker.currentLap,
      totalLaps: state.tracker.totalLaps,
      time: this.race.time,
      countdown: this.race.countdownDisplay(),
      finalLap: state.tracker.onFinalLap,
      wrongWay: this.race.wrongWay(state),
      karts: [{ x: this.kart.x, z: this.kart.z, color: this.kart.color, isPlayer: true }],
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
    this.pauseOverlay.classList.toggle('hidden', !paused);
    console.info(`[game] ${paused ? 'paused' : 'resumed'}`);
  }
}
