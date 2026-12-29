import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, input, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Session, tone } from '../../core/api';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { type Job, jobLink } from '../auto/jobs';
import { TRIGGERS } from './pipelines';

interface Check { check: 'jobs' | 'pass_rate' | 'critical_defects'; ok: boolean; limit: number; actual: number }
interface Run {
  id: string; number: number; pipelineId: string; name: string; trigger: string; commit: string | null; branch: string; pull: number | null; status: string; error: string; checks: Check[]; minPassRate: number; report: string; reportError: string;
  createdBy: string | null; createdAt: string; finishedAt: string | null; passed: number; total: number; jobs: Pick<Job, 'id' | 'number' | 'type' | 'title' | 'status' | 'error' | 'passed' | 'total'>[];
}

@Component({
  selector: 'q-pipeline-run', imports: [RouterLink, DatePipe, MatButtonModule, MatProgressBarModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let r = data.value();
      <a [routerLink]="['/p', pid(), 'pipelines', r.pipelineId]">{{ r.name }}</a>
      <div class="head"><h1>RUN-{{ r.number }} {{ r.name }}</h1>@if (!r.finishedAt && session.can('automation.run')) { <button matButton="outlined" (click)="cancel()">Cancel run</button> }</div>
      <section class="panel">@if (!r.finishedAt) { <mat-progress-bar mode="indeterminate" aria-label="Running" /> }
        <div class="body"><dl class="facts">
          <div><dt>Status</dt><dd aria-live="polite"><span class="tag" [class]="tone(r.status)">{{ label(r.status) }}</span></dd></div>
          <div><dt>Tests</dt><dd>{{ r.passed }} of {{ r.total }} passed</dd></div>
          <div><dt>Started by</dt><dd>{{ r.trigger === 'person' ? r.createdBy : triggers[r.trigger] + ', with the rights of ' + r.createdBy }}</dd></div>
          @if (r.commit) { <div><dt>Commit</dt><dd><code>{{ r.commit.slice(0, 12) }}</code>{{ r.branch ? ' on ' + r.branch : '' }}{{ r.pull ? ', pull request #' + r.pull : '' }}</dd></div> }
          <div><dt>Started</dt><dd>{{ r.createdAt | date: 'medium' }}</dd></div>
          @if (r.report) { <div><dt>At the Git host</dt><dd>{{ r.report === 'sent' ? 'Shown' : r.report === 'due' ? 'Being sent' : 'Could not be shown' }}{{ r.reportError ? ': ' + r.reportError : '' }}</dd></div> }</dl>
          @if (r.error) { <p role="alert" class="pre bad">{{ r.error }}</p> }</div></section>
      @if (r.checks.length) { <section class="panel"><header><h2>Release gate</h2></header>
        @for (c of r.checks; track c.check) { <div class="row"><span>{{ text(c) }}</span><span class="tag" [class]="c.ok ? 'ok' : 'bad'">{{ c.ok ? 'Met' : 'Not met' }}</span></div> }</section> }
      <section class="panel"><header><h2>Test runs</h2></header>
        @for (j of r.jobs; track j.id) { <div class="row"><div><a [routerLink]="link(j)">JOB-{{ j.number }} {{ j.title }}</a>@if (j.error) { <br><span class="bad">{{ j.error }}</span> }</div>
          <span class="muted">{{ j.total ? j.passed + ' of ' + j.total + ' passed' : '' }}</span><span class="tag" [class]="tone(j.status)">{{ label(j.status) }}</span></div> }
        @empty { <p class="empty">Nothing was started.</p> }</section>
    }</div>`,
  styles: '.row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding: 10px 18px; border-bottom: 1px solid var(--q-line); } .row:last-child { border-bottom: 0; } .row > :first-child { flex: 1 1 260px; min-width: 0; } .bad { color: var(--q-bad); } .tag.ok, .tag.bad { border-color: currentColor; }',
})
export class PipelineRunPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly triggers = TRIGGERS;
  readonly data = resource({ params: () => `projects/${this.pid()}/pipelines/runs/${this.id()}`, loader: ({ params }) => this.api.get<Run>(params) });

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => this.data.reload() })));
    // The answer of the Git host comes a few seconds after the last test, without a live event.
    effect((onCleanup) => {
      if (!this.data.hasValue() || this.data.value().report !== 'due') return;
      const timer = setTimeout(() => this.data.reload(), 4000);
      onCleanup(() => clearTimeout(timer));
    });
  }
  link(j: Run['jobs'][number]): string[] { return jobLink(this.pid(), j); }
  text(c: Check): string {
    return c.check === 'pass_rate' ? `At least ${c.limit}% of the tests pass: ${c.actual}%` : c.check === 'jobs' ? `Every test run came to an end: ${c.actual ? `${c.actual} did not` : 'yes'}` : `No critical defect is open: ${c.actual || 'none'}`;
  }
  async cancel(): Promise<void> { if (await this.ui.run(() => this.api.send('POST', `projects/${this.pid()}/pipelines/runs/${this.id()}/cancel`), 'The run is being cancelled')) this.data.reload(); }
}
