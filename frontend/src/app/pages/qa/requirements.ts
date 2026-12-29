import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource, viewChild } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, LEVELS, options, Session, tone } from '../../core/api';
import { Column, Filter, List } from '../../core/list';
import { control, Field, Ui } from '../../core/ui';
import { askAi } from '../ai/ai';

interface Requirement { id: string; number: number; title: string; description: string; acceptanceCriteria: string; priority: string; status: string; version: number }
interface Detail extends Requirement {
  testCases: { id: string; number: number; title: string; status: string; lastResult: string }[];
  versions: (Omit<Requirement, 'id' | 'number'> & { changedBy: string; changedAt: string })[];
}
const STATUSES = options(['draft', 'approved', 'obsolete']);
const FIELDS: Field[] = [
  { name: 'title', label: 'Title' },
  { name: 'description', label: 'Description', type: 'textarea' },
  { name: 'acceptanceCriteria', label: 'Acceptance criteria', type: 'textarea' },
  { name: 'priority', label: 'Priority', type: 'select', options: LEVELS },
];
const controls = (r?: Requirement) => ({
  title: control(r?.title ?? '', Validators.required, Validators.maxLength(300)), description: control(r?.description ?? ''),
  acceptanceCriteria: control(r?.acceptanceCriteria ?? ''), priority: control(r?.priority ?? 'medium'),
});

@Component({
  selector: 'q-requirements', imports: [List, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>Requirements</h1>
      @if (session.can('requirement.manage')) {
        <div class="actions"><button matButton (click)="import()">Import file</button><button matButton="filled" (click)="create()">New requirement</button></div>
      }</div>
    <q-list [path]="path()" [columns]="columns" [filters]="filters" empty="No requirements yet. Create one, or import a CSV or Excel file." />
  </div>`,
})
export class Requirements {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly path = computed(() => `projects/${this.pid()}/requirements`);
  readonly list = viewChild.required(List);
  readonly columns: Column[] = [
    { label: 'Number', value: (r) => `REQ-${r.number}` },
    { label: 'Title', value: 'title', link: (r) => ['/p', this.pid(), 'requirements', r.id] },
    { label: 'Priority', value: 'priority', tag: true }, { label: 'Status', value: 'status', tag: true },
    { label: 'Test cases', value: (r) => String(r.testCaseCount) }, { label: 'Version', value: 'version' },
  ];
  readonly filters: Filter[] = [{ name: 'status', label: 'Status', options: STATUSES }];

  async create(): Promise<void> {
    let id = '';
    if (await this.ui.form({
      title: 'New requirement', action: 'Create requirement', fields: FIELDS, form: new FormGroup(controls()),
      submit: async (v) => { id = (await this.api.send<{ id: string }>('POST', this.path(), v)).id; },
    })) void this.router.navigate(['/p', this.pid(), 'requirements', id]);
  }
  async import(): Promise<void> {
    if (!await this.ui.confirm('Import requirements', 'The first row must hold the column names: Title, Description, Acceptance Criteria, Priority. Only Title is required.', 'Choose file')) return;
    const file = await this.ui.pickFile('.csv,.xlsx');
    if (file && await this.ui.run(() => this.api.upload(`${this.path()}/import`, file), 'Requirements imported')) this.list().reload();
  }
}

@Component({
  selector: 'q-requirement', imports: [RouterLink, MatButtonModule, DatePipe], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'requirements']">All requirements</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let r = data.value();
      <div class="head"><h1>REQ-{{ r.number }} {{ r.title }}</h1>
        <div class="actions">
          @if (session.can('ai.use')) { <button matButton (click)="ask(r, 'requirement_analysis')">Review with AI</button><button matButton="tonal" (click)="ask(r, 'test_generation')">Generate test cases</button> }
          @if (session.can('requirement.manage')) { <button matButton="outlined" (click)="edit(r)">Edit requirement</button> }</div></div>
      <section class="panel"><div class="body">
        <dl class="facts"><div><dt>Status</dt><dd>{{ label(r.status) }}</dd></div><div><dt>Priority</dt><dd>{{ label(r.priority) }}</dd></div><div><dt>Version</dt><dd>{{ r.version }}</dd></div></dl>
        <div><h2>Description</h2><p class="pre">{{ r.description || 'None' }}</p></div>
        <div><h2>Acceptance criteria</h2><p class="pre">{{ r.acceptanceCriteria || 'None' }}</p></div>
      </div></section>
      <section class="panel"><header><h2>Test cases</h2></header>
        @if (r.testCases.length) {
          <div class="scroll"><table class="t"><thead><tr><th>Number</th><th>Title</th><th>Status</th><th>Latest result</th></tr></thead><tbody>
            @for (c of r.testCases; track c.id) { <tr><td class="num">TC-{{ c.number }}</td><td><a [routerLink]="['/p', pid(), 'test-cases', c.id]">{{ c.title }}</a></td>
              <td>{{ label(c.status) }}</td><td><span class="tag" [class]="tone(c.lastResult)">{{ label(c.lastResult) }}</span></td></tr> }
          </tbody></table></div>
        } @else { <p class="empty">Not covered yet. Link this requirement from a test case.</p> }</section>
      <section class="panel"><header><h2>Version history</h2></header>
        <div class="scroll"><table class="t"><thead><tr><th>Version</th><th>Changed</th><th>Title</th><th>Status</th><th>Acceptance criteria</th></tr></thead><tbody>
          @for (v of r.versions; track v.version) { <tr><td>{{ v.version }}</td><td>{{ v.changedAt | date: 'medium' }}<br><span class="muted">{{ v.changedBy }}</span></td>
            <td>{{ v.title }}</td><td>{{ label(v.status) }}</td><td class="pre">{{ v.acceptanceCriteria }}</td></tr> }
        </tbody></table></div></section>
    }</div>`,
})
export class RequirementPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  readonly data = resource({ params: () => `projects/${this.pid()}/requirements/${this.id()}`, loader: ({ params }) => this.api.get<Detail>(params) });

  async ask(r: Detail, task: string): Promise<void> {
    if (task === 'requirement_analysis') return askAi(this.api, this.ui, this.router, this.pid(), { task, requirementId: r.id });
    let request: Record<string, unknown> | undefined;
    await this.ui.form({
      title: 'Generate test cases', action: 'Generate', text: 'The local AI suggests test cases. You review each one before it is created.',
      form: new FormGroup({ count: control('5'), text: control('', Validators.maxLength(4000)) }),
      fields: [{ name: 'count', label: 'Number of test cases', type: 'select', options: ['3', '5', '8', '12'].map((value) => ({ value, label: value })) }, { name: 'text', label: 'Wishes', type: 'textarea', hint: 'Optional, for example: focus on wrong input' }],
      submit: async (v) => { request = { count: Number(v['count']), text: v['text'] || undefined }; },
    });
    if (request) await askAi(this.api, this.ui, this.router, this.pid(), { task, requirementId: r.id, ...request });
  }
  async edit(r: Detail): Promise<void> {
    if (await this.ui.form({
      title: 'Edit requirement', text: 'Saving creates a new version.', action: 'Save changes',
      fields: [...FIELDS, { name: 'status', label: 'Status', type: 'select', options: STATUSES }],
      form: new FormGroup({ ...controls(r), status: control(r.status) }),
      submit: (v) => this.api.send('PATCH', `projects/${this.pid()}/requirements/${r.id}`, v),
    })) this.data.reload();
  }
}
