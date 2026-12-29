import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, LEVELS, options, Session, tone } from '../../core/api';
import { EvidencePanel } from '../../core/evidence';
import { Column, Filter, List } from '../../core/list';
import { control, Field, Ui } from '../../core/ui';
import { askAi } from '../ai/ai';
import { type Job, jobLink } from '../auto/jobs';
import { assignees } from './executions';

interface Defect {
  id: string; number: number; title: string; description: string; stepsToReproduce: string; expectedResult: string; actualResult: string; environmentName: string | null; browserDevice: string;
  severity: string; priority: string; status: string; resolution: string; reportedBy: string; assignedTo: string | null; assigneeName: string | null; consoleLog: string; networkLog: string; stackTrace: string;
  createdAt: string; comments: { id: string; author: string; body: string; createdAt: string }[]; executions: { id: string; number: number; title: string; status: string; relation: string }[]; nextStatuses: string[]; automation: { jobId: string; jobNumber: number; jobType: string; title: string } | null;
}
const FIELDS: Field[] = [
  { name: 'title', label: 'Title' }, { name: 'severity', label: 'Severity', type: 'select', options: LEVELS }, { name: 'priority', label: 'Priority', type: 'select', options: LEVELS },
  { name: 'description', label: 'Description', type: 'textarea' }, { name: 'stepsToReproduce', label: 'Steps to reproduce', type: 'textarea' },
  { name: 'expectedResult', label: 'Expected result', type: 'textarea' }, { name: 'actualResult', label: 'Actual result', type: 'textarea' }, { name: 'browserDevice', label: 'Browser or device' },
  { name: 'consoleLog', label: 'Console log', type: 'textarea' }, { name: 'networkLog', label: 'Network log', type: 'textarea' }, { name: 'stackTrace', label: 'Stack trace', type: 'textarea' },
];
const defectControls = (d: Partial<Record<string, any>>) => new FormGroup(Object.fromEntries(FIELDS.map((f) => [f.name,
  f.name === 'title' ? control(d['title'] ?? '', Validators.required, Validators.maxLength(300)) : control(d[f.name] ?? (f.options ? 'medium' : ''))])));

/** Returns the id of the new defect, or null when cancelled. */
export async function defectForm(api: Api, ui: Ui, pid: string, initial: Record<string, string> = {}): Promise<string | null> {
  let id = '';
  const saved = await ui.form({
    title: 'Report defect', action: 'Submit defect', fields: FIELDS, form: defectControls(initial),
    submit: async (v) => { id = (await api.send<{ id: string }>('POST', `projects/${pid}/defects`, { ...v, executionId: initial['executionId'], automationResultId: initial['automationResultId'] })).id; },
  });
  return saved ? id : null;
}

