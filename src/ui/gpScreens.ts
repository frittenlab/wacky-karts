/**
 * Grand Prix screens (PLAN.md §4.7, M6): the between-race standings table
 * and the final podium. Plain DOM; data is pushed in, never read back.
 */

export interface GpRowData {
  name: string;
  color: number;
  points: number;
  isPlayer: boolean;
}

function require(root: HTMLElement, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`GpScreens: element ${selector} missing`);
  return el;
}

export class GpScreens {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly hintEl: HTMLElement;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen screen-gp hidden';
    this.root.innerHTML = `
      <div class="gp-title"></div>
      <div class="gp-sub"></div>
      <div class="gp-rows"></div>
      <div class="screen-hint"></div>
    `;
    container.appendChild(this.root);
    this.titleEl = require(this.root, '.gp-title');
    this.subEl = require(this.root, '.gp-sub');
    this.rowsEl = require(this.root, '.gp-rows');
    this.hintEl = require(this.root, '.screen-hint');
  }

  /** Standings between two races; ENTER runs the next race. */
  showStandings(rows: readonly GpRowData[], raceIndex: number, totalRaces: number): void {
    this.titleEl.textContent = 'STANDINGS';
    this.subEl.textContent = `After race ${raceIndex} of ${totalRaces}`;
    this.hintEl.textContent = 'ENTER next race';
    this.fill(rows, false);
    this.root.classList.remove('hidden');
  }

  /** Final podium; ENTER returns to the main menu. */
  showPodium(rows: readonly GpRowData[]): void {
    this.titleEl.textContent = 'PODIUM';
    this.subEl.textContent = 'Grand Prix complete';
    this.hintEl.textContent = 'ENTER main menu';
    this.fill(rows, true);
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  dispose(): void {
    this.root.remove();
  }

  private fill(rows: readonly GpRowData[], podium: boolean): void {
    // Podium shows only the top 3.
    const shown = podium ? rows.slice(0, 3) : rows;
    this.rowsEl.replaceChildren(
      ...shown.map((row, i) => {
        const el = document.createElement('div');
        el.className = 'gp-row';
        if (row.isPlayer) el.classList.add('player');

        const pos = document.createElement('span');
        pos.className = 'gp-pos';
        pos.textContent = `${i + 1}.`;
        const chip = document.createElement('span');
        chip.className = 'gp-chip';
        chip.style.background = `#${row.color.toString(16).padStart(6, '0')}`;
        const name = document.createElement('span');
        name.className = 'gp-name';
        name.textContent = row.name;
        const points = document.createElement('span');
        points.className = 'gp-points';
        points.textContent = `${row.points} pts`;

        el.append(pos, chip, name, points);
        return el;
      }),
    );
  }
}
