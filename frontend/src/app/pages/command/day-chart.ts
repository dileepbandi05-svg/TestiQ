import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, signal } from '@angular/core';

export interface Day { day: string; passed: number; failed: number }
const HEIGHT = 190, LEFT = 36, RIGHT = 14, TOP = 10, BOTTOM = 24;

/** Results of each day, failed on top of passed. */
@Component({
  selector: 'q-day-chart', changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="legend"><span><i class="passed"></i>Passed</span><span><i class="failed"></i>Failed</span></div>
    <div class="plot" (pointermove)="point($event)" (pointerleave)="at.set(null)">
      <svg [attr.viewBox]="'0 0 ' + width() + ' ' + height" [attr.height]="height" role="img" aria-label="Results of the last 14 days. The numbers are in the table below.">
        @for (t of plot().ticks; track t.y) { <line class="grid" [attr.x1]="left" [attr.x2]="width()" [attr.y1]="t.y" [attr.y2]="t.y" /><text [attr.x]="left - 6" [attr.y]="t.y + 4" text-anchor="end">{{ t.label }}</text> }
        @for (d of plot().days; track d.day; let i = $index) {
          @if (d.passed) { <path class="passed" [attr.d]="d.passedPath" /> } @if (d.failed) { <path class="failed" [attr.d]="d.failedPath" /> }
          @if ((plot().days.length - 1 - i) % plot().step === 0) { <text [attr.x]="d.middle" [attr.y]="bottom" text-anchor="middle">{{ d.short }}</text> }
        }
      </svg>
      @if (hover(); as d) { <div class="tip" [class.before]="d.middle > width() * 0.6" [style.left.px]="d.middle"><b>{{ d.long }}</b><br>{{ d.passed }} passed, {{ d.failed }} failed</div> }
    </div>
    <details><summary>As a table</summary><div class="scroll"><table class="t"><thead><tr><th>Day</th><th>Passed</th><th>Failed</th></tr></thead><tbody>
      @for (d of plot().days; track d.day) { <tr><td>{{ d.long }}</td><td class="num">{{ d.passed }}</td><td class="num">{{ d.failed }}</td></tr> }</tbody></table></div></details>`,
  styles: `:host { display: grid; gap: 8px; min-width: 0; } .plot { position: relative; } svg { display: block; width: 100%; } text { font-size: 11px; fill: var(--q-muted); } .grid { stroke: var(--q-line); }
    path.passed { fill: var(--q-series); } path.failed { fill: var(--q-fail); }
    .legend { display: flex; gap: 16px; font-size: 13px; } .legend span { display: flex; align-items: center; gap: 6px; } i { width: 10px; height: 10px; border-radius: 3px; } i.passed { background: var(--q-series); } i.failed { background: var(--q-fail); }
    .tip { position: absolute; top: 4px; margin-left: 16px; padding: 4px 8px; background: var(--q-panel); border: 1px solid var(--q-line); border-radius: 6px; font-size: 12px; white-space: nowrap; pointer-events: none; } .tip.before { margin-left: -16px; transform: translateX(-100%); }
    summary { cursor: pointer; } table.t th, table.t td { padding: 6px 12px; } .scroll table { min-width: 0; }`,
})
export class DayChart {
  readonly days = input.required<Day[]>();
  readonly at = signal<number | null>(null);
  /** Drawn at its real width, so that the text keeps its size on a phone. */
  readonly width = signal(480);
  readonly height = HEIGHT; readonly left = LEFT; readonly bottom = HEIGHT - 6;
  readonly plot = computed(() => {
    const most = Math.max(1, ...this.days().map((d) => d.passed + d.failed));
    const size = 10 ** Math.floor(Math.log10(most));
    const top = Math.max(2, [1, 2, 4, 6, 8, 10].map((n) => n * size).find((n) => n >= most)!);
    const base = HEIGHT - BOTTOM, high = base - TOP, wide = (this.width() - LEFT - RIGHT) / Math.max(1, this.days().length), thick = Math.min(22, wide * 0.7);
    const day = (text: string, options: Intl.DateTimeFormatOptions) => new Date(`${text}T00:00:00Z`).toLocaleDateString('en', { ...options, timeZone: 'UTC' });
    /** A bar with a rounded end, or a flat one below another. */
    const bar = (x: number, from: number, to: number, round: boolean) => {
      const r = round ? Math.min(4, from - to) : 0;
      return `M${x} ${from}V${to + r}Q${x} ${to} ${x + r} ${to}H${x + thick - r}Q${x + thick} ${to} ${x + thick} ${to + r}V${from}Z`;
    };
    return {
      step: Math.max(2, Math.ceil(48 / wide)), // days between two dates, so that they do not touch
      ticks: [0, 0.5, 1].map((n) => ({ y: base - n * high, label: String(n * top) })),
      days: this.days().map((d, i) => {
        const x = LEFT + i * wide + (wide - thick) / 2, y = base - d.passed / top * high, end = base - (d.passed + d.failed) / top * high;
        const gap = d.passed && y - end > 4 ? 2 : 0;
        return { ...d, middle: x + thick / 2, passedPath: bar(x, base, y, !d.failed), failedPath: bar(x, y - gap, end, true), short: day(d.day, { day: 'numeric', month: 'short' }), long: day(d.day, { weekday: 'short', day: 'numeric', month: 'short' }) };
      }),
    };
  });
  readonly hover = computed(() => { const at = this.at(); return at === null ? null : this.plot().days[Math.floor((at - LEFT) / ((this.width() - LEFT - RIGHT) / this.days().length))] ?? null; });
  constructor() {
    const watch = new ResizeObserver(([e]) => { if (e!.contentRect.width) this.width.set(Math.round(e!.contentRect.width)); });
    watch.observe(inject<ElementRef<HTMLElement>>(ElementRef).nativeElement);
    inject(DestroyRef).onDestroy(() => watch.disconnect());
  }
  point(e: PointerEvent): void { this.at.set(e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left); }
}
