/**
 * Pause overlay (PLAN.md §4.7): a DOM layer shown while the race is paused.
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
    container.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  dispose(): void {
    this.root.remove();
  }
}
