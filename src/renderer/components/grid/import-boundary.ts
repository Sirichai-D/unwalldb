/** How many old rows stay visible above the first imported row */
const ROWS_ABOVE = 5;

/**
 * The page and the row on it to scroll to, so the last old rows sit just above the first imported
 * row (index oldCount in table order). When the old rows end on the page before, the page starts
 * at the first imported row instead, so that row is always on screen.
 */
export function importJumpTarget(oldCount: number, pageSize: number): { page: number; index: number } {
  const first = Math.max(0, oldCount);
  const top = Math.max(0, first - ROWS_ABOVE);
  const topPage = Math.floor(top / pageSize);
  const firstPage = Math.floor(first / pageSize);
  if (topPage !== firstPage) return { page: firstPage + 1, index: 0 };
  return { page: topPage + 1, index: top - topPage * pageSize };
}
