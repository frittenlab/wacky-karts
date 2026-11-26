import { ALL_ACTIONS, Input } from './input';
import { Renderer } from '../render/Renderer';

/**
 * Top-level game state machine (PLAN.md §3):
 * Menu -> Loading -> Countdown -> Racing -> Results (and Paused from Racing).
 *
 * M1: the skeleton exists but every state except the demo scene is a stub.
 * Later milestones fill the states in.
 */

export type GameState = 'menu' | 'loading' | 'countdown' | 'racing' | 'paused' | 'results';

export class Game {
  /** Current state; real transitions arrive with the race logic in M3+. */
  readonly state: GameState = 'menu';
  private readonly renderer: Renderer;
  readonly input = new Input();

  constructor(container: HTMLElement) {
    this.renderer = new Renderer(container);
    this.input.attach();
    console.info(`[game] state -> ${this.state}`);
  }

  /** Fixed-timestep simulation tick. */
  update(dt: number): void {
    // M1 demo behaviour: spin the cube, echo input actions to the console.
    this.renderer.updateDemo(dt);

    for (const action of ALL_ACTIONS) {
      if (this.input.justPressed(action)) {
        console.debug(`[input] ${action}`);
      }
    }

    this.input.endTick();
  }

  /** Render one frame; alpha is the fixed-timestep interpolation factor. */
  render(_alpha: number): void {
    this.renderer.render();
  }

  dispose(): void {
    this.input.detach();
    this.renderer.dispose();
  }
}
