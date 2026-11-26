/**
 * Pause overlay (PLAN.md §4.7): a DOM layer shown while the race is paused,
 * with the controls reference (key map: PLAN.md §4.1).
 * UI code - the simulation never touches it directly, only show/hide.
 */
export class PauseOverlay {
  private readonly root: HTMLElement;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'pause-overlay hidden';
    const title = document.createElement('div');
    title.className = 'pause-title';
    title.textContent = 'PAUSED';
    this.root.appendChild(title);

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
  }

  dispose(): void {
    this.root.remove();
  }
}
