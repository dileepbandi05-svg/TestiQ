import { ChangeDetectionStrategy, Component, computed, inject, input, resource, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { Api, errorText, Session } from '../../core/api';
import { Ui } from '../../core/ui';

interface Report { title: string; scope: string; generatedAt: string; summary: { label: string; value: string | number }[]; columns: string[]; rows: (string | number | null)[][] }

@Component({
  selector: 'q-reports', imports: [MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatProgressBarModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>Reports</h1><div class="actions">@for (f of formats; track f.value) { <button matButton="outlined" (click)="download(f.value)">{{ f.label }}</button> }</div></div>
    <div class="filters">
      <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Report</mat-label><mat-select [value]="kind()" (valueChange)="kind.set($event)">
        @for (k of kinds; track k.value) { <mat-option [value]="k.value">{{ k.label }}</mat-option> }</mat-select></mat-form-field>
      @if (kind() !== 'coverage') {
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>From</mat-label><input matInput type="date" [value]="from()" (change)="from.set($any($event.target).value)"></mat-form-field>
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>To</mat-label><input matInput type="date" [value]="to()" (change)="to.set($any($event.target).value)"></mat-form-field>
      }</div>
    @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let r = data.value();
      <section class="panel"><header><h2>{{ r.title }}</h2><span class="muted">{{ r.generatedAt }}</span></header>
        <div class="body"><p class="muted">{{ r.scope }}</p>
          <dl class="facts">@for (s of r.summary; track s.label) { <div><dt>{{ s.label }}</dt><dd class="big">{{ s.value }}</dd></div> }</dl></div></section>
      <section class="panel">
        @if (r.rows.length) { <div class="scroll"><table class="t"><thead><tr>@for (c of r.columns; track c) { <th>{{ c }}</th> }</tr></thead><tbody>
          @for (row of r.rows; track $index) { <tr>@for (cell of row; track $index) { <td class="pre">{{ cell }}</td> }</tr> }</tbody></table></div> }
        @else { <p class="empty">No records match.</p> }</section>
    }</div>`,
  styles: '.big { font-size: 20px; font-weight: 620; }',
})
export class Reports {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText;
  readonly kinds = [
    { value: 'execution', label: 'All test runs' }, { value: 'smoke', label: 'Smoke' }, { value: 'sanity', label: 'Sanity' }, { value: 'regression', label: 'Regression' }, { value: 'functional', label: 'Functional' }, { value: 'negative', label: 'Negative' },
    { value: 'release', label: 'Release' }, { value: 'retest', label: 'Retesting' }, { value: 'defects', label: 'Defects' },
    ...(this.session.can('security.view') ? [{ value: 'security', label: 'Security' }] : []),
    ...(this.session.can('requirement.view') ? [{ value: 'coverage', label: 'Requirement coverage' }] : []),
  ];
  readonly formats = [{ value: 'xlsx', label: 'Excel' }, { value: 'csv', label: 'CSV' }, { value: 'html', label: 'HTML' }, { value: 'pdf', label: 'PDF' }];
  readonly kind = signal('execution'); readonly from = signal(''); readonly to = signal('');
  private readonly query = computed(() => ({ from: this.kind() === 'coverage' ? '' : this.from(), to: this.kind() === 'coverage' ? '' : this.to() }));
  readonly data = resource({
    params: () => ({ path: `projects/${this.pid()}/reports/${this.kind()}`, query: { ...this.query(), format: 'json' } }),
    loader: ({ params }) => this.api.get<Report>(params.path, params.query),
  });
  async download(format: string): Promise<void> {
    try { await this.api.save(`projects/${this.pid()}/reports/${this.kind()}`, `${this.kind()}-report.${format}`, { ...this.query(), format }); } catch (e) { this.ui.toast(errorText(e)); }
  }
}
