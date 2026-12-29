import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, options, Page, Session, tone } from '../../core/api';
import { CodeEditor } from '../../core/code-editor';
import { Column, List } from '../../core/list';
import { control, Ui } from '../../core/ui';
import { Framework, starter } from './framework';
import { startJavaRun } from '../java/java';
import { startRecording, startRun } from './jobs';

interface Script {
  id: string; path: string; engine: 'playwright' | 'java'; isTest: boolean; version: number; status: string; tags: string[]; source: string; testCaseId: string | null; testCaseNumber: number | null; testCaseTitle: string | null;
  updatedBy: string | null; updatedAt: string; lastStatus: string | null; content: string; versions: { version: number; changedBy: string | null; changedAt: string }[];
}
const TEMPLATE = `import { expect, test } from '@playwright/test';

// The address comes from the environment. The test account is in
// process.env.QORVEX_USERNAME and process.env.QORVEX_PASSWORD.
test('describe what is checked', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/.+/);
});
`;
const tagList = (text: string) => text.split(/[\s,]+/).map((t) => t.toLowerCase()).filter(Boolean);

@Component({
  selector: 'q-scripts', imports: [List, MatButtonModule, RouterLink], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Automation scripts</h1>
      <div class="actions"><a matButton="outlined" [routerLink]="['/p', pid(), 'framework']">Framework</a><a matButton="outlined" [routerLink]="['/p', pid(), 'api-automation']">Java API tests</a>
        @if (session.can('automation.manage')) { <button matButton="outlined" (click)="record()">Record a test</button><button matButton="outlined" (click)="create()">New script</button> }
        @if (session.can('automation.run')) { <button matButton="filled" (click)="run()">{{ selected().length ? 'Run ' + selected().length + ' selected' : 'Run tests' }}</button> }
      </div></div>
    <q-list [path]="'projects/' + pid() + '/automation/scripts?engine=playwright'" [columns]="columns" [filters]="filters" [selectable]="session.can('automation.run')" [(selected)]="selected"
      empty="No scripts yet. Record a test in the browser, or write a Playwright script." /></div>`,
})
export class Scripts {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly selected = signal<string[]>([]);
  readonly filters = [
    { name: 'status', label: 'Status', options: options(['draft', 'approved', 'archived']) },
    { name: 'isTest', label: 'Kind', options: [{ value: 'true', label: 'Tests' }, { value: 'false', label: 'Helpers and data' }] },
  ];
  readonly columns: Column[] = [
    { label: 'File', value: 'path', link: (r) => ['/p', this.pid(), 'scripts', r.id] }, { label: 'Status', value: 'status', tag: true }, { label: 'Tags', value: (r) => r.tags.join(', ') },
    { label: 'Test case', value: (r) => r.testCaseNumber ? `TC-${r.testCaseNumber}` : null }, { label: 'Last result', value: (r) => r.lastStatus ?? 'not_run', tag: true }, { label: 'Changed by', value: 'updatedBy' },
  ];

  async create(): Promise<void> {
    let id = '';
    const framework = await this.api.get<Framework>(`projects/${this.pid()}/automation/framework`).catch(() => null);
    const own = !!framework?.parts;
    if (await this.ui.form({
      title: 'New script', action: 'Create script', form: new FormGroup({ path: control('tests/', Validators.required, Validators.pattern(/^[\w-][\w.-]*(\/[\w-][\w.-]*)*\.(ts|json|csv|feature)$/)) }),
      fields: [{ name: 'path', label: 'File', hint: own ? 'For example tests/login.spec.ts, pages/login.page.ts, locators/login.locators.ts or data/login.csv' : 'For example tests/login.spec.ts. Files ending in .spec.ts are tests.' }],
      submit: async (v) => { id = (await this.api.send<{ id: string }>('POST', `projects/${this.pid()}/automation/scripts`, { path: v['path'], content: own ? starter(v['path']) : /\.spec\.ts$/.test(v['path']) ? TEMPLATE : '' })).id; },
    })) void this.router.navigate(['/p', this.pid(), 'scripts', id]);
  }
  async record(): Promise<void> {
    const id = await startRecording(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'recordings', id]);
  }
  async run(): Promise<void> {
    const id = await startRun(this.api, this.ui, this.pid(), this.selected().length ? this.selected() : undefined);
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
}

@Component({
  selector: 'q-script', imports: [RouterLink, DatePipe, MatButtonModule, CodeEditor], changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'changed() && $event.preventDefault()', '(keydown.control.s)': '$event.preventDefault(); save()' },
  template: `<div class="page">
    @if (data.value()?.engine === 'java') { <a [routerLink]="['/p', pid(), 'api-automation']">API automation</a> } @else { <a [routerLink]="['/p', pid(), 'scripts']">All scripts</a> }
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let s = data.value();
      <div class="head"><div><h1>{{ s.path }}</h1>
          <p class="muted">Version {{ s.version }}, {{ s.updatedAt | date: 'medium' }}{{ s.updatedBy ? ', ' + s.updatedBy : '' }}</p></div>
        <div class="actions">
          @if (session.can('automation.manage')) {
            <button matButton="outlined" (click)="details(s)">Edit details</button>
            @if (s.source !== 'framework') {
            @if (s.status !== 'approved') { <button matButton="outlined" [disabled]="changed()" (click)="setStatus(s, 'approved')">Approve</button> }
            <button matButton="outlined" (click)="setStatus(s, s.status === 'archived' ? 'draft' : 'archived')">{{ s.status === 'archived' ? 'Restore' : 'Archive' }}</button> }
          }
          @if (session.can('automation.run') && s.isTest) { <button matButton="filled" [disabled]="changed() || s.status === 'archived'" (click)="run(s)">Run test</button> }
        </div></div>
      <dl class="facts">
        <div><dt>Status</dt><dd><span class="tag" [class]="tone(s.status)">{{ label(s.status) }}</span></dd></div>
        <div><dt>Tags</dt><dd>{{ s.tags.join(', ') || 'None' }}</dd></div>
        <div><dt>Test case</dt><dd>@if (s.testCaseId) { <a [routerLink]="['/p', pid(), 'test-cases', s.testCaseId]">TC-{{ s.testCaseNumber }} {{ s.testCaseTitle }}</a> } @else { Not linked }</dd></div>
        <div><dt>Last result</dt><dd>{{ s.lastStatus ? label(s.lastStatus) : 'Not run' }}</dd></div>
      </dl>
      @if (s.source === 'framework') { <p class="muted">TestiQ keeps this shared file up to date, so it cannot be changed here. Add your own code in fixtures, pages or components.</p> }
      <section class="panel"><header><h2>{{ old() ? 'Version ' + old()!.version : 'Code' }}</h2>
          <div class="actions">
            @if (old()) { <button matButton (click)="old.set(null)">Back to current</button>
              @if (session.can('automation.manage') && s.source !== 'framework') { <button matButton="tonal" (click)="restore()">Use this version</button> } }
            @else if (session.can('automation.manage') && s.source !== 'framework') { <button matButton="tonal" [disabled]="!changed()" (click)="save()">Save</button> }
          </div></header>
        @if (old(); as o) { <q-code [value]="o.content" [readOnly]="true" label="Earlier version" [path]="s.path" /> }
        @else { <q-code [(value)]="code" [readOnly]="!session.can('automation.manage') || s.source === 'framework'" label="Script" [path]="s.path" /> }
      </section>
      <section class="panel"><header><h2>Versions</h2></header><table class="t"><tbody>
        @for (v of s.versions; track v.version) {
          <tr><td>Version {{ v.version }}</td><td>{{ v.changedAt | date: 'medium' }}</td><td>{{ v.changedBy }}</td>
            <td>@if (v.version !== s.version) { <button matButton (click)="open(v.version)">View</button> } @else { <span class="muted">Current</span> }</td></tr>
        }</tbody></table></section>
    }</div>`,
})
export class ScriptPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  private readonly path = computed(() => `projects/${this.pid()}/automation/scripts/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Script>(params) });
  readonly code = linkedSignal(() => this.data.value()?.content ?? '');
  readonly changed = computed(() => this.data.hasValue() && this.code() !== this.data.value().content);
  readonly old = signal<{ version: number; content: string } | null>(null);

  private patch(change: object, done: string): Promise<boolean> {
    return this.ui.run(() => this.api.send('PATCH', this.path(), { baseVersion: this.data.value()!.version, ...change }), done).then((ok) => { if (ok) this.data.reload(); return ok; });
  }
  async save(): Promise<void> { if (this.changed()) await this.patch({ content: this.code() }, 'Script saved'); }
  async setStatus(s: Script, status: string): Promise<void> { await this.patch({ status }, status === 'approved' ? `${s.path} approved` : status === 'archived' ? 'Script archived' : 'Script restored'); }
  async open(version: number): Promise<void> {
    try { this.old.set({ version, ...await this.api.get<{ content: string }>(`${this.path()}/versions/${version}`) }); } catch (e) { this.ui.toast(errorText(e)); }
  }
  restore(): void { this.code.set(this.old()!.content); this.old.set(null); }

  async details(s: Script): Promise<void> {
    const cases = await this.api.get<Page<{ id: string; number: number; title: string }>>(`projects/${this.pid()}/test-cases`, { pageSize: 100 }).catch(() => ({ items: [] }));
    const known = cases.items.map((c) => ({ value: c.id, label: `TC-${c.number} ${c.title}` }));
    if (s.testCaseId && !known.some((k) => k.value === s.testCaseId)) known.unshift({ value: s.testCaseId, label: `TC-${s.testCaseNumber} ${s.testCaseTitle}` });
    if (await this.ui.form({
      title: 'Script details', action: 'Save changes', text: 'Runs of a linked script appear in the history of its test case.',
      form: new FormGroup({ tags: control(s.tags.join(', ')), testCaseId: control(s.testCaseId ?? '') }),
      fields: [{ name: 'tags', label: 'Tags', hint: 'Separated by commas, e.g. smoke, regression' }, { name: 'testCaseId', label: 'Test case', type: 'select', options: [{ value: '', label: 'Not linked' }, ...known] }],
      submit: (v) => this.api.send('PATCH', this.path(), { baseVersion: s.version, tags: tagList(v['tags']), testCaseId: v['testCaseId'] || null }),
    })) this.data.reload();
  }
  async run(s: Script): Promise<void> {
    if (s.engine === 'java') {
      const started = await startJavaRun(this.api, this.ui, this.pid(), { scriptIds: [s.id] });
      if (started) void this.router.navigate(['/p', this.pid(), 'api-automation', 'runs', started]);
      return;
    }
    const id = await startRun(this.api, this.ui, this.pid(), [s.id]);
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
}
