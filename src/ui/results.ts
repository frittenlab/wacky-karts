/**
 * Race results overlay (PLAN.md §4.7): position, total time, best lap and a
 * restart prompt. Grand-Prix standings and the podium arrive in M6.
 */

export interface ResultsData {
  position: number;
  totalKarts: number;
  totalTime: number;
  bestLap: number | null;
  lapTimes: readonly number[];
}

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

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'results hidden';
    this.root.innerHTML = `
      <div class="results-panel">
        <div class="results-title"></div>
        <div class="results-rows"></div>
        <div class="results-hint">Press Enter to race again</div>
      </div>
    `;
    container.appendChild(this.root);
    this.titleEl = this.require('.results-title');
    this.rowsEl = this.require('.results-rows');
  }

  show(data: ResultsData): void {
    this.titleEl.textContent = `${ordinal(data.position)} Place`;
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
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  dispose(): void {
    this.root.remove();
  }

  private require(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`ResultsScreen: element ${selector} missing`);
    return el;
  }
}
