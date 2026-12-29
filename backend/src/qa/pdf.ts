import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { Cell, Report } from './tabular.js';

/** Longer reports belong into a spreadsheet. The file says so when rows are left out. */
const MOST_ROWS = 2000;
const CELL = 400;
const MARGIN = 36, FOOT = 28, PAD = 5;
const INK = '#1c2429', MUTED = '#53626d', LINE = '#dbe1e6', OK = '#17693a', BAD = '#a3241c';

/** Noto Sans is split by script. Each font is loaded when a text first needs it. */
const FONTS: [name: string, covers: RegExp, pack: string, file: string][] = [
  ['latin', /[\u0000-\u00ff\u0131\u0152\u0153\u02bb-\u02dc\u2000-\u206f\u20ac\u2122\u2191\u2193\u2212]/u, 'noto-sans', 'latin'],
  ['latin-ext', /[\u0100-\u02ba\u1e00-\u1eff\u20a0-\u20c0]/u, 'noto-sans', 'latin-ext'],
  ['devanagari', /[\u0900-\u097f]/u, 'noto-sans-devanagari', 'devanagari'], ['telugu', /[\u0c00-\u0c7f]/u, 'noto-sans-telugu', 'telugu'], ['tamil', /[\u0b80-\u0bff]/u, 'noto-sans-tamil', 'tamil'],
  ['kannada', /[\u0c80-\u0cff]/u, 'noto-sans-kannada', 'kannada'], ['malayalam', /[\u0d00-\u0d7f]/u, 'noto-sans-malayalam', 'malayalam'],
  ['cyrillic', /[\u0400-\u045f\u0490\u0491]/u, 'noto-sans', 'cyrillic'], ['greek', /[\u0370-\u03ff]/u, 'noto-sans', 'greek'],
];
const require = createRequire(import.meta.url);
const loaded = new Map<string, Buffer>();
function fontFile(name: string, weight: 400 | 600): Buffer {
  const [, , pack, file] = FONTS.find((f) => f[0] === name)!;
  const path = `@fontsource/${pack}/files/${pack}-${file}-${weight}-normal.woff`;
  if (!loaded.has(path)) loaded.set(path, readFileSync(require.resolve(path)));
  return loaded.get(path)!;
}

interface Run { font: string; text: string }
/** Splits a text where another font is needed. Joiners stay with the letters around them; signs without a font become "?". */
export function runsOf(text: string): Run[] {
  const runs: Run[] = [];
  for (const char of text) {
    const last = runs.at(-1);
    if (last && /[\u200c\u200d]/.test(char)) { last.text += char; continue; }
    const font = FONTS.find((f) => f[1].test(char))?.[0];
    const own = font ?? 'latin';
    const shown = font ? char : '?';
    if (last?.font === own) last.text += shown; else runs.push({ font: own, text: shown });
  }
  return runs;
}

