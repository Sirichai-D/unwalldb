/** Longest text Excel accepts in one cell. */
export const EXCEL_MAX_CELL_CHARS = 32767;

/**
 * Cuts values whose cell text is over Excel's limit, before they reach a spreadsheet writer.
 * `replacer` must be the one that writer uses for object values. Rows are not modified.
 */
export function truncateExcelCells(
  rows: Record<string, any>[],
  columns: string[],
  replacer: (key: string, value: any) => any
): { rows: Record<string, any>[]; truncatedCells: number } {
  let truncatedCells = 0;
  const result = rows.map((row) => {
    let copy: Record<string, any> | undefined;
    for (const column of columns) {
      const value = row?.[column];
      let text: string;
      if (typeof value === 'string') text = value;
      else if (value && typeof value === 'object' && !(value instanceof Date)) {
        text = JSON.stringify(value, replacer);
      } else continue;
      if (text.length <= EXCEL_MAX_CELL_CHARS) continue;

      // Do not leave half of a surrogate pair at the end
      const last = text.charCodeAt(EXCEL_MAX_CELL_CHARS - 1);
      const end = last >= 0xd800 && last <= 0xdbff ? EXCEL_MAX_CELL_CHARS - 1 : EXCEL_MAX_CELL_CHARS;
      (copy ??= { ...row })[column] = text.slice(0, end);
      truncatedCells++;
    }
    return copy ?? row;
  });
  return { rows: result, truncatedCells };
}
