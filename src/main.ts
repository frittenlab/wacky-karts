import './ui/styles.css';
import { Game } from './core/Game';
import { startLoop } from './core/loop';

declare global {
  interface Window {
    /** Dev-only handle for headless smoke tests; absent in production. */
    __game?: Game;
  }
}

const container = document.querySelector<HTMLElement>('#app');
if (!container) {
  throw new Error('Fatal: #app container missing from index.html');
}

try {
  const game = new Game(container);
  if (import.meta.env.DEV) {
    window.__game = game;
  }
  const stop = startLoop({
    update: (dt) => game.update(dt),
    render: (alpha, frameDt) => game.render(alpha, frameDt),
  });

  window.addEventListener('beforeunload', () => {
    stop();
    game.dispose();
  });
} catch (error) {
  // Most likely a WebGL context failure.
  container.textContent =
    'Turbo Karts failed to start. A WebGL-capable desktop browser is required.';
  throw error;
}
