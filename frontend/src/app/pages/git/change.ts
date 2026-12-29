import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, Session, tone } from '../../core/api';
import { Ui } from '../../core/ui';
import { startRun } from '../auto/jobs';
import { startJavaRun } from '../java/java';
import { firstLine } from './git';

interface Change {
  id: string; repository: string; sha: string; author: string; url: string; files: { path: string; status: string }[]; filesError: string; runs: { id: string; number: number; name: string; status: string; createdAt: string }[];
  message?: string; committedAt?: string; number?: number; title?: string; state?: string; source?: string; target?: string; changedAt?: string;
  impact: {
    references: { kind: 'requirement' | 'test_case' | 'defect'; id: string; number: number; title: string }[]; uncovered: number;
    scripts: { id: string; path: string; engine: string; status: string; reasons: string[] }[]; collections: { id: string; name: string; kind: string; reasons: string[] }[];
  };
}
const RECORD = { requirement: ['REQ', 'requirements'], test_case: ['TC', 'test-cases'], defect: ['DEF', 'defects'] } as const;

@Component({
  selector: 'q-change', imports: [RouterLink, DatePipe, MatButtonModule, MatProgressBarModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'git']">Git Intelligence</a>
    @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" aria-label="Reading the change" /> }
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let c = data.value();
      <div class="head"><h1>{{ c.message === undefined ? '#' + c.number + ' ' + c.title : first(c.message) }}</h1>
        <div class="actions">@if (c.url) { <a matButton="outlined" [href]="c.url" target="_blank" rel="noopener noreferrer">Open at the Git host</a> }
          @if (java().length && session.can('automation.run')) { <button matButton="filled" (click)="runJava()">Run {{ java().length === 1 ? 'the Java API test class' : java().length + ' Java API test classes' }}</button> }
          @if (approved().length && session.can('automation.run')) { <button matButton="filled" (click)="run()">Run {{ approved().length === 1 ? 'this test' : 'these ' + approved().length + ' tests' }}</button> }</div></div>
      <section class="panel"><div class="body"><dl class="facts">
        <div><dt>Repository</dt><dd>{{ c.repository }}</dd></div><div><dt>Commit</dt><dd><code>{{ c.sha.slice(0, 12) }}</code></dd></div><div><dt>Author</dt><dd>{{ c.author }}</dd></div>
        @if (c.state) { <div><dt>State</dt><dd>{{ label(c.state) }}</dd></div><div><dt>Branches</dt><dd>{{ c.source }} into {{ c.target }}</dd></div> }
        <div><dt>Date</dt><dd>{{ c.committedAt ?? c.changedAt | date: 'medium' }}</dd></div></dl>
        @if (rest(c.message); as text) { <p class="pre">{{ text }}</p> }
        @if (c.impact.references.length) { <p>Names @for (r of c.impact.references; track r.id) { <a [routerLink]="['/p', pid(), record[r.kind][1], r.id]">{{ record[r.kind][0] }}-{{ r.number }} {{ r.title }}</a>@if (!$last) {, } }</p> }
      </div></section>

      <section class="panel"><header><h2>Tests this change concerns</h2></header>
        @for (s of c.impact.scripts; track s.id) {
          <div class="row"><div><a [routerLink]="['/p', pid(), 'scripts', s.id]">{{ s.path }}</a><br><span class="muted">{{ s.reasons.join('. ') }}</span></div>
            @if (s.status !== 'approved') { <span class="tag">{{ label(s.status) }}, not approved</span> }</div> }
        @for (s of c.impact.collections; track s.id) {
          <div class="row"><div><a [routerLink]="['/p', pid(), s.kind + '-tests', s.id]">{{ s.name }}</a><br><span class="muted">{{ s.reasons.join('. ') }}</span></div><span class="tag">{{ s.kind === 'api' ? 'API' : label(s.kind) }}</span></div> }
        @if (!c.impact.scripts.length && !c.impact.collections.length) { <p class="empty">None are known. TestiQ finds them through the rules in "Tests by file", and through numbers such as REQ-12, TC-3 or DEF-7 in the message.</p> }
        @if (c.impact.uncovered && !c.filesError) { <p class="body muted">{{ c.impact.uncovered }} of {{ c.files.length }} changed files match no rule, so tests may be missing here.</p> }</section>

      <section class="panel"><header><h2>Changed files</h2><span class="muted">{{ c.files.length }}</span></header>
        @if (c.filesError) { <p class="body" role="alert">{{ c.filesError }}</p> }
        @if (c.files.length) { <div class="scroll"><table class="t"><tbody>@for (f of c.files; track f.path) { <tr><td><code>{{ f.path }}</code></td><td class="muted">{{ label(f.status) }}</td></tr> }</tbody></table></div> }</section>

      <section class="panel"><header><h2>Pipeline runs for this commit</h2></header>
        @for (r of c.runs; track r.id) { <div class="row"><a [routerLink]="['/p', pid(), 'pipelines', 'runs', r.id]">RUN-{{ r.number }} {{ r.name }}</a><span class="muted">{{ r.createdAt | date: 'medium' }}</span><span class="tag" [class]="tone(r.status)">{{ label(r.status) }}</span></div> }
        @empty { <p class="empty">None yet.</p> }</section>
    }</div>`,
  styles: `.row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px 16px; padding: 10px 18px; border-bottom: 1px solid var(--q-line); } .row:last-child { border-bottom: 0; } .row > div { min-width: 0; overflow-wrap: anywhere; } td code { overflow-wrap: anywhere; }`,
})
export class ChangePage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  /** From the route: commits or pulls. */
  readonly kind = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly record = RECORD;
  readonly data = resource({ params: () => `projects/${this.pid()}/git/${this.kind()}/${this.id()}`, loader: ({ params }) => this.api.get<Change>(params) });
  readonly approved = computed(() => this.data.hasValue() ? this.data.value().impact.scripts.filter((s) => s.status === 'approved' && s.engine !== 'java') : []);
  readonly java = computed(() => this.data.hasValue() ? this.data.value().impact.scripts.filter((s) => s.status === 'approved' && s.engine === 'java') : []);
  first(message: string): string { return firstLine(message) || '(no message)'; }
  rest(message?: string): string { return (message ?? '').split('\n').slice(1).join('\n').trim(); }
  async runJava(): Promise<void> {
    const id = await startJavaRun(this.api, this.ui, this.pid(), { scriptIds: this.java().map((s) => s.id) });
    if (id) void this.router.navigate(['/p', this.pid(), 'api-automation', 'runs', id]);
  }
  async run(): Promise<void> {
    const id = await startRun(this.api, this.ui, this.pid(), this.approved().map((s) => s.id));
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
}