@Component({
  selector: 'q-defects', imports: [List, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Defects</h1><button matButton="filled" (click)="create()">Report defect</button></div>
    <q-list [path]="'projects/' + pid() + '/defects'" [columns]="columns" [filters]="filters" empty="No defects reported." /></div>`,
})
export class Defects {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly pid = input.required<string>();
  readonly columns: Column[] = [
    { label: 'Number', value: (r) => `DEF-${r.number}` }, { label: 'Title', value: 'title', link: (r) => ['/p', this.pid(), 'defects', r.id] }, { label: 'Severity', value: 'severity', tag: true },
    { label: 'Status', value: 'status', tag: true }, { label: 'Assigned to', value: 'assigneeName' }, { label: 'Reported by', value: 'reportedBy' },
  ];
  readonly filters: Filter[] = [
    { name: 'status', label: 'Status', options: options(['open', 'in_progress', 'resolved', 'retest', 'closed', 'reopened', 'rejected']) }, { name: 'severity', label: 'Severity', options: LEVELS }];
  async create(): Promise<void> {
    const id = await defectForm(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'defects', id]);
  }
}

@Component({
  selector: 'q-defect', imports: [RouterLink, DatePipe, MatButtonModule, EvidencePanel], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'defects']">All defects</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let d = data.value();
      <div class="head"><h1>DEF-{{ d.number }} {{ d.title }}</h1>
        @if (session.can('defect.manage')) { <div class="actions">
          @if (session.can('ai.use')) { <button matButton (click)="review(d)">Review with AI</button> }
          <button matButton (click)="edit(d)">Edit</button><button matButton (click)="assign(d)">Assign</button>
          <button matButton="outlined" (click)="move(d)">Change status</button>
          @if (d.status === 'resolved') { <button matButton="filled" (click)="retest(d)">Request retest</button> }
        </div> }</div>
      <section class="panel"><div class="body">
        <dl class="facts">
          <div><dt>Status</dt><dd><span class="tag" [class]="tone(d.status)">{{ label(d.status) }}</span></dd></div><div><dt>Severity</dt><dd>{{ label(d.severity) }}</dd></div><div><dt>Priority</dt><dd>{{ label(d.priority) }}</dd></div>
          <div><dt>Environment</dt><dd>{{ d.environmentName ?? 'None' }}</dd></div><div><dt>Browser or device</dt><dd>{{ d.browserDevice || 'Not given' }}</dd></div>
          <div><dt>Assigned to</dt><dd>{{ d.assigneeName ?? 'Nobody' }}</dd></div><div><dt>Reported</dt><dd>{{ d.createdAt | date: 'medium' }}, {{ d.reportedBy }}</dd></div>
        </dl>
        @for (s of sections(d); track s.label) { <div><h2>{{ s.label }}</h2>@if (s.log) { <pre>{{ s.text }}</pre> } @else { <p class="pre">{{ s.text }}</p> }</div> }
      </div></section>
      @if (d.automation; as a) { <section class="panel"><header><h2>Found by automation</h2></header><div class="body"><a [routerLink]="run(a)">JOB-{{ a.jobNumber }}</a> {{ a.title }}</div></section> }
      @if (d.executions.length) {
        <section class="panel"><header><h2>Test runs</h2></header><table class="t"><tbody>
          @for (e of d.executions; track e.id) { <tr><td><a [routerLink]="['/p', pid(), 'executions', e.id]">RUN-{{ e.number }} {{ e.title }}</a></td><td>{{ e.relation === 'found_by' ? 'Found the defect' : 'Retest' }}</td>
            <td><span class="tag" [class]="tone(e.status)">{{ label(e.status) }}</span></td></tr> }
        </tbody></table></section>
      }
      <q-evidence [projectId]="pid()" [defectId]="d.id" />
      <section class="panel"><header><h2>Comments</h2><button matButton="tonal" (click)="comment()">Add comment</button></header>
        @if (d.comments.length) { <div class="body">@for (c of d.comments; track c.id) { <div><b>{{ c.author }}</b> <span class="muted">{{ c.createdAt | date: 'medium' }}</span><p class="pre">{{ c.body }}</p></div> }</div> }
        @else { <p class="empty">No comments.</p> }</section>
    }</div>`,
  styles: 'pre { overflow: auto; max-height: 320px; margin: 4px 0 0; padding: 12px; background: var(--q-page); border-radius: 6px; font-size: 12.5px; }',
})
export class DefectPage {
  run(a: NonNullable<Defect['automation']>): string[] { return jobLink(this.pid(), { id: a.jobId, type: a.jobType as Job['type'] }); }
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  private readonly path = computed(() => `projects/${this.pid()}/defects/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Defect>(params) });

  sections(d: Defect): { label: string; text: string; log?: boolean }[] {
    return [{ label: 'Description', text: d.description }, { label: 'Steps to reproduce', text: d.stepsToReproduce }, { label: 'Expected result', text: d.expectedResult }, { label: 'Actual result', text: d.actualResult },
      { label: 'Resolution', text: d.resolution }, { label: 'Console log', text: d.consoleLog, log: true }, { label: 'Network log', text: d.networkLog, log: true }, { label: 'Stack trace', text: d.stackTrace, log: true }].filter((s) => s.text);
  }
  review(d: Defect): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), { task: 'defect_triage', defectId: d.id }); }
  async edit(d: Defect): Promise<void> {
    if (await this.ui.form({ title: 'Edit defect', action: 'Save changes', fields: FIELDS, form: defectControls(d), submit: (v) => this.api.send('PATCH', this.path(), v) })) this.data.reload();
  }
  async assign(d: Defect): Promise<void> {
    if (await this.pickPerson('Assign defect', 'Assign', d.assignedTo, (id) => this.api.send('PATCH', this.path(), { assignedTo: id }))) this.data.reload();
  }
  async retest(_: Defect): Promise<void> {
    if (await this.pickPerson('Request retest', 'Request retest', null, (id) => this.api.send('POST', `${this.path()}/retest`, id ? { assignedTo: id } : {}), 'The same tester as before',
      'The test that found this defect is run again. A pass closes the defect and a failure reopens it.')) this.data.reload();
  }
  async move(d: Defect): Promise<void> {
    if (await this.ui.form({
      title: 'Change status', action: 'Change status', form: new FormGroup({ status: control(d.nextStatuses[0]!, Validators.required), resolution: control(d.resolution) }),
      fields: [{ name: 'status', label: 'New status', type: 'select', options: options(d.nextStatuses) }, { name: 'resolution', label: 'Resolution', type: 'textarea', hint: 'Required to resolve or reject a defect.' }],
      submit: (v) => this.api.send('PATCH', this.path(), v),
    })) this.data.reload();
  }
  async comment(): Promise<void> {
    if (await this.ui.form({ title: 'Add comment', action: 'Add comment', form: new FormGroup({ body: control('', Validators.required) }), fields: [{ name: 'body', label: 'Comment', type: 'textarea' }],
      submit: (v) => this.api.send('POST', `${this.path()}/comments`, v) })) this.data.reload();
  }
  private async pickPerson(title: string, action: string, current: string | null, submit: (id: string | null) => Promise<unknown>, none = 'Nobody', text?: string): Promise<boolean> {
    let people;
    try { people = await assignees(this.api, this.pid()); } catch (e) { this.ui.toast(errorText(e)); return false; }
    return this.ui.form({ title, text, action, form: new FormGroup({ person: control(current ?? '') }), fields: [{ name: 'person', label: 'Person', type: 'select', options: [{ value: '', label: none }, ...people] }],
      submit: (v) => submit(v['person'] || null) });
  }
}
