import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

export interface LoadMetrics {
  users: number; requests: number; failed: number; average: number | null; median: number | null; p95: number | null; p99: number | null; max: number | null; errors: number | null; throughput: number;
  series?: { second: number; throughput: number; failed: number; p95: number | null }[];
}
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const show = (value: number | null | undefined, unit: string): string => value === null || value === undefined ? 'None' : `${number.format(value)}${unit}`;
const WIDTH = 560, HEIGHT = 170, LEFT = 46, RIGHT = 12, TOP = 10, BOTTOM = 24;

/** One measure over the course of a load test. */
@Component({
  selector: 'q-line-chart', changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<figure><figcaption>{{ title() }}</figcaption>
    <div class="plot" (pointermove)="point($event)" (pointerleave)="at.set(null)">
      <svg [attr.viewBox]="box" role="img" [attr.aria-label]="title() + '. The values are in the table below.'">
        @for (t of plot().ticks; track t.y) { <line class="grid" [attr.x1]="left" [attr.x2]="right" [attr.y1]="t.y" [attr.y2]="t.y" /><text [attr.x]="left - 6" [attr.y]="t.y + 4" text-anchor="end">{{ t.label }}</text> }
        <text [attr.x]="left" [attr.y]="bottom">0 s</text><text [attr.x]="right" [attr.y]="bottom" text-anchor="end">{{ plot().last }} s</text>
        <path class="line" [attr.d]="plot().path" />
        @for (p of plot().alone; track p.x) { <circle class="dot" [attr.cx]="p.x" [attr.cy]="p.y" r="4" /> }
        @if (hover(); as p) { <line class="cross" [attr.x1]="p.x" [attr.x2]="p.x" [attr.y1]="top" [attr.y2]="base" />@if (p.y !== null) { <circle class="dot" [attr.cx]="p.x" [attr.cy]="p.y" r="4" /> } }
      </svg>
      @if (hover(); as p) { <div class="tip" [class.before]="p.x > 380" [style.left.%]="p.x / 5.6"><b>{{ p.text }}</b> at {{ p.second }} s</div> }
    </div></figure>`,
  styles: `figure { margin: 0; } figcaption { font-weight: 600; font-size: 13px; margin-bottom: 4px; } .plot { position: relative; } svg { display: block; width: 100%; height: auto; }
    text { font-size: 11px; fill: var(--q-muted); } .grid { stroke: var(--q-line); } .cross { stroke: var(--q-muted); } .line { fill: none; stroke: var(--q-series); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
    .dot { fill: var(--q-series); stroke: var(--q-panel); stroke-width: 2; }
    .tip { position: absolute; top: 4px; margin-left: 8px; padding: 4px 8px; background: var(--q-panel); border: 1px solid var(--q-line); border-radius: 6px; font-size: 12px; white-space: nowrap; pointer-events: none; } .tip.before { margin-left: -8px; transform: translateX(-100%); }`,
})
export class LineChart {
  readonly title = input.required<string>();
  readonly unit = input('');
  readonly points = input.required<{ second: number; value: number | null }[]>();
  readonly at = signal<number | null>(null);
  readonly box = `0 0 ${WIDTH} ${HEIGHT}`; readonly left = LEFT; readonly right = WIDTH - RIGHT; readonly top = TOP; readonly base = HEIGHT - BOTTOM; readonly bottom = HEIGHT - 6;
  readonly plot = computed(() => {
    const points = this.points();
    const most = Math.max(...points.map((p) => p.value ?? 0), 0);
    const size = 10 ** Math.floor(Math.log10(most || 1));
    const top = [1, 2, 3, 4, 5, 8, 10].map((n) => n * size).find((n) => n >= most) ?? 1;
    const last = points.at(-1)?.second ?? 0;
    const x = (second: number) => LEFT + (last ? second / last : 0) * (this.right - LEFT);
    const y = (value: number) => this.base - value / top * (this.base - TOP);
    const placed = points.map((p) => ({ second: p.second, value: p.value, x: x(p.second), y: p.value === null ? null : y(p.value) }));
    // Seconds without an answer leave a gap, because nothing was measured.
    const path = placed.map((p, i) => p.y === null ? '' : `${i && placed[i - 1]!.y !== null ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
    const alone = placed.filter((p, i) => p.y !== null && (placed[i - 1]?.y ?? null) === null && (placed[i + 1]?.y ?? null) === null) as { x: number; y: number }[];
    return { placed, path, alone, last, ticks: [0, 0.5, 1].map((n) => ({ y: y(n * top), label: number.format(n * top) })) };
  });
  readonly hover = computed(() => {
    const at = this.at();
    if (at === null) return null;
    const near = this.plot().placed.reduce<{ second: number; value: number | null; x: number; y: number | null } | null>((best, p) => !best || Math.abs(p.x - at) < Math.abs(best.x - at) ? p : best, null);
    return near && { ...near, text: near.value === null ? 'No answer' : show(near.value, this.unit()) };
  });
  point(e: PointerEvent): void {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.at.set((e.clientX - box.left) / box.width * WIDTH);
  }
}

/** The figures of a load test next to those of the run before, and their course. */
@Component({
  selector: 'q-load-figures', imports: [LineChart], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scroll"><table class="t"><thead><tr><th>Measure</th><th>This run</th>@if (before(); as b) { <th>JOB-{{ b.number }}, the run before</th> }</tr></thead><tbody>
      @for (row of rows(); track row.label) { <tr><td>{{ row.label }}</td><td class="num">{{ row.now }}</td>@if (before()) { <td class="num muted">{{ row.then }}</td> }</tr> }
    </tbody></table></div>
    @if ((metrics().series?.length ?? 0) > 1) {
      <div class="charts"><q-line-chart title="Requests per second" [points]="course('throughput')" /><q-line-chart title="95% of answers within, in ms" unit=" ms" [points]="course('p95')" /></div>
      <details><summary>Course as a table</summary><div class="scroll"><table class="t"><thead><tr><th>Second</th><th>Requests per second</th><th>95% within</th><th>Failed</th></tr></thead><tbody>
        @for (s of metrics().series; track s.second) { <tr><td>{{ s.second }}</td><td>{{ show(s.throughput, '') }}</td><td>{{ show(s.p95, ' ms') }}</td><td>{{ s.failed }}</td></tr> }</tbody></table></div></details>
    }`,
  styles: `:host { display: grid; gap: 16px; min-width: 0; } .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 16px 24px; } summary { cursor: pointer; } table.t th, table.t td { padding: 6px 12px; }`,
})
export class LoadFigures {
  readonly metrics = input.required<LoadMetrics>();
  readonly before = input<{ number: number; metrics: LoadMetrics } | null>(null);
  readonly show = show;
  readonly rows = computed(() => {
    const [now, then] = [this.metrics(), this.before()?.metrics];
    const row = (label: string, key: Exclude<keyof LoadMetrics, 'series'>, unit = '') => ({ label, now: show(now[key], unit), then: show(then?.[key], unit) });
    return [row('Users', 'users'), row('Requests', 'requests'), row('Requests per second', 'throughput'), row('Failed requests', 'errors', '%'), row('Median time', 'median', ' ms'), row('Average time', 'average', ' ms'),
      row('95% of answers within', 'p95', ' ms'), row('99% of answers within', 'p99', ' ms'), row('Slowest answer', 'max', ' ms')];
  });
  course(key: 'throughput' | 'p95') { return (this.metrics().series ?? []).map((s) => ({ second: s.second, value: s[key] })); }
}
