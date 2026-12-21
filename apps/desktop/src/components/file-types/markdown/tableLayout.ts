import { displayWidth } from '@folyn/markdown-table';

// Widths are in em of the table text. Account for proportional Latin glyphs
// and tabular digits without measuring the DOM or reading font metrics.
function lineWidth(line: string) {
  const width = displayWidth(line);
  if (/^[vV]?[+-]?\d[\d.,:/%+-]*$/.test(line)) return width * .61;
  return width * .5 + Math.max(0, 2 * line.length - width) * .04;
}

export class TableColumn {
  private header = 0;
  private largest = 0;
  private second = 0;
  private count = 0;

  add(text: string, header: boolean) {
    let width = 0;
    for (const line of text.split('\n')) {
      width = Math.max(width, lineWidth(line.trim()));
      if (width >= 24) break;
    }
    if (header) {
      this.header = width;
    } else if (width) {
      this.count++;
      this.second = Math.max(this.second, Math.min(width, this.largest));
      this.largest = Math.max(this.largest, width);
    }
  }

  preferred() {
    // One outlier among short values should not displace a description column.
    const body = this.count < 3 ? this.largest : Math.min(this.largest, this.second * 1.5 + 2);
    return Math.min(24, Math.ceil(Math.max(1.5, this.header, body) + .15));
  }
}

// WebKit applies zoom twice to cqi inside a zoomed container. The frame's
// local content width stays in CSS pixels. Observe a zero-height block so
// line wrapping cannot resize the observation target and cause a loop.
export function observeTableFrame(frame: HTMLElement, ruler: HTMLElement) {
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(([entry]) => {
    frame.style.setProperty('--md-frame', entry.contentRect.width + 'px');
  });
  observer.observe(ruler);
  return () => observer.disconnect();
}

/** Supply the three stages of the CSS fit calculation once per render. */
export function applyTableLayout(table: HTMLTableElement) {
  const head = table.tHead?.rows[0];
  const widths = table.dataset.mdWidths?.split(' ').map(Number);
  if (!head || !widths || head.cells.length !== widths.length ||
      !widths.every(width => Number.isInteger(width) && width >= 2 && width <= 24)) {
    table.classList.remove('md-table-fit');
    return;
  }

  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  // First wrap prose while retaining labels, dates and version numbers.
  // Only compress labels once the wider columns have reached their middle size.
  const middle = widths.map(w => Math.min(w, 9));
  const minimum = widths.map(w => Math.min(w, w <= 4 ? 2.1 : w <= 9 ? 4.05 : 6));
  const grow = widths.map(w => w >= 12 ? w : 1);
  const ideal = sum(widths);
  const mid = sum(middle);
  const min = sum(minimum);
  const weight = sum(grow);

  table.classList.add('md-table-fit');
  table.style.setProperty('--md-cols', String(widths.length));
  table.style.setProperty('--md-ideal', ideal + 'em');
  table.style.setProperty('--md-mid', mid + 'em');
  table.style.setProperty('--md-min', min + 'em');
  widths.forEach((width, i) => {
    const compactShare = (middle[i] - minimum[i]) / (mid - min || 1);
    const proseShare = (width - middle[i]) / (ideal - mid || 1);
    const column = `calc(${minimum[i]}em + 2 * var(--md-pad)
      + var(--md-compact) * ${compactShare}
      + var(--md-prose) * ${proseShare}
      + var(--md-extra) * ${grow[i] / weight})`;
    head.cells[i].style.setProperty('--md-col', column);
  });
}
