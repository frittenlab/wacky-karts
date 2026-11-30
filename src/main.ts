import './ui/styles.css';
import { GAME_TITLE } from './config';
import { Game } from './core/Game';
import { startLoop } from './core/loop';
import { AssetLibrary } from './render/assets';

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

// The tab title follows the single source of truth (M13); index.html
// carries a static fallback for the brief moment before JS boots.
document.title = GAME_TITLE;

try {
  // M15: the committed asset bundle loads in the background; the title
  // screen appears immediately and the game stays fully procedural until
  // (and unless) the library reports ready.
  const assets = new AssetLibrary();
  const game = new Game(container, assets);
  void assets.preload();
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
  container.textContent = `${GAME_TITLE} failed to start. A WebGL-capable desktop browser is required.`;
  throw error;
}
