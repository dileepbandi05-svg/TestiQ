import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, resource, signal } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, options, Session, tone } from '../../core/api';
import { EvidencePanel } from '../../core/evidence';
import { control, Ui } from '../../core/ui';
import { defectForm } from './defects';

interface Step { position: number; action: string; expectedResult: string; actualResult: string; status: string }
interface Run {
  id: string; number: number; testCaseId: string; testCaseNumber: number | null; title: string; kind: string; status: string; environmentName: string | null; planName: string | null;
  assignedTo: string | null; assigneeName: string | null; executedBy: string | null; retestOf: string | null; jobId: string | null; browserDevice: string; comment: string; preconditions: string; testData: string;
  startedAt: string | null; finishedAt: string | null; steps: Step[]; defects: { id: string; number: number; title: string; status: string; relation: string }[];
}

@Component({
  selector: 'q-execution', imports: [RouterLink, DatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, EvidencePanel], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'executions']">All runs</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let r = data.value();
      <div class="head"><h1>RUN-{{ r.number }} {{ r.title }}</h1>
        <div class="actions">
          <button matButton="outlined" (click)="report(r)">Report defect</button>
          @if (!r.finishedAt) { <button matButton="filled" (click)="finish(r)">Finish run</button> }
        </div></div>
      <section class="panel"><div class="body">
        <dl class="facts">
          <div><dt>Result</dt><dd><span class="tag" [class]="tone(r.status)">{{ label(r.status) }}</span></dd></div>
          <div><dt>Test case</dt><dd>@if (r.testCaseNumber) { <a [routerLink]="['/p', pid(), 'test-cases', r.testCaseId]">TC-{{ r.testCaseNumber }}</a> }</dd></div>
          <div><dt>Kind</dt><dd>{{ label(r.kind) }}@if (r.retestOf) { of <a [routerLink]="['/p', pid(), 'executions', r.retestOf]">an earlier run</a> }</dd></div>
          <div><dt>Environment</dt><dd>{{ r.environmentName ?? 'None' }}</dd></div>
          <div><dt>Assigned to</dt><dd>{{ r.assigneeName ?? 'Nobody' }}</dd></div>
          @if (r.finishedAt) { <div><dt>Finished</dt><dd>{{ r.finishedAt | date: 'medium' }}, {{ r.executedBy }}</dd></div> }
          @if (r.jobId && session.can('automation.view')) { <div><dt>Automated run</dt><dd><a [routerLink]="['/p', pid(), 'browser-runs', r.jobId]">Results, log and evidence</a></dd></div> }
          @if (r.browserDevice) { <div><dt>Browser or device</dt><dd>{{ r.browserDevice }}</dd></div> }
        </dl>
        @if (r.preconditions) { <div><h2>Preconditions</h2><p class="pre">{{ r.preconditions }}</p></div> }
        @if (r.testData) { <div><h2>Test data</h2><p class="pre">{{ r.testData }}</p></div> }
        @if (r.comment) { <div><h2>Comment</h2><p class="pre">{{ r.comment }}</p></div> }
      </div></section>
      <section class="panel"><header><h2>Steps</h2><span class="muted">{{ done() }} of {{ r.steps.length }} done</span></header>
        @for (s of r.steps; track s.position) {
          <div class="step" [attr.aria-label]="'Step ' + s.position" role="group">
            <div class="what"><b>{{ s.position }}. <span class="pre">{{ s.action }}</span></b>
              @if (s.expectedResult) { <p class="pre"><span class="muted">Expected:</span> {{ s.expectedResult }}</p> }
              @if (r.finishedAt && s.actualResult) { <p class="pre"><span class="muted">Actual:</span> {{ s.actualResult }}</p> }</div>
            @if (r.finishedAt) { <span class="tag" [class]="tone(s.status)">{{ label(s.status) }}</span> }
            @else {
              <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Actual result</mat-label>
                <textarea matInput rows="1" [value]="actual()[s.position]" (input)="note(s.position, $any($event.target).value)"></textarea></mat-form-field>
              <div class="actions">
                @for (o of results; track o.value) {
                  <button [matButton]="s.status === o.value ? 'filled' : 'outlined'" [attr.aria-pressed]="s.status === o.value" (click)="mark(s, o.value)">{{ o.label }}</button>
                }
                <button matButton (click)="evidence.add(s.position)">Add evidence</button>
              </div>
            }
          </div>
        } @empty { <p class="empty">{{ r.jobId ? 'The steps of an automated run are on its own page.' : 'This test case has no steps. Finish the run to record one overall result.' }}</p> }
      </section>
      <q-evidence #evidence [projectId]="pid()" [executionId]="r.id" />
      @if (r.defects.length) {
        <section class="panel"><header><h2>Defects</h2></header><table class="t"><tbody>
          @for (d of r.defects; track d.id) { <tr><td><a [routerLink]="['/p', pid(), 'defects', d.id]">DEF-{{ d.number }} {{ d.title }}</a></td><td><span class="tag" [class]="tone(d.status)">{{ label(d.status) }}</span></td></tr> }
        </tbody></table></section>
      }
    }</div>`,
  styles: `
    .step { display: grid; gap: 10px; padding: 16px 18px; border-bottom: 1px solid var(--q-line); justify-items: start; }
    .step:last-child { border-bottom: 0; } .step mat-form-field { width: min(640px, 100%); } .what { display: grid; gap: 4px; }`,
})
export class ExecutionPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  readonly results = options(['passed', 'failed', 'blocked', 'skipped']);
  private readonly path = computed(() => `projects/${this.pid()}/executions/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Run>(params) });
  readonly done = computed(() => this.data.hasValue() ? this.data.value().steps.filter((s) => s.status !== 'not_run').length : 0);
  /** Typed notes, kept while the run reloads after each step. */
  private readonly typed = signal<Record<number, string>>({});
  readonly actual = linkedSignal<Record<number, string>>(() => ({ ...Object.fromEntries((this.data.value()?.steps ?? []).map((s) => [s.position, s.actualResult])), ...this.typed() }));

  note(position: number, text: string): void { this.typed.update((t) => ({ ...t, [position]: text })); }

  async mark(s: Step, status: string): Promise<void> {
    try {
      await this.api.send('PATCH', `${this.path()}/steps/${s.position}`, { status, actualResult: this.actual()[s.position] ?? '' });
      this.data.reload();
    } catch (e) { this.ui.toast(errorText(e)); }
  }

  async finish(r: Run): Promise<void> {
    // Notes typed after a step was marked are saved too.
    for (const s of r.steps) if (this.typed()[s.position] !== undefined && this.typed()[s.position] !== s.actualResult && s.status !== 'not_run') await this.mark(s, s.status);
    if (await this.ui.form({
      title: 'Finish run', text: 'The result cannot be changed afterwards.', action: 'Finish run',
      form: new FormGroup({ ...(r.steps.length ? {} : { status: control('passed') }), browserDevice: control(r.browserDevice), comment: control(r.comment) }),
      fields: [...(r.steps.length ? [] : [{ name: 'status', label: 'Result', type: 'select' as const, options: this.results }]),
        { name: 'browserDevice', label: 'Browser or device' }, { name: 'comment', label: 'Comment', type: 'textarea' }],
      submit: (v) => this.api.send('POST', `${this.path()}/finish`, v),
    })) this.data.reload();
  }

  async report(r: Run): Promise<void> {
    const failed = r.steps.filter((s) => s.status === 'failed');
    const id = await defectForm(this.api, this.ui, this.pid(), {
      executionId: r.id, title: r.title, browserDevice: r.browserDevice, stepsToReproduce: r.steps.map((s) => `${s.position}. ${s.action}`).join('\n'),
      expectedResult: failed.map((s) => s.expectedResult).join('\n'), actualResult: failed.map((s) => s.actualResult).join('\n'),
    });
    if (id) void this.router.navigate(['/p', this.pid(), 'defects', id]);
  }
}
