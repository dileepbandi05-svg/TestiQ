import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, OnDestroy, resource, signal, untracked, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, Session, tone } from '../../core/api';
import { EvidencePanel } from '../../core/evidence';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { defectForm } from '../qa/defects';
import { askAi } from '../ai/ai';
import { LoadFigures, type LoadMetrics } from '../services/load-figures';
import { PictureComparison } from '../services/picture-comparison';
import { jobLink, kindOf, type Job } from './jobs';

interface Result {
  id: string; fileId: string | null; filePath: string; title: string; browser: string; status: string; attempts: number; durationMs: number; errorMessage: string; errorStack: string;
  steps: { title: string; durationMs: number; error?: string }[]; calls: { method: string; path: string; status: number; durationMs: number }[]; metrics: LoadMetrics | null; before: { number: number; metrics: LoadMetrics } | null; isBaseline: boolean;
}
interface Suggestion { id: string; resultId: string; fileId: string; filePath: string; line: number; oldLocator: string; newLocator: string; score: number; reason: string; inAssertion: boolean; status: string }
interface Detail extends Job {
  events: { status: string; at: string }[]; results: Result[]; recommendations: Suggestion[]; applicationVersionId: string | null;
  executions: { id: string; number: number; title: string; status: string }[]; deviceName: string | null; pipelineRunId: string | null; pipelineRunNumber: number | null;
  settings: { files?: { path: string; localChanges?: boolean }[]; collectionId?: string; collection?: string; readOnly?: boolean };
}
export interface LogLine { id: number; at: string; stream: string; message: string }

