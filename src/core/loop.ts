import { CONFIG } from '../config/sim';

/**
 * Fixed-timestep game loop (PLAN.md §3): simulation runs at a constant
 * CONFIG.tickRateHz; rendering runs on requestAnimationFrame and receives the
 * leftover accumulator as interpolation alpha [0,1) plus the real frame delta.
 */

export interface LoopCallbacks {
  /** Advance the simulation by exactly fixedDt seconds. */
  update(fixedDt: number): void;
  /** Render the current frame. alpha is the interpolation factor. */
  render(alpha: number, frameDt: number): void;
}

export type StopLoop = () => void;

export function startLoop(callbacks: LoopCallbacks): StopLoop {
  const fixedDt = 1 / CONFIG.tickRateHz;
  let last = performance.now();
  let accumulator = 0;
  let running = true;
  let rafId = 0;

  const frame = (now: number): void => {
    if (!running) return;
    rafId = requestAnimationFrame(frame);

    let delta = (now - last) / 1000;
    last = now;
    if (delta < 0) delta = 0;
    if (delta > CONFIG.maxFrameDeltaSec) delta = CONFIG.maxFrameDeltaSec;

    accumulator += delta;

    let ticks = 0;
    while (accumulator >= fixedDt && ticks < CONFIG.maxCatchUpTicks) {
      callbacks.update(fixedDt);
      accumulator -= fixedDt;
      ticks++;
    }
    // If we are hopelessly behind, drop the backlog instead of spiralling.
    if (ticks === CONFIG.maxCatchUpTicks && accumulator > fixedDt) {
      accumulator = 0;
    }

    callbacks.render(accumulator / fixedDt, delta);
  };

  rafId = requestAnimationFrame(frame);

  return () => {
    running = false;
    cancelAnimationFrame(rafId);
  };
}
