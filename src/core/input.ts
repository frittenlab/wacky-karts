/**
 * Keyboard input mapped to abstract actions (PLAN.md §4.1).
 *
 * Game code only ever reads actions, never keys. One physical key can map to
 * several actions (e.g. ArrowUp = accelerate in a race, menuUp in a menu).
 */

export type Action =
  | 'accelerate'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'drift'
  | 'useItem'
  | 'lookBack'
  | 'pause'
  | 'menuUp'
  | 'menuDown'
  | 'menuLeft'
  | 'menuRight'
  | 'confirm'
  | 'back'
  | 'toggleMusic';

export const ALL_ACTIONS: readonly Action[] = [
  'accelerate',
  'brake',
  'steerLeft',
  'steerRight',
  'drift',
  'useItem',
  'lookBack',
  'pause',
  'menuUp',
  'menuDown',
  'menuLeft',
  'menuRight',
  'confirm',
  'back',
  'toggleMusic',
];

/** event.code -> actions. Primary and alt keys per PLAN.md §4.1. */
const KEY_MAP: Readonly<Record<string, readonly Action[]>> = {
  ArrowUp: ['accelerate', 'menuUp'],
  KeyW: ['accelerate', 'menuUp'],
  ArrowDown: ['brake', 'menuDown'],
  KeyS: ['brake', 'menuDown'],
  ArrowLeft: ['steerLeft', 'menuLeft'],
  KeyA: ['steerLeft', 'menuLeft'],
  ArrowRight: ['steerRight', 'menuRight'],
  KeyD: ['steerRight', 'menuRight'],
  Space: ['accelerate'],
  ShiftLeft: ['drift'],
  ShiftRight: ['drift'],
  KeyE: ['useItem'],
  KeyX: ['useItem'],
  KeyQ: ['lookBack'],
  Escape: ['pause', 'back'],
  KeyP: ['pause', 'back'],
  Enter: ['confirm'],
  KeyM: ['toggleMusic'],
};

/** Keys whose default browser behaviour must be suppressed (page scroll etc). */
const PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

/** Inverse of KEY_MAP: action -> codes that produce it. */
const ACTION_CODES: ReadonlyMap<Action, readonly string[]> = (() => {
  const map = new Map<Action, string[]>();
  for (const action of ALL_ACTIONS) {
    map.set(
      action,
      Object.entries(KEY_MAP)
        .filter(([, actions]) => actions.includes(action))
        .map(([code]) => code),
    );
  }
  return map;
})();

export class Input {
  /** Raw physical keys currently held. */
  private readonly heldCodes = new Set<string>();
  /** Actions that transitioned to down since the last simulation tick. */
  private readonly pressedSinceLastTick = new Set<Action>();

  attach(target: Window = window): void {
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
  }

  detach(target: Window = window): void {
    target.removeEventListener('keydown', this.onKeyDown);
    target.removeEventListener('keyup', this.onKeyUp);
    target.removeEventListener('blur', this.onBlur);
    this.clear();
  }

  /** Action is currently held (derived from raw key state). */
  isDown(action: Action): boolean {
    const codes = ACTION_CODES.get(action);
    if (!codes) return false;
    return codes.some((code) => this.heldCodes.has(code));
  }

  /** Action transitioned to down since the last simulation tick. */
  justPressed(action: Action): boolean {
    return this.pressedSinceLastTick.has(action);
  }

  /** Called after each simulation tick so presses are consumed exactly once. */
  endTick(): void {
    this.pressedSinceLastTick.clear();
  }

  /** Drop all held/pressed state (window blur, state transitions). */
  clear(): void {
    this.heldCodes.clear();
    this.pressedSinceLastTick.clear();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (PREVENT_DEFAULT_CODES.has(event.code)) {
      event.preventDefault();
    }
    const actions = KEY_MAP[event.code];
    if (!actions) return;
    if (!event.repeat) {
      for (const action of actions) {
        this.pressedSinceLastTick.add(action);
      }
    }
    this.heldCodes.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.heldCodes.delete(event.code);
  };

  private readonly onBlur = (): void => {
    // PLAN.md §4.1: on blur, clear every held key (racing pauses elsewhere).
    this.clear();
  };
}
