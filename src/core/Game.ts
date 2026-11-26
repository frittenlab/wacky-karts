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

/**
 * Top-level game state machine (PLAN.md §3):
 * Menu -> Loading -> Countdown -> Racing -> Results (and Paused from Racing).
 *
 * M2: the machine is stubbed; the game goes straight into driving the test
 * oval with the player kart. Countdown/results arrive in M3, menus in M6.
 */

export type GameState = 'menu' | 'loading' | 'countdown' | 'racing' | 'paused' | 'results';

const PLAYER_COLOR = 0xe0503c;

export class Game {
  private state: GameState = 'racing';
  private paused = false;

  private readonly renderer: Renderer;
  private readonly input = new Input();
  private readonly kart: Kart;
  private readonly controller: PlayerController;
  private readonly trackQuery: SplineTrackQuery;
  private readonly kartModel;
  private readonly chaseCamera: ChaseCamera;
  private readonly onBlur = (): void => {
    // PLAN.md §4.1: losing focus clears keys and pauses the race.
    if (this.state === 'racing' && !this.paused) this.setPaused(true);
  };

  constructor(container: HTMLElement) {
    const def = testOval;
    const spline = new Spline(def.points);
    this.trackQuery = new SplineTrackQuery(def, spline);

    this.renderer = new Renderer(container);
    this.renderer.setTheme(def.theme);
    this.renderer.add(buildTrack(def, spline));

    const grid = spline.gridPosition(0, 1);
    this.kart = new Kart({ id: 0, name: 'Player', color: PLAYER_COLOR });
    this.kart.resetTo(grid.x, grid.y, grid.z, grid.heading);

    this.controller = new PlayerController(this.input);
    this.kartModel = createKartModel(PLAYER_COLOR);
    this.renderer.add(this.kartModel.group);

    this.chaseCamera = new ChaseCamera(this.renderer.camera);
    this.chaseCamera.snapBehind(this.kart.renderState(1));

    this.input.attach();
    window.addEventListener('blur', this.onBlur);
    console.info(`[game] state -> ${this.state} (track: ${def.name})`);
  }

  /** Fixed-timestep simulation tick. */
  update(dt: number): void {
    if (this.input.justPressed('pause')) {
      this.setPaused(!this.paused);
    }
    if (this.paused) {
      this.input.endTick();
      return;
    }

    const kartInput = this.controller.update(dt);
    this.kart.update(dt, kartInput, this.trackQuery);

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
    this.renderer.render();
  }

  private setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.state = paused ? 'paused' : 'racing';
    this.input.clear();
    console.info(`[game] ${paused ? 'paused' : 'resumed'}`);
  }

  dispose(): void {
    window.removeEventListener('blur', this.onBlur);
    this.input.detach();
    this.renderer.dispose();
  }
}
