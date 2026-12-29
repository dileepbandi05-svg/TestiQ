import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, viewChild } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, options, Session, tone } from '../../core/api';
import { Column, Filter, List } from '../../core/list';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';

export const TASKS: Record<string, string> = {
  requirement_analysis: 'Requirement review', test_generation: 'Test cases', failure_analysis: 'Failure analysis', defect_triage: 'Defect review',
  script_generation: 'Script', assistant: 'Question', command: 'Command', api_scenarios: 'API scenarios', security_finding: 'Security finding',
};
interface Model { id: string; kind: string; label: string; license: string; source: string; memoryGb: number; installed: boolean }
interface Status { available: boolean; reason: string; model: string | null; models: Model[] }

/** Sends a request to the local AI and opens it. */
export async function askAi(api: Api, ui: Ui, router: Router, pid: string, request: { task: string } & Record<string, unknown>): Promise<void> {
  try {
    const { id } = await api.send<{ id: string }>('POST', `projects/${pid}/ai/analyses`, request);
    await router.navigate(['/p', pid, 'ai', id]);
  } catch (e) { ui.toast(errorText(e)); }
}

@Component({
  selector: 'q-ai', imports: [List, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>AI Intelligence</h1><div class="actions">
      <a matButton [routerLink]="['/p', pid(), 'ai-search']">Search by meaning</a><a matButton="outlined" [routerLink]="['/p', pid(), 'ai-risk']">What to test first</a></div></div>
    @if (status.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (status.value(); as s) {
      @if (s.available) {
        <section class="panel"><div class="body">
          <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>What do you need?</mat-label>
            <mat-select [value]="task()" (valueChange)="task.set($event)">@for (a of asks; track a.task) { <mat-option [value]="a.task">{{ a.label }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Your request</mat-label>
            <textarea matInput rows="3" maxlength="4000" [value]="text()" (input)="text.set($any($event.target).value)"></textarea><mat-hint>{{ hint() }}</mat-hint></mat-form-field>
          <div class="actions"><button matButton="filled" [disabled]="busy() || text().trim().length < 3" (click)="ask()">Ask</button></div>
          <p class="muted">Answers come from {{ modelName(s) }}, which runs on this server. No data leaves it. It can be wrong, so nothing it writes is used before a person accepts it.
            @if (session.can('settings.manage')) { <button matButton (click)="choose(s)">Change model</button> }</p>
        </div></section>
      } @else { <section class="panel"><p class="empty" role="status">{{ s.reason }} <button matButton (click)="status.reload()">Check again</button></p></section> }
    }
    <q-list [path]="'projects/' + pid() + '/ai/analyses'" [columns]="columns" [filters]="filters" empty="Nothing asked yet. You can also ask from a requirement, a failed test or a defect." />
  </div>`,
})
export class AiPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly live = inject(Live);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  private readonly list = viewChild.required(List);
  readonly errorText = errorText;
  readonly status = resource({ loader: () => this.api.get<Status>('ai/status') });
  readonly asks = [
    { task: 'command', label: 'Run tests', hint: 'For example: Run smoke tests for login and member management. You confirm the list before anything runs.' },
    { task: 'script_generation', label: 'Write an automated test', hint: 'Describe one test. The locators come from the latest application map.' },
    { task: 'api_scenarios', label: 'Write API test scenarios', hint: 'Describe what the API must do. The endpoints come from the imported OpenAPI document.' },
    { task: 'assistant', label: 'Answer a question', hint: 'For example: Which requirements mention passwords?' },
  ];
  readonly task = signal('command');
  readonly text = signal('');
  readonly busy = signal(false);
  readonly hint = computed(() => this.asks.find((a) => a.task === this.task())!.hint);
  readonly columns: Column[] = [
    { label: 'Number', value: (r) => `AI-${r.number}` }, { label: 'Request', value: 'title', link: (r) => ['/p', this.pid(), 'ai', r.id] }, { label: 'Type', value: (r) => TASKS[r.task]! },
    { label: 'Status', value: 'status', tag: true }, { label: 'To review', value: (r) => r.open || '' }, { label: 'Asked by', value: (r) => `${r.createdBy}${r.origin === 'editor' ? ', from the editor' : ''}` },
  ];
  readonly filters: Filter[] = [
    { name: 'task', label: 'Type', options: Object.entries(TASKS).map(([value, text]) => ({ value, label: text })) }, { name: 'status', label: 'Status', options: options(['queued', 'running', 'completed', 'failed', 'cancelled']) }];

  constructor() {
    effect((onCleanup) => { onCleanup(this.live.watch({ projectId: this.pid() }, { analysis: (a: { progress: string }) => { if (!a.progress) this.list().reload(); } })); });
  }
  modelName(s: Status): string { return s.models.find((m) => m.id === s.model)?.label ?? s.model!; }
  async ask(): Promise<void> {
    this.busy.set(true);
    await askAi(this.api, this.ui, this.router, this.pid(), { task: this.task(), text: this.text().trim() });
    this.busy.set(false);
  }
  async choose(s: Status): Promise<void> {
    const chat = s.models.filter((m) => m.kind === 'chat');
    const missing = chat.filter((m) => !m.installed);
    if (await this.ui.form({
      title: 'AI model', action: 'Use this model', form: new FormGroup({ model: control(s.model!, Validators.required) }),
      text: `Applies to every project. A larger model answers better and slower.${missing.length ? ` Not installed: ${missing.map((m) => m.label).join(', ')}. The installation guide shows how to add it.` : ''}`,
      fields: [{ name: 'model', label: 'Model', type: 'select', options: chat.filter((m) => m.installed).map((m) => ({ value: m.id, label: `${m.label}, ${m.license}, about ${m.memoryGb} GB of memory` })) }],
      submit: (v) => this.api.send('PUT', 'ai/settings', v),
    })) this.status.reload();
  }
}

interface Match { type: string; id: string; label: string; title: string; content: string; similarity: number }
const SECTION: Record<string, string> = { requirement: 'requirements', test_case: 'test-cases', defect: 'defects', script: 'scripts' };
export const matchLink = (pid: string, m: { type: string; id: string }): string[] => SECTION[m.type] ? ['/p', pid, SECTION[m.type]!, m.id] : ['/p', pid, 'application-map'];

@Component({
  selector: 'q-ai-search', imports: [RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatProgressBarModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'ai']">AI Intelligence</a>
    <h1>Search by meaning</h1>
    <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search</mat-label>
      <input matInput type="search" [value]="query()" (change)="query.set($any($event.target).value.trim())"><mat-hint>Finds requirements, test cases, defects, scripts and pages about the same thing, even in other words.</mat-hint></mat-form-field>
    <section class="panel">
      @if (found.isLoading()) { <mat-progress-bar mode="indeterminate" aria-label="Searching" /> }
      @if (found.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
      @if (found.hasValue()) {
        <div class="scroll"><table class="t"><thead><tr><th>Record</th><th>Content</th><th>Similarity</th></tr></thead><tbody>
          @for (m of found.value(); track m.id) { <tr><td><a [routerLink]="link(pid(), m)">{{ m.label }} {{ m.title }}</a></td><td class="pre muted">{{ m.content.slice(0, 200) }}</td><td class="num">{{ percent(m.similarity) }}</td></tr> }
          @empty { <tr><td colspan="3" class="empty">This project has nothing to search yet.</td></tr> }
        </tbody></table></div>
      } @else if (!found.isLoading() && !found.error()) { <p class="empty">Type what you are looking for and press Enter.</p> }
    </section></div>`,
})
export class AiSearch {
  private readonly api = inject(Api);
  readonly pid = input.required<string>();
  readonly query = signal('');
  readonly errorText = errorText; readonly link = matchLink;
  readonly found = resource({ params: () => this.query().length > 1 ? { pid: this.pid(), q: this.query() } : undefined, loader: ({ params }) => this.api.get<Match[]>(`projects/${params.pid}/ai/search`, { q: params.q }) });
  percent(v: number): string { return `${Math.round(v * 100)}%`; }
}

interface Ranked { id: string; number: number; title: string; priority: string; lastStatus: string | null; lastRunAt: string | null; score: number; reasons: { points: number; text: string }[] }

@Component({
  selector: 'q-ai-risk', imports: [RouterLink, DatePipe, MatButtonModule, MatCheckboxModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'ai']">AI Intelligence</a>
    <div class="head"><h1>What to test first</h1><button matButton="filled" [disabled]="!selected().length" (click)="plan()">Create test plan{{ selected().length ? ' with ' + selected().length : '' }}</button></div>
    <p class="muted">Approved test cases, the riskiest first. The points come only from recorded results, defects, priorities and requirement changes.</p>
    <section class="panel">
      @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
      @if (data.hasValue()) {
        <div class="scroll"><table class="t"><thead><tr><th></th><th>Test case</th><th>Points</th><th>Why</th><th>Last run</th></tr></thead><tbody>
          @for (c of data.value(); track c.id) {
            <tr><td><mat-checkbox [checked]="selected().includes(c.id)" (change)="toggle(c.id)" [aria-label]="'Select ' + c.title" /></td>
              <td><a [routerLink]="['/p', pid(), 'test-cases', c.id]">TC-{{ c.number }} {{ c.title }}</a></td><td class="num">{{ c.score }}</td>
              <td>@for (r of c.reasons; track r.text) { <div>{{ r.text }} <span class="muted">{{ r.points }}</span></div> }</td>
              <td>@if (c.lastStatus) { <span class="tag" [class]="tone(c.lastStatus)">{{ label(c.lastStatus) }}</span> {{ c.lastRunAt | date: 'mediumDate' }} } @else { Never }</td></tr>
          } @empty { <tr><td colspan="5" class="empty">There are no approved test cases yet.</td></tr> }
        </tbody></table></div>
      }
    </section></div>`,
})
export class AiRisk {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly pid = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  readonly data = resource({ params: () => this.pid(), loader: ({ params }) => this.api.get<Ranked[]>(`projects/${params}/ai/risk-selection`) });
  readonly selected = signal<string[]>([]);
  toggle(id: string): void { this.selected.update((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]); }
  async plan(): Promise<void> {
    let id = '';
    if (await this.ui.form({
      title: 'Create test plan', action: 'Create plan', form: new FormGroup({ name: control('Risk-based regression', Validators.required, Validators.maxLength(200)), kind: control('regression') }),
      fields: [{ name: 'name', label: 'Name' }, { name: 'kind', label: 'Kind', type: 'select', options: options(['smoke', 'sanity', 'regression', 'functional', 'negative', 'release']) }],
      submit: async (v) => {
        const why = this.data.value()!.filter((c) => this.selected().includes(c.id)).map((c) => `TC-${c.number}: ${c.reasons.map((r) => r.text).join(', ')}`).join('\n');
        id = (await this.api.send<{ id: string }>('POST', `projects/${this.pid()}/test-plans`, { ...v, description: `Selected by risk.\n${why}`.slice(0, 20_000), testCaseIds: this.selected() })).id;
      },
    })) void this.router.navigate(['/p', this.pid(), 'test-plans', id]);
  }
}
