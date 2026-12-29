import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatTabsModule } from '@angular/material/tabs';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, options, Session, tone } from '../../core/api';
import { Column, List } from '../../core/list';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { askAi } from '../ai/ai';
import { jobLink, KINDS } from '../auto/jobs';
import { type Endpoint, frameworkForm, importOpenApi, newJavaFile, type Overview, scenarioRequest, startJavaRun, type Wanted } from './java';

const SOURCES: Record<string, string> = { openapi: 'OpenAPI', code: 'Test code', calls: 'Seen in runs only' };

@Component({
  selector: 'q-api-automation', imports: [List, DatePipe, RouterLink, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatTabsModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>API automation</h1>
      @if (data.value()?.framework) { <div class="actions">
        @if (session.can('automation.manage')) { <button matButton="outlined" (click)="import()">Import OpenAPI</button><button matButton="outlined" (click)="create()">New file</button> }
        @if (session.can('ai.use')) { <button matButton="outlined" (click)="ask()">Ask AI for scenarios</button> }
        @if (session.can('automation.run')) { <button matButton="filled" (click)="run()">Run tests</button> }</div> }</div>
    <p class="muted">Tests in Java with Rest Assured, TestNG and Maven. They send real requests.</p>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let d = data.value();
      @if (!d.framework) {
        <section class="panel"><p class="empty">This project has no API framework yet. It brings endpoint and service classes, payloads, JSON and CSV data, keywords, schema checks and reports.
          @if (session.can('automation.manage')) { <br><button matButton="filled" (click)="choose()">Set up the framework</button> }</p></section>
      } @else {
        @if (d.outdated && session.can('automation.manage')) { <section class="panel"><div class="body"><p>TestiQ has a newer version of its framework files.</p><div class="actions"><button matButton="filled" (click)="update()">Update them</button></div></div></section> }
        <mat-tab-group animationDuration="0" mat-stretch-tabs="false">
          <mat-tab label="Overview">
            <section class="panel"><header><h2>Coverage of the last 90 days</h2></header><div class="body"><dl class="facts">
              <div><dt>Endpoints that a test called</dt><dd>{{ d.coverage.called }} of {{ d.coverage.endpoints }}{{ share(d.coverage.called, d.coverage.endpoints) }}</dd></div>
              <div><dt>Documented answers that a test saw</dt><dd>{{ d.coverage.seenStatuses }} of {{ d.coverage.statuses }}{{ share(d.coverage.seenStatuses, d.coverage.statuses) }}</dd></div>
              <div><dt>Tests</dt><dd>{{ approved() }} approved, {{ d.tests.length - approved() }} drafts</dd></div>
              <div><dt>Failing now</dt><dd>{{ d.failing.length }}</dd></div></dl></div></section>
            <section class="panel"><header><h2>What to do next</h2></header>
              @for (a of d.advice; track a.kind) { <details><summary>{{ a.text }}</summary><div class="body">@if (a.endpoints.length) { <ul>@for (e of a.endpoints; track e) { <li><code>{{ e }}</code></li> }</ul> }
                @if (a.scriptIds.length && session.can('automation.run')) { <div class="actions"><button matButton="tonal" (click)="run({ scriptIds: a.scriptIds })">Run {{ a.scriptIds.length === 1 ? 'this class' : 'these ' + a.scriptIds.length + ' classes' }}</button></div> }</div></details> }
              @empty { <p class="empty">{{ d.endpoints.length ? 'Nothing stands out. Every documented endpoint was called and nothing fails.' : 'Import the OpenAPI document of the application to see what is not tested.' }}</p> }</section>
            <section class="panel"><header><h2>Failing tests</h2></header>
              @if (d.failing.length) { <div class="scroll"><table class="t"><thead><tr><th>Test</th><th>Reason</th><th>Run</th><th>Defects</th></tr></thead><tbody>
                @for (f of d.failing; track f.resultId) { <tr><td>@if (f.fileId) { <a [routerLink]="['/p', pid(), 'scripts', f.fileId]">{{ f.title }}</a> } @else { {{ f.title }} }</td><td class="wrap">{{ f.message.slice(0, 200) }}</td>
                  <td><a [routerLink]="['/p', pid(), 'api-automation', 'runs', f.jobId]">JOB-{{ f.jobNumber }}</a></td>
                  <td>@for (x of f.defects; track x.id) { <a [routerLink]="['/p', pid(), 'defects', x.id]">DEF-{{ x.number }}</a> {{ label(x.status) }} } @empty { <span class="muted">None. Report one from the run.</span> }</td></tr> }</tbody></table></div> }
              @else { <p class="empty">No test failed at its last run.</p> }</section>
          </mat-tab>

          <mat-tab [label]="'Endpoints (' + d.endpoints.length + ')'">
            <section class="panel"><header><mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search endpoints</mat-label><input matInput type="search" [value]="search()" (input)="search.set($any($event.target).value)"></mat-form-field>
                @if (session.can('automation.manage')) { <button matButton="filled" [disabled]="!chosen().length" (click)="generate()">Generate tests{{ chosen().length ? ' for ' + chosen().length : '' }}</button> }</header>
              <div class="scroll"><table class="t"><thead><tr><th></th><th>Endpoint</th><th>Area</th><th>Known from</th><th>Answers seen</th><th>Not seen</th><th class="num">Calls</th><th class="num">Average</th><th class="num">95% under</th><th>Last answer</th></tr></thead><tbody>
                @for (e of shown(); track e.method + e.path) {
                  <tr><td>@if (e.id; as id) { <mat-checkbox [checked]="chosen().includes(id)" (change)="toggle(id)" [aria-label]="'Select ' + e.method + ' ' + e.path" /> }</td>
                    <td class="wrap ep">@if (e.id) { <a [routerLink]="['/p', pid(), 'api-automation', 'endpoints', e.id]"><b>{{ e.method }}</b> {{ e.path }}</a> } @else { <b>{{ e.method }}</b> {{ e.path }} }</td>
                    <td>{{ e.area }}</td><td>{{ sources[e.source] }}</td><td>{{ seen(e) }}</td><td>{{ unseen(e) }}</td><td class="num">{{ e.calls || '' }}</td><td class="num">{{ e.averageMs === null ? '' : e.averageMs + ' ms' }}</td><td class="num">{{ e.p95Ms === null ? '' : e.p95Ms + ' ms' }}</td>
                    <td>@if (e.lastStatus) { {{ e.lastStatus }}, {{ e.lastAt | date: 'mediumDate' }} } @else { <span class="tag">Not tested</span> }</td></tr>
                } @empty { <tr><td colspan="10" class="empty">{{ d.endpoints.length ? 'No endpoint fits this search.' : 'No endpoint is known yet. Import the OpenAPI document of the application.' }}</td></tr> }</tbody></table></div></section>
          </mat-tab>

          <mat-tab label="Suites and tests">
            <section class="panel"><header><h2>Suites</h2></header><table class="t"><thead><tr><th>Suite</th><th>Approved tests</th><th></th></tr></thead><tbody>
              @for (s of d.suites; track s.name + s.fileId) { <tr><td>@if (s.fileId) { <a [routerLink]="['/p', pid(), 'scripts', s.fileId]">{{ s.name }}</a> } @else { {{ label(s.name) }} }</td><td>{{ s.tests ?? 'As its file says' }}</td>
                <td>@if (session.can('automation.run')) { <button matButton [disabled]="s.tests === 0" (click)="run(s.fileId ? { suiteFileId: s.fileId } : { suite: s.name })">Run<span class="cdk-visually-hidden"> {{ s.name }}</span></button> }</td></tr> }</tbody></table></section>
            <section class="panel"><header><h2>Tests</h2></header><div class="scroll"><table class="t"><thead><tr><th>Test</th><th>Class</th><th>Suites</th><th>Status</th></tr></thead><tbody>
              @for (t of d.tests; track t.path + t.title) { <tr><td>{{ t.title }}</td><td><a [routerLink]="['/p', pid(), 'scripts', t.fileId]">{{ t.className }}</a></td><td>{{ t.groups.join(', ') }}</td><td><span class="tag" [class]="tone(t.status)">{{ label(t.status) }}</span></td></tr> }
              @empty { <tr><td colspan="4" class="empty">No tests yet.</td></tr> }</tbody></table></div></section>
            <section class="panel"><header><h2>Missing checks and conventions</h2></header>
              @if (d.problems.length) { <div class="scroll"><table class="t"><tbody>@for (p of d.problems; track $index) { <tr><td><span class="tag" [class.bad]="p.kind === 'assertion'">{{ p.kind === 'assertion' ? 'Missing check' : 'Convention' }}</span></td>
                <td><a [routerLink]="['/p', pid(), 'scripts', p.fileId]">{{ short(p.path) }}</a>, line {{ p.line }}</td><td class="wrap">{{ p.message }}</td></tr> }</tbody></table></div> } @else { <p class="empty">Every test checks its answers, and all files follow the framework.</p> }</section>
            <h2>Files</h2>
            <q-list #files [path]="'projects/' + pid() + '/automation/scripts?engine=java'" [columns]="fileColumns" [filters]="fileFilters" empty="No files yet." />
          </mat-tab>

          <mat-tab label="Runs">
            <ng-template matTabContent><q-list #runs [path]="'projects/' + pid() + '/jobs?area=java'" [columns]="runColumns" [filters]="runFilters" empty="Nothing has run yet. Approve a test class, then run it." /></ng-template>
          </mat-tab>

          <mat-tab label="Framework">
            <section class="panel"><header><h2>Framework</h2>@if (session.can('automation.manage')) { <button matButton="tonal" (click)="choose()">Change</button> }</header><div class="body"><dl class="facts">
              <div><dt>Runs with</dt><dd>Rest Assured, TestNG, Maven, Java 17</dd></div><div><dt>Cucumber feature files</dt><dd>{{ d.framework.cucumber ? 'Yes' : 'No' }}</dd></div><div><dt>Test classes at the same time</dt><dd>{{ d.framework.threads }}</dd></div><div><dt>Report</dt><dd>Allure, kept with every run</dd></div></dl></div></section>
            <section class="panel"><header><h2>What tests can reuse</h2></header><table class="t"><tbody>
              @for (s of d.parts.services; track s.path) { <tr><td>Service</td><td><a [routerLink]="['/p', pid(), 'scripts', s.fileId]">{{ s.name }}</a></td></tr> }
              @for (m of d.parts.models; track m.path) { <tr><td>Model</td><td><a [routerLink]="['/p', pid(), 'scripts', m.fileId]">{{ m.name }}</a></td></tr> }
              @for (k of d.parts.keywords; track k) { <tr><td>Keyword</td><td>{{ k }}</td></tr> }
              @for (x of d.parts.data; track x.path) { <tr><td>Data</td><td><a [routerLink]="['/p', pid(), 'scripts', x.fileId]">{{ short(x.path) }}</a>, {{ x.rows }} rows</td></tr> }</tbody></table></section>
            <section class="panel"><header><h2>Workers</h2></header>@for (w of workers.value(); track w.id) { <p class="body">{{ w.id }}, Java {{ w.capabilities.java }}, last seen {{ w.lastSeenAt | date: 'mediumTime' }}</p> }
              @empty { <p class="empty">{{ workers.isLoading() ? 'Loading' : 'No Java worker is running. Runs wait until one starts.' }}</p> }</section>
          </mat-tab>
        </mat-tab-group>
      }
    }</div>`,
  styles: `.page { grid-template-columns: minmax(0, 1fr); } mat-tab-group { margin-top: 4px; } .wrap { overflow-wrap: anywhere; } .ep { min-width: 230px; } summary { padding: 12px 18px; cursor: pointer; } details { border-bottom: 1px solid var(--q-line); } details:last-child { border-bottom: 0; } ul { margin: 0; padding-left: 20px; }
    :host ::ng-deep .mat-mdc-tab-body-content { height: auto; box-sizing: border-box; padding: 16px 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }`,
})
export class ApiAutomation {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly runs = viewChild<List>('runs');
  private readonly files = viewChild<List>('files');
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly sources = SOURCES;
  readonly data = resource({ params: () => `projects/${this.pid()}/api-automation`, loader: ({ params }) => this.api.get<Overview>(params) });
  readonly workers = resource({ params: () => this.pid(), loader: async ({ params }) => (await this.api.get<{ id: string; kind: string; capabilities: { java: string }; lastSeenAt: string }[]>(`projects/${params}/jobs/workers`)).filter((w) => w.kind === 'java') });
  readonly search = signal('');
  readonly chosen = signal<string[]>([]);
  readonly approved = computed(() => this.data.value()?.tests.filter((t) => t.status === 'approved').length ?? 0);
  readonly shown = computed(() => { const text = this.search().trim().toLowerCase(); return (this.data.value()?.endpoints ?? []).filter((e) => !text || `${e.method} ${e.path} ${e.area} ${e.name}`.toLowerCase().includes(text)); });
  private readonly date = new DatePipe('en');
  readonly fileFilters = [{ name: 'status', label: 'Status', options: options(['draft', 'approved', 'archived']) }, { name: 'isTest', label: 'Kind', options: [{ value: 'true', label: 'Tests' }, { value: 'false', label: 'Helpers and data' }] }];
  readonly fileColumns: Column[] = [{ label: 'File', value: (r) => this.short(r.path), link: (r) => ['/p', this.pid(), 'scripts', r.id] }, { label: 'Status', value: 'status', tag: true }, { label: 'Last result', value: (r) => r.isTest ? r.lastStatus ?? 'not_run' : null, tag: true }, { label: 'Test case', value: (r) => r.testCaseNumber ? `TC-${r.testCaseNumber}` : null }, { label: 'Changed by', value: 'updatedBy' }];
  readonly runFilters = [{ name: 'status', label: 'Status', options: options(['queued', 'running', 'passed', 'failed', 'cancelled', 'error']) }, { name: 'kind', label: 'Kind of test', options: KINDS }];
  readonly runColumns: Column[] = [
    { label: 'Number', value: (r) => `JOB-${r.number}`, link: (r) => jobLink(this.pid(), r) }, { label: 'Title', value: 'title' }, { label: 'Status', value: 'status', tag: true }, { label: 'Passed', value: (r) => r.total ? `${r.passed} of ${r.total}` : null },
    { label: 'Environment', value: 'environmentName' }, { label: 'Started by', value: 'createdBy' }, { label: 'Requested', value: (r) => this.date.transform(r.createdAt, 'medium') }];

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: (j: { status: string }) => { this.runs()?.reload(); if (['passed', 'failed'].includes(j.status)) this.data.reload(); } })));
  }
  share(part: number, all: number): string { return all ? ` (${Math.round(100 * part / all)}%)` : ''; }
  short(path: string): string { return path.replace(/^api\/(?:src\/test\/(?:java|resources)\/)?/, ''); }
  seen(e: Endpoint): string { return e.seen.map((s) => `${s.status} (${s.count})`).join(', '); }
  unseen(e: Endpoint): string { return e.documented.filter((s) => !e.seen.some((x) => x.status === s)).join(', '); }
  toggle(id: string): void { this.chosen.update((c) => c.includes(id) ? c.filter((x) => x !== id) : [...c, id]); }

  async choose(): Promise<void> { if (await frameworkForm(this.api, this.ui, this.pid(), this.data.value()!.framework)) this.reload(); }
  async update(): Promise<void> { if (await this.ui.run(() => this.api.send('PUT', `projects/${this.pid()}/api-automation`, this.data.value()!.framework), 'Framework files updated')) this.reload(); }
  async import(): Promise<void> { const said = await importOpenApi(this.api, this.ui, this.pid()); if (said) { this.ui.toast(said); this.reload(); } }
  async create(): Promise<void> { const id = await newJavaFile(this.api, this.ui, this.pid(), this.data.value()!.framework!.cucumber); if (id) void this.router.navigate(['/p', this.pid(), 'scripts', id]); }
  async ask(): Promise<void> { const request = await scenarioRequest(this.api, this.ui, this.pid()); if (request) await askAi(this.api, this.ui, this.router, this.pid(), request); }
  async run(wanted?: Wanted): Promise<void> { const id = await startJavaRun(this.api, this.ui, this.pid(), wanted); if (id) void this.router.navigate(['/p', this.pid(), 'api-automation', 'runs', id]); }
  async generate(): Promise<void> {
    let made: { created: unknown[]; kept: string[]; notes: string[] } | undefined;
    if (!(await this.ui.run(async () => { made = await this.api.send('POST', `projects/${this.pid()}/api-automation/generate`, { endpointIds: this.chosen() }); }, 'Draft files created')) || !made) return;
    this.chosen.set([]);
    this.reload();
    const said = [`${made.created.length} draft files were created. Review the test classes and approve them, then run them.`, ...(made.kept.length ? [`${made.kept.length} files existed already and stayed as they are.`] : []), ...made.notes.slice(0, 12)];
    await this.ui.confirm('Tests generated', said.join('\n\n'), 'Close');
  }
  private reload(): void { this.data.reload(); this.files()?.reload(); }
}
