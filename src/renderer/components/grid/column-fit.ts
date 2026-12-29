// Column resizing shared by the table grid and the query result grid:
// a drag that starts only after 3px, and auto-fit widths measured with a canvas.

export const FIT_MIN_WIDTH = 60;
export const FIT_MAX_WIDTH = 450;
/** Rows sampled from the top of the data, besides the rows on screen; a large table is never scanned whole */
export const FIT_SAMPLE_ROWS = 200;
const DRAG_THRESHOLD = 3;
// Longer text is wider than FIT_MAX_WIDTH anyway
const MEASURE_CHARS = 120;

// undefined until first use; null where there is no canvas (jsdom)
let ctx: CanvasRenderingContext2D | null | undefined;

function textWidth(text: string, font: string): number {
  const sample = text.length > MEASURE_CHARS ? text.slice(0, MEASURE_CHARS) : text;
  if (ctx === undefined) {
    try {
      ctx = document.createElement('canvas').getContext('2d');
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return sample.length * 7;
  ctx.font = font || '13px sans-serif';
  return ctx.measureText(sample).width;
}

export function fontOf(el: Element | null | undefined): string {
  if (!el) return '';
  const s = getComputedStyle(el);
  return s.font || `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`.trim();
}

/** The width that shows the header (plus its icons) and the widest sampled value, within 60–450px */
export function fitColumnWidth(opts: {
  header: string;
  headerFont: string;
  /** padding, icons and the sort button around the header text */
  headerExtra: number;
  values: Iterable<string>;
  cellFont: string;
  /** padding and border around a cell's text */
  cellExtra: number;
}): number {
  let width = textWidth(opts.header, opts.headerFont) + opts.headerExtra;
  for (const v of opts.values) {
    width = Math.max(width, textWidth(v, opts.cellFont) + opts.cellExtra);
    if (width >= FIT_MAX_WIDTH) break;
  }
  return Math.round(Math.min(FIT_MAX_WIDTH, Math.max(FIT_MIN_WIDTH, width)));
}

/** Row indexes to measure: the rows on screen and the first FIT_SAMPLE_ROWS rows */
export function sampleRowIndexes(rowCount: number, visible: Iterable<number>): number[] {
  const set = new Set<number>();
  for (const i of visible) if (i < rowCount) set.add(i);
  for (let i = 0; i < Math.min(rowCount, FIT_SAMPLE_ROWS); i++) set.add(i);
  return [...set];
}

let suppressClick = false;

/** A header click right after a resize drag is the end of the drag, not a sort */
export function consumeResizeClick(): boolean {
  if (!suppressClick) return false;
  suppressClick = false;
  return true;
}

/** Starts a resize drag from a mousedown on a resize handle; the width changes once the mouse moved 3px */
export function startColumnResize(
  e: { clientX: number; preventDefault(): void; stopPropagation(): void },
  startWidth: number,
  setWidth: (width: number) => void
): void {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  let dragging = false;

  const onMove = (m: MouseEvent) => {
    const diff = m.clientX - startX;
    if (!dragging && Math.abs(diff) < DRAG_THRESHOLD) return;
    dragging = true;
    setWidth(Math.max(FIT_MIN_WIDTH, startWidth + diff));
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (!dragging) return;
    // the click that follows this mouseup lands on the header; it runs before this timer
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 0);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}
