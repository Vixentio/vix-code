// Pure grid geometry and keyboard focus movement by pane count.
// Pane counts follow the design:
//   2      -> 2 side by side (2 x 1)
//   3      -> 2 + 1 (two on row 1, one spanning full width on row 2)
//   4      -> 2 x 2
//   5 to 6 -> 3 x 2 (5 places 3 on row 1 and 2 balanced on row 2)
//   7 to 8 -> 4 x 2 (7 places 4 on row 1 and 3 balanced on row 2)

export interface GridCell {
  index: number;
  row: number;
  col: number;
  /** Number of CSS grid column tracks this pane spans. */
  colSpan: number;
  /** Normalized horizontal span [0, 1] used for 2D arrow-key navigation. */
  xStart: number;
  xEnd: number;
}

export interface GridLayout {
  count: number;
  /** Logical column count (the widest row). */
  columns: number;
  rows: number;
  /** CSS grid-template-columns repeat count so uneven last rows stay balanced without empty holes. */
  trackColumns: number;
  cells: GridCell[];
}

export type GridNavKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function lcm(a: number, b: number): number {
  return (a * b) / gcd(a, b);
}

/** The narrowest a Grid pane is drawn before the Grid holds fewer of them a row (11rem). */
const PANE_MIN_WIDTH = 176;

/** How many panes a row of a Grid this wide holds: at least one, at most the design's four. */
export function gridColumnsFor(width: number): number {
  return Math.min(4, Math.max(1, Math.floor(width / PANE_MIN_WIDTH)));
}

/** The design's rows, or, when they are wider than `maxColumns`, rows of at most that many, the first ones fuller. */
function rowCountsFor(count: number, maxColumns: number): { columns: number; rowSizes: number[] } {
  const design = designRowCounts(count);
  if (design.columns <= maxColumns) return design;
  const rows = Math.ceil(count / maxColumns);
  const base = Math.floor(count / rows);
  const extra = count % rows;
  return { columns: extra ? base + 1 : base, rowSizes: Array.from({ length: rows }, (_, row) => base + (row < extra ? 1 : 0)) };
}

function designRowCounts(count: number): { columns: number; rowSizes: number[] } {
  if (count <= 0) return { columns: 1, rowSizes: [] };
  if (count === 1) return { columns: 1, rowSizes: [1] };
  if (count === 2) return { columns: 2, rowSizes: [2] };
  if (count === 3) return { columns: 2, rowSizes: [2, 1] };
  if (count === 4) return { columns: 2, rowSizes: [2, 2] };
  if (count === 5) return { columns: 3, rowSizes: [3, 2] };
  if (count === 6) return { columns: 3, rowSizes: [3, 3] };
  if (count === 7) return { columns: 4, rowSizes: [4, 3] };
  if (count === 8) return { columns: 4, rowSizes: [4, 4] };

  // Beyond 8 panes: 4 columns per row.
  const columns = 4;
  const rowSizes: number[] = [];
  let left = count;
  while (left > 0) {
    const take = Math.min(columns, left);
    rowSizes.push(take);
    left -= take;
  }
  return { columns, rowSizes };
}

/** Computes the grid dimensions, track spans, and cell positions for `count` panes, at most `maxColumns` a row
 *  (`gridColumnsFor` the Grid's width). */
export function gridLayout(count: number, maxColumns = 4): GridLayout {
  if (count <= 0) {
    return { count: 0, columns: 1, rows: 1, trackColumns: 1, cells: [] };
  }

  const { columns, rowSizes } = rowCountsFor(count, Math.max(1, maxColumns));
  // Balanced rows (no empty holes) up to 8 panes, and whenever a narrow Grid made its own rows.
  const balanced = count <= 8 || columns < designRowCounts(count).columns;
  const trackColumns = balanced
    ? rowSizes.reduce((acc, size) => lcm(acc, size), 1)
    : columns;

  const cells: GridCell[] = [];
  let index = 0;
  for (let row = 0; row < rowSizes.length; row += 1) {
    const size = rowSizes[row] ?? 1;
    const colSpan = balanced ? trackColumns / size : 1;
    for (let col = 0; col < size; col += 1) {
      const xStart = col / size;
      const xEnd = (col + 1) / size;
      cells.push({ index, row, col, colSpan, xStart, xEnd });
      index += 1;
    }
  }

  return {
    count,
    columns,
    rows: rowSizes.length,
    trackColumns,
    cells,
  };
}

/**
 * Pure arrow-key navigation across a `gridLayout(count, maxColumns)` grid.
 * Returns the next focused index, or `-1` when there are no panes.
 */
export function moveGridFocus(count: number, currentIndex: number, key: string, maxColumns = 4): number {
  if (count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") {
    return currentIndex;
  }

  const layout = gridLayout(count, maxColumns);
  if (currentIndex < 0 || currentIndex >= count) return 0;

  const current = layout.cells[currentIndex];
  if (!current) return 0;

  if (key === "ArrowLeft") {
    const prev = layout.cells.find((cell) => cell.row === current.row && cell.col === current.col - 1);
    return prev ? prev.index : current.index;
  }

  if (key === "ArrowRight") {
    const next = layout.cells.find((cell) => cell.row === current.row && cell.col === current.col + 1);
    return next ? next.index : current.index;
  }

  const targetRow = key === "ArrowUp" ? current.row - 1 : current.row + 1;
  if (targetRow < 0 || targetRow >= layout.rows) return current.index;

  const candidates = layout.cells.filter((cell) => cell.row === targetRow);
  if (candidates.length === 0) return current.index;

  const center = (current.xStart + current.xEnd) / 2;
  let best = candidates[0]!;
  let bestDist = Math.abs((best.xStart + best.xEnd) / 2 - center);
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const dist = Math.abs((candidate.xStart + candidate.xEnd) / 2 - center);
    if (dist < bestDist - 1e-9) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best.index;
}

/**
 * The thread's share of the main area in Grid, in percent, before the person drags: the mockups' third (424 of 1220 at
 * 1440), but never under 280 px, so a narrow window (1024, the 880 minimum) keeps a readable thread and composer; and
 * never over half, Split's share. `treeShown` follows the sidebar (224 to 280 px wide, 15.5 % of the window between).
 */
export function gridThreadShare(windowWidth: number, treeShown: boolean): number {
  const tree = treeShown ? Math.min(280, Math.max(224, windowWidth * 0.155)) : 0;
  const main = Math.max(1, windowWidth - tree);
  return Math.min(50, Math.max(35, Math.ceil((280 / main) * 100)));
}
