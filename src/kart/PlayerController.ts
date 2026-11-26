import type { Input } from '../core/input';
import type { KartController, KartInput } from './Kart';

/** Maps keyboard actions to kart controls for the human player (PLAN.md §4.1). */
export class PlayerController implements KartController {
  constructor(private readonly input: Input) {}

  update(_dt: number): KartInput {
    void _dt;
    const throttle = this.input.isDown('accelerate') ? 1 : this.input.isDown('brake') ? -1 : 0;
    const steer =
      (this.input.isDown('steerRight') ? 1 : 0) - (this.input.isDown('steerLeft') ? 1 : 0);
    return {
      throttle,
      steer,
      drift: this.input.isDown('drift'),
      useItem: this.input.justPressed('useItem'),
    };
  }
}