@Component({
  selector: 'q-run', imports: [RouterLink, DatePipe, MatButtonModule, MatProgressBarModule, EvidencePanel, LoadFigures, PictureComparison], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let j = data.value();
      @if (kindOf(j.type); as kind) { <a [routerLink]="['/p', pid(), kind + '-tests', j.settings.collectionId]">{{ j.settings.collection }}</a> }
      @else if (j.type === 'java.run') { <a [routerLink]="['/p', pid(), 'api-automation']">API automation</a> }
      @else if (j.type === 'security.run') { <a [routerLink]="['/p', pid(), 'security']">Security testing</a> }
      @else { <a [routerLink]="['/p', pid(), 'browser-runs']">All automated runs</a> }
      <div class="head"><h1>JOB-{{ j.number }} {{ j.title }}</h1>
        <div class="actions">
          @if (!j.finishedAt && session.can('automation.run')) { <button matButton="outlined" [disabled]="j.cancelRequested" (click)="cancel()">{{ j.cancelRequested ? 'Stopping' : 'Cancel run' }}</button> }
          @if (j.finishedAt && isRun(j) && session.can('automation.run')) {
            @if (j.failed && (j.type === 'browser.run' || j.type === 'java.run')) { <button matButton="outlined" (click)="rerun(true)">Run failed tests again</button> }
            <button matButton="filled" (click)="rerun(false)">Run again</button>
          }
          @if (j.applicationVersionId) { <a matButton="filled" [routerLink]="['/p', pid(), 'application-map', j.applicationVersionId]">Open map</a> }
        </div></div>
      <section class="panel">
        @if (!j.finishedAt) { <mat-progress-bar mode="indeterminate" aria-label="Running" /> }
        <div class="body"><dl class="facts">
          <div><dt>Status</dt><dd aria-live="polite"><span class="tag" [class]="tone(j.status)">{{ label(j.status) }}</span></dd></div>
          @if (isRun(j)) { <div><dt>Tests</dt><dd>{{ j.passed }} passed, {{ j.failed }} failed{{ j.skipped ? ', ' + j.skipped + ' skipped' : '' }}</dd></div> }
          <div><dt>Environment</dt><dd>{{ j.environmentName ?? 'Deleted' }}</dd></div>
          <div><dt>Started by</dt><dd>{{ j.createdBy }}{{ j.origin === 'editor' ? ', from the editor' : '' }}@if (j.pipelineRunId) {, in <a [routerLink]="['/p', pid(), 'pipelines', 'runs', j.pipelineRunId]">RUN-{{ j.pipelineRunNumber }}</a> }</dd></div>
          <div><dt>Ran on</dt><dd>{{ j.runner === 'local' ? j.deviceName ?? 'The tester’s computer' : j.workerId ?? 'Waiting for a worker' }}</dd></div>
          @if (duration(); as d) { <div><dt>Duration</dt><dd>{{ d }}</dd></div> }
        </dl>
        @if (j.error) { <p role="alert" class="pre error">{{ j.error }}</p> }
        @if (j.type === 'java.run' && j.settings.readOnly) { <p>This was production without permission to change data, so requests other than reading were refused.</p> }
        @if (changed().length) { <p>This run used files that differ from the versions stored here, so it was not recorded for test cases: {{ changed().join(', ') }}</p> }
        <p class="muted">@for (e of j.events; track $index) { {{ label(e.status) }} {{ e.at | date: 'mediumTime' }}@if (!$last) {, } }</p>
        </div></section>

      @if (isRun(j)) {
        <section class="panel"><header><h2>Results</h2></header>
          @for (r of j.results; track r.id) {
            <details [open]="r.status === 'failed' || r.status === 'timed_out' || !!r.metrics">
              <summary><span class="tag" [class]="tone(r.status)">{{ label(r.status) }}</span><b>{{ r.title }}</b>
                <span class="muted">{{ r.browser }}, {{ seconds(r.durationMs) }}{{ r.attempts > 1 ? ', attempt ' + r.attempts : '' }}</span></summary>
              <div class="body">
                <div>@if (r.fileId) { <a [routerLink]="['/p', pid(), 'scripts', r.fileId]">{{ r.filePath }}</a> } @else { {{ r.filePath }} }</div>
                @if (r.errorMessage) { <pre class="error">{{ r.errorMessage }}</pre>
                  <div class="actions"><button matButton="tonal" (click)="defect(j, r)">Report defect</button>
                    @if (session.can('ai.use')) { <button matButton (click)="explain(r)">Explain failure</button> }</div> }
                @for (s of suggestions(r); track s.id) {
                  <div class="suggestion"><h3>Suggested locator {{ s.status === 'proposed' ? '' : '(' + s.status + ')' }}</h3>
                    <p><a [routerLink]="['/p', pid(), 'scripts', s.fileId]">{{ s.filePath }}</a>, line {{ s.line }}: <code>{{ s.oldLocator }}</code></p><p>Replace with: <code>{{ s.newLocator }}</code></p>
                    <p class="muted">{{ s.reason }} Similarity {{ percent(s.score) }}.</p>
                    @if (s.inAssertion) { <p class="error">This locator is part of a check. Approve only if the check still means the same.</p> }
                    @if (s.status === 'proposed' && session.can('automation.manage')) {
                      <div class="actions"><button matButton="filled" (click)="decide(s, 'approved')">Approve change</button><button matButton (click)="decide(s, 'rejected')">Reject</button></div>
                    }</div>
                }
                @if (r.metrics) { <q-load-figures [metrics]="r.metrics" [before]="r.before" /> }
                @if (j.type === 'visual.run' && j.finishedAt) { <q-picture-comparison [pid]="pid()" [jobId]="j.id" [result]="r" (approved)="data.reload()" /> }
                @if (r.calls.length) { <div class="scroll"><table class="t"><thead><tr><th>Request</th><th>Answer</th><th class="num">Time</th></tr></thead><tbody>@for (c of r.calls; track $index) { <tr><td><b>{{ c.method }}</b> {{ c.path }}</td><td>{{ c.status }}</td><td class="num">{{ c.durationMs }} ms</td></tr> }</tbody></table></div> }
                @if (r.steps.length) { <ol>@for (s of r.steps; track $index) { <li [class.error]="s.error">{{ s.title }} <span class="muted">{{ seconds(s.durationMs) }}</span></li> }</ol> }
              </div></details>
          } @empty { <p class="empty">{{ j.finishedAt ? 'No test ran.' : 'Results appear here as tests start.' }}</p> }
        </section>
        @if (j.executions.length) {
          <section class="panel"><header><h2>Recorded for test cases</h2></header><table class="t"><tbody>
            @for (x of j.executions; track x.id) { <tr><td><a [routerLink]="['/p', pid(), 'executions', x.id]">RUN-{{ x.number }} {{ x.title }}</a></td><td><span class="tag" [class]="tone(x.status)">{{ label(x.status) }}</span></td></tr> }
          </tbody></table></section>
        }
      }
      <section class="panel"><header><h2>Log</h2><span class="muted">{{ lines().length }} lines</span></header>
        <div #log class="log" tabindex="0" role="log" aria-label="Execution log">
          @for (l of lines(); track l.id) { <div [class]="l.stream"><time>{{ l.at | date: 'HH:mm:ss' }}</time> {{ l.message }}</div> } @empty { <span class="muted">No output yet</span> }
        </div></section>
      <q-evidence [projectId]="pid()" [jobId]="j.id" />
      @if (j.type.startsWith('browser.')) { <p class="muted">Open a trace with <code>npx playwright show-trace trace.zip</code></p> }
    }</div>`,
  styles: `
    details { border-bottom: 1px solid var(--q-line); } details:last-child { border-bottom: 0; }
    summary { padding: 12px 18px; cursor: pointer; } summary > * { margin-right: 10px; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; font-size: 12.5px; max-height: 420px; overflow: auto; }
    .error { color: var(--q-bad); } ol { margin: 0; padding-left: 22px; }
    .suggestion { display: grid; gap: 6px; border: 1px solid var(--q-line); border-radius: 8px; padding: 12px 14px; } h3 { margin: 0; font-size: 14px; }
    .log { max-height: 420px; overflow: auto; padding: 12px 18px; font: 12.5px/1.6 ui-monospace, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
    .log time { color: var(--q-muted); } .log .stderr, .log .network { color: var(--q-bad); }`,
})
export class RunPage implements OnDestroy {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly log = viewChild<ElementRef<HTMLElement>>('log');
  private readonly evidence = viewChild(EvidencePanel);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  readonly kindOf = kindOf; readonly isRun = (j: Job) => j.type.endsWith('.run');
  private readonly path = computed(() => `projects/${this.pid()}/jobs/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Detail>(params) });
  readonly lines = signal<LogLine[]>([]);
  /** Files of a local run that were not the stored versions. */
  readonly changed = computed(() => (this.data.value()?.settings.files ?? []).filter((f) => f.localChanges).map((f) => f.path));
  readonly duration = computed(() => {
    const j = this.data.value();
    return j?.startedAt && j.finishedAt ? this.seconds(Date.parse(j.finishedAt) - Date.parse(j.startedAt)) : '';
  });
  /** Used while the live connection is down. */
  private readonly poll = setInterval(() => { if (!this.live.connected() && !this.data.value()?.finishedAt) { this.data.reload(); void this.readLog(); } }, 4000);

  constructor() {
    effect((onCleanup) => {
      const jobId = this.id();
      untracked(() => { this.lines.set([]); void this.readLog(); });
      onCleanup(this.live.watch({ jobId }, {
        // Every reload also fetches lines sent before this page joined the room.
        job: (j: { id: string; status: string }) => { if (j.id === jobId) { this.data.reload(); void this.readLog(); if (tone(j.status) || j.status === 'cancelled') this.evidence()?.files.reload(); } },
        results: () => this.data.reload(), logs: (more: LogLine[]) => this.append(more),
      }));
    });
  }
  ngOnDestroy(): void { clearInterval(this.poll); }

  private async readLog(): Promise<void> {
    try { this.append(await this.api.get<LogLine[]>(`${this.path()}/logs`, { after: this.lines().at(-1)?.id })); } catch { /* the page shows its own error */ }
  }
  private append(more: LogLine[]): void {
    const known = new Set(this.lines().map((l) => l.id));
    const fresh = more.filter((l) => !known.has(l.id));
    if (!fresh.length) return;
    const box = this.log()?.nativeElement;
    const atEnd = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    this.lines.update((all) => [...all, ...fresh].sort((a, b) => a.id - b.id));
    if (atEnd) setTimeout(() => { const b = this.log()?.nativeElement; if (b) b.scrollTop = b.scrollHeight; });
  }
  suggestions(r: Result): Suggestion[] { return this.data.value()!.recommendations.filter((s) => s.resultId === r.id); }
  seconds(ms: number): string { return ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`; }
  percent(score: number): string { return `${Math.round(score * 100)}%`; }

  async cancel(): Promise<void> { if (await this.ui.run(() => this.api.send('POST', `${this.path()}/cancel`), 'The run is being stopped')) this.data.reload(); }
  async rerun(failedOnly: boolean): Promise<void> {
    let id = '';
    if (await this.ui.run(async () => { id = (await this.api.send<{ id: string }>('POST', `${this.path()}/rerun`, { failedOnly })).id; }, 'Run started')) void this.router.navigate(jobLink(this.pid(), { id, type: this.data.value()!.type }));
  }
  async decide(s: Suggestion, decision: 'approved' | 'rejected'): Promise<void> {
    if (await this.ui.run(() => this.api.send('POST', `projects/${this.pid()}/automation/recommendations/${s.id}/decision`, { decision }), decision === 'approved' ? 'Script updated as a new draft version' : 'Suggestion rejected')) this.data.reload();
  }
  explain(r: Result): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), { task: 'failure_analysis', resultId: r.id }); }
  async defect(j: Detail, r: Result): Promise<void> {
    const id = await defectForm(this.api, this.ui, this.pid(), {
      title: r.title, browserDevice: ['browser.run', 'visual.run'].includes(j.type) ? r.browser : '', stepsToReproduce: r.steps.map((s, i) => `${i + 1}. ${s.title}`).join('\n'), actualResult: r.errorMessage.slice(0, 5000), stackTrace: r.errorStack.slice(0, 10_000),
      consoleLog: this.lines().filter((l) => l.stream === 'console').map((l) => l.message).join('\n').slice(0, 10_000), networkLog: this.lines().filter((l) => l.stream === 'network').map((l) => l.message).join('\n').slice(0, 10_000),
      description: `Found by automated run JOB-${j.number}.`, automationResultId: r.id, ...(j.executions.length === 1 && { executionId: j.executions[0]!.id }),
    });
    if (id) void this.router.navigate(['/p', this.pid(), 'defects', id]);
  }
}
