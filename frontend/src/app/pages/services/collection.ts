import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, Page, Session, tone } from '../../core/api';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { jobLink, type Kind, startServiceRun } from '../auto/jobs';
import { AndroidEditor } from './android-editor';
import { collectionForm } from './collections';
import { PageEditor } from './page-editor';
import { type Definition, type ServiceTest, TestEditor } from './test-editor';

interface Collection { id: string; kind: Kind; name: string; description: string; connection: string | null; tests: ServiceTest[]; lastJobId: string | null; lastStatus: string | null }

@Component({
  selector: 'q-collection', imports: [RouterLink, MatButtonModule, MatIconModule, TestEditor, PageEditor, AndroidEditor], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let c = data.value();
      <a [routerLink]="['/p', pid(), c.kind + '-tests']">All {{ c.kind === 'api' ? 'API' : c.kind === 'android' ? 'Android' : c.kind }} collections</a>
      <div class="head"><div><h1>{{ c.name }}</h1>
          <p class="muted">{{ c.connection ? (c.kind === 'android' ? 'App: ' : 'Database connection: ') + c.connection : about[c.kind] }}</p></div>
        <div class="actions">
          @if (session.can('automation.manage')) { <button matButton="outlined" (click)="edit(c)">Edit collection</button><button matButton="outlined" (click)="remove(c)">Delete</button> }
          @if (session.can('automation.run')) { <button matButton="filled" [disabled]="!c.tests.length" (click)="run(c)">Run all tests</button> }
        </div></div>
      @if (c.description) { <p class="pre">{{ c.description }}</p> }
      @if (c.lastJobId) { <p>Last run: <a [routerLink]="link(c)"><span class="tag" [class]="tone(c.lastStatus!)">{{ label(c.lastStatus!) }}</span></a></p> }

      <section class="panel"><header><h2>Tests</h2>
          @if (session.can('automation.manage')) { <button matButton="tonal" [disabled]="editing() !== null" (click)="open('new')">New test</button> }</header>
        @for (t of c.tests; track t.id; let i = $index) {
          <div class="test">
            <div class="row"><span class="muted">{{ i + 1 }}</span>
              <div class="what"><b>{{ t.name }}</b><code>{{ what(c.kind, t.definition) }}</code>
                <span class="muted">{{ checks(c.kind, t.definition) }}@if (t.testCaseId) {, <a [routerLink]="['/p', pid(), 'test-cases', t.testCaseId]">TC-{{ t.testCaseNumber }}</a>}</span></div>
              <span class="tag" [class]="tone(t.lastStatus ?? '')">{{ label(t.lastStatus ?? 'not_run') }}</span>
              <div class="actions">
                @if (session.can('automation.run')) { <button matButton [attr.aria-label]="'Run ' + t.name" (click)="run(c, t)">Run</button> }
                @if (session.can('automation.manage')) {
                  <button matIconButton [disabled]="i === 0" [attr.aria-label]="'Move ' + t.name + ' up'" (click)="move(c, i, -1)"><mat-icon>arrow_upward</mat-icon></button>
                  <button matIconButton [disabled]="i === c.tests.length - 1" [attr.aria-label]="'Move ' + t.name + ' down'" (click)="move(c, i, 1)"><mat-icon>arrow_downward</mat-icon></button>
                  <button matButton [disabled]="editing() !== null" [attr.aria-label]="'Edit ' + t.name" (click)="open(t.id)">Edit</button>
                  <button matButton [disabled]="editing() !== null" [attr.aria-label]="'Delete ' + t.name" (click)="removeTest(t)">Delete</button>
                }</div></div>
            @if (editing() === t.id && c.kind === 'visual') { <q-page-editor [collection]="path()" [test]="t" [cases]="cases()" (closed)="close($event)" /> }
            @else if (editing() === t.id && c.kind === 'android') { <q-android-editor [collection]="path()" [test]="t" [cases]="cases()" (closed)="close($event)" /> }
            @else if (editing() === t.id) { <q-test-editor [kind]="c.kind" [collection]="path()" [test]="t" [cases]="cases()" (closed)="close($event)" /> }
          </div>
        } @empty { @if (editing() !== 'new') { <p class="empty">No tests yet.</p> } }
        @if (editing() === 'new' && c.kind === 'visual') { <q-page-editor [collection]="path()" [cases]="cases()" (closed)="close($event)" /> }
        @else if (editing() === 'new' && c.kind === 'android') { <q-android-editor [collection]="path()" [cases]="cases()" (closed)="close($event)" /> }
        @else if (editing() === 'new') { <q-test-editor [kind]="c.kind" [collection]="path()" [cases]="cases()" (closed)="close($event)" /> }
      </section>
    }</div>`,
  styles: `.test { border-bottom: 1px solid var(--q-line); } .test:last-child { border-bottom: 0; } .row { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 10px 18px; }
    .what { flex: 1 1 280px; min-width: 0; display: grid; gap: 2px; } .what code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--q-muted); } .row .actions { align-items: center; gap: 2px; }`,
})
export class CollectionPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly about: Record<Kind, string> = {
    api: 'Requests run in this order and share their cookies.', database: '', performance: 'Load tests run one after the other.', visual: 'Each environment has its own approved pictures.', android: '',
  };
  what(kind: Kind, d: Definition): string {
    if (kind === 'android') return `${d.steps!.length} ${d.steps!.length === 1 ? 'step' : 'steps'}`;
    return kind === 'database' ? d.sql! : kind === 'visual' ? `${d.path}, ${d.width} × ${d.height}` : `${d.method} ${d.path}${kind === 'performance' ? `, ${d.users} ${d.users === 1 ? 'user' : 'users'}, ${d.durationSeconds} s` : ''}`;
  }
  checks(kind: Kind, d: Definition): string {
    if (kind === 'visual') return [d.compare && 'Picture', d.accessibility !== 'off' && 'Accessibility'].filter(Boolean).join(' and ');
    if (kind === 'android') return d.fresh ? 'Starts with an empty app' : 'Keeps what earlier tests left';
    return `${d.checks.length} ${d.checks.length === 1 ? 'check' : 'checks'}`;
  }
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  readonly path = computed(() => `projects/${this.pid()}/services/collections/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Collection>(params) });
  /** The id of the test that is open for editing, or "new". */
  readonly editing = signal<string | null>(null);
  readonly cases = signal<{ value: string; label: string }[]>([]);

  constructor() {
    const live = inject(Live);
    // Not while someone types, because reloading would replace the editor.
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => { if (this.editing() === null) this.data.reload(); } })));
  }
  link(c: Collection): string[] { return jobLink(this.pid(), { id: c.lastJobId!, type: `${c.kind}.run` }); }

  async open(id: string): Promise<void> {
    const { items } = await this.api.get<Page<{ id: string; number: number; title: string }>>(`projects/${this.pid()}/test-cases`, { pageSize: 100 }).catch(() => ({ items: [] }));
    const all = items.map((c) => ({ value: c.id, label: `TC-${c.number} ${c.title}` }));
    const t = this.data.value()?.tests.find((x) => x.id === id);
    if (t?.testCaseId && !all.some((c) => c.value === t.testCaseId)) all.unshift({ value: t.testCaseId, label: `TC-${t.testCaseNumber} ${t.testCaseTitle}` });
    this.cases.set(all);
    this.editing.set(id);
  }
  close(saved: boolean): void { this.editing.set(null); if (saved) this.data.reload(); }

  async edit(c: Collection): Promise<void> { if (await collectionForm(this.api, this.ui, this.pid(), c.kind, c)) this.data.reload(); }
  async remove(c: Collection): Promise<void> {
    if (await this.ui.confirm(`Delete ${c.name}?`, `Its ${c.tests.length} tests are removed for good. Earlier runs are kept.`, 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', this.path()), 'Collection deleted')) void this.router.navigate(['/p', this.pid(), `${c.kind}-tests`]);
  }
  async removeTest(t: ServiceTest): Promise<void> {
    if (await this.ui.confirm(`Delete ${t.name}?`, this.data.value()?.kind === 'visual' ? 'Its approved pictures are no longer used.' : this.data.value()?.kind === 'android' ? 'Earlier runs are kept.' : 'Tests that use a value kept by it will fail.', 'Delete') && await this.ui.run(() => this.api.send('DELETE', `${this.path()}/tests/${t.id}`), 'Test deleted')) this.data.reload();
  }
  async move(c: Collection, from: number, by: number): Promise<void> {
    const ids = c.tests.map((t) => t.id);
    ids.splice(from + by, 0, ...ids.splice(from, 1));
    if (await this.ui.run(() => this.api.send('PUT', `${this.path()}/order`, { ids }), 'Order saved')) this.data.reload();
  }
  async run(c: Collection, t?: ServiceTest): Promise<void> {
    const id = await startServiceRun(this.api, this.ui, this.pid(), c.kind, c, t && [t.id]);
    if (id) void this.router.navigate(jobLink(this.pid(), { id, type: `${c.kind}.run` }));
  }
}
