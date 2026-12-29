import { parse as read } from 'csv-parse/sync';

/** The rows of a CSV text with their lines. A text that is no CSV has no rows. */
export function parse(text: string): { line: number; values: string[] }[] {
  try {
    return (read(text, { bom: true, info: true, trim: true, relax_column_count: true, skip_empty_lines: true }) as unknown as { info: { lines: number }; record: string[] }[]).map((r) => ({ line: r.info.lines, values: r.record }));
  } catch { return []; }
}
