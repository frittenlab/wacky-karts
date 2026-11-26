/**
 * Pause overlay (PLAN.md §4.7): a DOM layer shown while the race is paused,
 * with a selectable action list (resume, restart, quit) and the controls
 * reference (key map: PLAN.md §4.1). UI code - the simulation never touches
 * it directly, only show/hide.
 */

export type PauseAction = 'resume' | 'restart' | 'quit';

const ACTIONS: readonly { id: PauseAction; label: string }[] = [
  { id: 'resume', label: 'Resume' },
  { id: 'restart', label: 'Restart Race' },
  { id: 'quit', label: 'Quit to Menu' },
];

export class PauseOverlay {
  private readonly root: HTMLElement;
  private readonly actionEls: readonly HTMLElement[];
  private index = 0;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'pause-overlay hidden';
    const title = document.createElement('div');
    title.className = 'pause-title';
    title.textContent = 'PAUSED';
    this.root.appendChild(title);

    const list = document.createElement('div');
    list.className = 'pause-actions';
    this.actionEls = ACTIONS.map((action) => {
      const el = document.createElement('div');
      el.className = 'pause-action';
      el.textContent = action.label;
      list.appendChild(el);
      return el;
    });
    this.root.appendChild(list);

    const help = document.createElement('div');
    help.className = 'pause-help';
    const rows: [string, string][] = [
      ['SPACE / ↑ / W', 'accelerate'],
      ['↓ / S', 'brake / reverse'],
      ['← → / A D', 'steer'],
      ['SHIFT', 'drift / hop'],
      ['E / X', 'use item'],
      ['Q', 'look back'],
      ['ESC / P', 'pause'],
    ];
    for (const [key, action] of rows) {
      const keyEl = document.createElement('span');
      keyEl.className = 'key';
      keyEl.textContent = key;
      const actionEl = document.createElement('span');
      actionEl.textContent = action;
      help.append(keyEl, actionEl);
    }
    this.root.appendChild(help);

    container.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.index = 0;
      this.highlight();
    }
  }

  move(delta: number): void {
    const n = ACTIONS.length;
    this.index = (this.index + delta + n) % n;
    this.highlight();
  }

  /** Action the cursor currently sits on. */
  get selected(): PauseAction {
    return ACTIONS[this.index]!.id;
  }

  dispose(): void {
    this.root.remove();
  }

  private highlight(): void {
    this.actionEls.forEach((el, i) => el.classList.toggle('selected', i === this.index));
  }
}
