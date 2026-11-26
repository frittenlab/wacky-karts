/**
 * Race results overlay (PLAN.md §4.7): position, total time, best lap (with
 * record indicator) and the follow-up actions - Retry, Track Select and
 * Main Menu. Cursor state lives here; input handling in core/Game.
 */

export interface ResultsData {
  position: number;
  totalKarts: number;
  totalTime: number;
  bestLap: number | null;
  lapTimes: readonly number[];
  /** True when this race set a new best-lap record for the track. */
  newRecord: boolean;
}

export type ResultsAction = 'retry' | 'trackSelect' | 'menu';

const ACTIONS: readonly { id: ResultsAction; label: string }[] = [
  { id: 'retry', label: 'Retry' },
  { id: 'trackSelect', label: 'Track Select' },
  { id: 'menu', label: 'Main Menu' },
];

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export class ResultsScreen {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly recordEl: HTMLElement;
  private readonly actionEls: readonly HTMLElement[];
  private index = 0;

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'results hidden';
    this.root.innerHTML = `
      <div class="results-panel">
        <div class="results-title"></div>
        <div class="results-record"></div>
        <div class="results-rows"></div>
        <div class="results-actions"></div>
        <div class="results-hint">↑↓ select &nbsp;·&nbsp; ENTER confirm</div>
      </div>
    `;
    container.appendChild(this.root);
    this.titleEl = this.require('.results-title');
    this.recordEl = this.require('.results-record');
    this.rowsEl = this.require('.results-rows');
    const actionsEl = this.require('.results-actions');
    this.actionEls = ACTIONS.map((action) => {
      const el = document.createElement('div');
      el.className = 'results-action';
      el.textContent = action.label;
      actionsEl.appendChild(el);
      return el;
    });
  }

  show(data: ResultsData): void {
    this.index = 0;
    this.titleEl.textContent = `${ordinal(data.position)} Place`;
    this.recordEl.textContent = data.newRecord ? 'NEW BEST LAP!' : '';
    this.recordEl.classList.toggle('hidden', !data.newRecord);
    const rows: Array<[string, string]> = [
      ['Total time', formatTime(data.totalTime)],
      ['Best lap', data.bestLap === null ? '-' : formatTime(data.bestLap)],
    ];
    data.lapTimes.forEach((lapTime, i) => {
      rows.push([`Lap ${i + 1}`, formatTime(lapTime)]);
    });
    this.rowsEl.replaceChildren(
      ...rows.map(([label, value]) => {
        const row = document.createElement('div');
        row.className = 'results-row';
        const labelSpan = document.createElement('span');
        labelSpan.className = 'label';
        labelSpan.textContent = `${label}:`;
        row.append(labelSpan, document.createTextNode(value));
        return row;
      }),
    );
    this.highlight();
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  move(delta: number): void {
    const n = ACTIONS.length;
    this.index = (this.index + delta + n) % n;
    this.highlight();
  }

  /** Action the cursor currently sits on. */
  get selected(): ResultsAction {
    return ACTIONS[this.index]!.id;
  }

  dispose(): void {
    this.root.remove();
  }

  private highlight(): void {
    this.actionEls.forEach((el, i) => el.classList.toggle('selected', i === this.index));
  }

  private require(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`ResultsScreen: element ${selector} missing`);
    return el;
  }
}
