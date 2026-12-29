import { BadRequestException } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';

export type Cell = string | number | null;
export const MIME = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  html: 'text/html; charset=utf-8',
  pdf: 'application/pdf',
} as const;
const MAX_ROWS = 5000;

/** Spreadsheet programs run cells that start with these characters as formulas, so such text gets a leading apostrophe. */
const neutralise = (v: Cell): Cell => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const restore = (v: string): string => (/^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v);

export function toCsv(rows: Cell[][]): Buffer {
  // The byte order mark makes Excel read the file as UTF-8.
  return Buffer.from(`\uFEFF${stringify(rows.map((r) => r.map(neutralise)))}`, 'utf8');
}

export function toXlsx(rows: Cell[][], sheet: string): Promise<Buffer> {
  const widths = rows[0]!.map((_, i) => ({ width: Math.min(60, Math.max(...rows.slice(0, 200).map((r) => String(r[i] ?? '').length), 8) + 2) }));
  const data = rows.map((r, i) => r.map((value) => (value === null || value === '' ? null
    : typeof value === 'number' ? { value, type: Number } : { value: String(value).slice(0, 32000), type: String, wrap: true, ...(i === 0 ? { fontWeight: 'bold' as const } : {}) })));
  return writeExcelFile(data as never, { sheet, columns: widths, stickyRowsCount: 1 } as never).toBuffer();
}

/** Reads the first sheet, or a CSV file, into objects keyed by lower-case header. `line` is the row number the user sees. */
export async function readTable(file: { originalname: string; buffer: Buffer }, required: string[]): Promise<{ line: number; get: (h: string) => string }[]> {
  let rows: unknown[][];
  try {
    rows = /\.xlsx$/i.test(file.originalname)
      ? await readSheet(file.buffer) as unknown[][]
      : parse(file.buffer, { bom: true, relax_column_count: true, skip_empty_lines: false }) as string[][];
  } catch {
    throw new BadRequestException('The file could not be read. Use .xlsx or comma-separated UTF-8 .csv.');
  }
  const header = (rows[0] ?? []).map((h) => String(h ?? '').trim().toLowerCase());
  const missing = required.filter((h) => !header.includes(h));
  if (missing.length) throw new BadRequestException(`Missing columns: ${missing.join(', ')}`);
  if (rows.length - 1 > MAX_ROWS) throw new BadRequestException(`At most ${MAX_ROWS} rows can be imported at once.`);
  return rows.slice(1)
    .map((cells, i) => ({
      line: i + 2,
      get: (h: string) => restore(String(cells[header.indexOf(h)] ?? '').trim()),
      empty: cells.every((c) => c === null || c === undefined || String(c).trim() === ''),
    }))
    .filter((r) => !r.empty);
}

const escape = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface Report {
  title: string;
  project: string;
  scope: string;
  generatedAt: string;
  generatedBy: string;
  summary: { label: string; value: Cell }[];
  columns: string[];
  rows: Cell[][];
}

export function toHtml(r: Report): Buffer {
  return Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(r.title)}</title><style>
body{font:14px/1.5 system-ui,sans-serif;color:#1c2429;margin:32px auto;max-width:1100px;padding:0 16px}h1{font-size:22px;margin:0}
p{color:#53626d;margin:4px 0 20px}dl{display:flex;flex-wrap:wrap;gap:8px 28px;margin:0 0 24px}dt{color:#53626d;font-size:12px}dd{margin:0;font-size:20px;font-weight:600}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid #dbe1e6;white-space:pre-line;overflow-wrap:break-word}th{font-size:12px}
tr{break-inside:avoid}</style></head><body><h1>${escape(r.title)}</h1>
<p>${escape(r.project)}. ${escape(r.scope)}<br>Generated ${escape(r.generatedAt)} by ${escape(r.generatedBy)}</p>
<dl>${r.summary.map((s) => `<div><dt>${escape(s.label)}</dt><dd>${escape(s.value)}</dd></div>`).join('')}</dl>
${r.rows.length ? `<table><thead><tr>${r.columns.map((c) => `<th>${escape(c)}</th>`).join('')}</tr></thead><tbody>
${r.rows.map((row) => `<tr>${row.map((c) => `<td>${escape(c)}</td>`).join('')}</tr>`).join('\n')}</tbody></table>` : '<p>No records match.</p>'}
</body></html>`, 'utf8');
}