/** A report as an A4 document: summary first, then the table with its heading on every page. */
export async function toPdf(r: Report): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: MARGIN, bufferPages: true, autoFirstPage: true, info: { Title: r.title, Author: r.generatedBy, Creator: 'TestiQ' }, lang: 'en', pdfVersion: '1.7' });
  const parts: Buffer[] = [];
  doc.on('data', (b: Buffer) => parts.push(b));
  const ended = new Promise<void>((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });
  const width = doc.page.width - 2 * MARGIN, bottom = doc.page.height - MARGIN - FOOT;

  const known = new Set<string>();
  const use = (font: string, bold: boolean, size: number) => {
    const name = `${font}${bold ? ' bold' : ''}`;
    if (!known.has(name)) { doc.registerFont(name, fontFile(font, bold ? 600 : 400)); known.add(name); }
    return doc.font(name).fontSize(size);
  };
  const wide = (text: string, bold: boolean, size: number) => runsOf(text).reduce((sum, run) => sum + use(run.font, bold, size).widthOfString(run.text), 0);
  /** Breaks a text into lines that fit. Words that are too long are cut. */
  const lines = (text: string, room: number, bold: boolean, size: number): string[] => text.split(/\r?\n/).flatMap((paragraph) => {
    const out: string[] = [];
    let line = '';
    for (let word of paragraph.split(/(?<=\s)/)) {
      if (line && wide((line + word).trimEnd(), bold, size) > room) { out.push(line.trimEnd()); line = ''; }
      while (wide(word.trimEnd(), bold, size) > room && word.length > 1) {
        const chars = [...word];
        let n = Math.max(1, Math.floor(chars.length * room / wide(word, bold, size)));
        while (n > 1 && wide(chars.slice(0, n).join(''), bold, size) > room) n--;
        out.push(chars.slice(0, n).join(''));
        word = chars.slice(n).join('');
      }
      line += word;
    }
    return [...out, line.trimEnd()];
  });
  const write = (list: string[], x: number, y: number, bold: boolean, size: number, colour: string) => {
    const step = size * 1.42;
    list.forEach((line, i) => {
      let at = x;
      for (const run of runsOf(line)) { use(run.font, bold, size).fillColor(colour).text(run.text, at, y + i * step + size * 1.07, { lineBreak: false, baseline: 'alphabetic' }); at += doc.widthOfString(run.text); }
    });
    return list.length * step;
  };

  let y = MARGIN;
  y += write(lines(r.title, width, true, 18), MARGIN, y, true, 18, INK) + 2;
  y += write(lines(`${r.project}. ${r.scope}`, width, false, 9.5), MARGIN, y, false, 9.5, MUTED);
  y += write(lines(`Generated ${r.generatedAt} by ${r.generatedBy}`, width, false, 9.5), MARGIN, y, false, 9.5, MUTED) + 14;

  const box = width / Math.min(4, Math.max(1, r.summary.length));
  for (let i = 0; i < r.summary.length; i += 4) {
    r.summary.slice(i, i + 4).forEach((s, n) => {
      write([s.label], MARGIN + n * box, y, false, 8.5, MUTED);
      write([String(s.value ?? '')], MARGIN + n * box, y + 12, true, 14, INK);
    });
    y += 40;
  }
  y += 4;

  if (!r.rows.length) write(['No records match.'], MARGIN, y, false, 10, MUTED);
  else {
    const size = r.columns.length > 9 ? 7.5 : 8.5;
    const shown = r.rows.slice(0, MOST_ROWS);
    const text = (c: Cell) => { const t = String(c ?? ''); return t.length > CELL ? `${t.slice(0, CELL - 3)}...` : t; };
    // Each column gets what its longest word needs, and the rest goes to those with long texts.
    const sample = shown.slice(0, 150);
    const least = r.columns.map((c, i) => Math.min(width / r.columns.length * 1.1, Math.max(...[c, ...sample.map((row) => text(row[i]!))].map((t, n) => Math.max(...t.split(/\s+/).map((w) => wide(w.slice(0, 18), n === 0, size))))) + 2 * PAD + 1));
    const want = r.columns.map((c, i) => Math.min(260, Math.max(...[c, ...sample.map((row) => text(row[i]!))].map((t) => wide(t.split('\n')[0]!.slice(0, 80), false, size))) + 2 * PAD + 1));
    const base = least.reduce((a, b) => a + b, 0), extra = want.map((w, i) => Math.max(0, w - least[i]!)), wished = extra.reduce((a, b) => a + b, 0);
    const widths = base >= width ? least.map((w) => w * width / base) : least.map((w, i) => w + (wished ? extra[i]! * Math.min(1, (width - base) / wished) : 0));
    const step = size * 1.42;
    const row = (cells: string[], bold: boolean) => {
      const all = cells.map((c, i) => lines(c, widths[i]! - 2 * PAD, bold, size));
      const most = Math.floor((bottom - MARGIN - 40) / step);
      return { all: all.map((l) => l.slice(0, most)), height: Math.min(most, Math.max(...all.map((l) => l.length))) * step + 2 * PAD };
    };
    const draw = (of: ReturnType<typeof row>, bold: boolean) => {
      let x = MARGIN;
      of.all.forEach((l, i) => {
        const word = l.join(' ').toLowerCase();
        write(l, x + PAD, y + PAD, bold, size, bold ? MUTED : word === 'passed' ? OK : ['failed', 'critical', 'retest required'].includes(word) ? BAD : INK);
        x += widths[i]!;
      });
      y += of.height;
      doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.5).strokeColor(LINE).stroke();
    };
    const head = row(r.columns, true);
    draw(head, true);
    for (const [n, cells] of shown.entries()) {
      const next = row(cells.map(text), false);
      if (y + next.height > bottom) { doc.addPage(); y = MARGIN; draw(head, true); }
      draw(next, false);
      if (n % 100 === 99) await new Promise((resolve) => { setImmediate(resolve); }); // others are served in between
    }
    if (r.rows.length > shown.length) {
      if (y + 24 > bottom) { doc.addPage(); y = MARGIN; }
      write([`The first ${shown.length} of ${r.rows.length} rows. Export to Excel or CSV for all of them.`], MARGIN, y + 8, false, 9, MUTED);
    }
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // otherwise text this low starts a new page
    const at = doc.page.height - MARGIN;
    write([`TestiQ. ${r.title}, ${r.project}`.slice(0, 140)], MARGIN, at, false, 8, MUTED);
    const number = `Page ${i + 1} of ${count}`;
    write([number], MARGIN + width - wide(number, false, 8), at, false, 8, MUTED);
  }
  doc.end();
  await ended;
  return Buffer.concat(parts);
}
