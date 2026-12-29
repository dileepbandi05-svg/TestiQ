import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, LEVELS, options, Page, Session, tone } from '../../core/api';
import { control, Ui } from '../../core/ui';
import { askAi } from '../ai/ai';
import type { Suite } from './test-cases';

interface Detail {
  id: string; number: number; title: string; suiteId: string | null; preconditions: string; testData: string; priority: string; severity: string; tags: string[];
  automationStatus: string; status: string; source: string; steps: { action: string; expectedResult: string }[]; requirements: { id: string; number: number; title: string }[];
  history: { id: string; number: number; status: string; kind: string; executedBy: string | null; finishedAt: string | null }[];
}
const step = (action = '', expectedResult = '') => new FormGroup({ action: control(action, Validators.required), expectedResult: control(expectedResult) });

@Component({
  selector: 'q-test-case',
  imports: [ReactiveFormsModule, RouterLink, DatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'test-cases']">All test cases</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (isNew() || data.hasValue()) {
      @let c = data.value();
      <div class="head"><h1>{{ c ? 'TC-' + c.number + ' ' + c.title : 'New test case' }}</h1>
        <div class="actions">
          @if (c && session.can('ai.use')) { <button matButton (click)="writeScript(c.id)">Write script with AI</button> }
          @if (c && editable) {
            @if (c.status !== 'approved') { <button matButton (click)="setStatus('approved')">Approve</button> }
            @if (c.status !== 'archived') { <button matButton (click)="setStatus('archived')">Archive</button> }
          }
          @if (editable) { <button matButton="filled" [disabled]="busy()" (click)="save()">{{ c ? 'Save changes' : 'Create test case' }}</button> }
        </div></div>
      @if (c) { <p class="muted">{{ label(c.status) }}{{ c.source === 'import' ? ', imported' : c.source === 'ai' ? ', suggested by AI' : '' }}. Only approved cases can be planned and run.</p> }
      <form [formGroup]="form" class="page-form">
        <section class="panel"><div class="body fields">
          <mat-form-field appearance="outline" class="wide"><mat-label>Title</mat-label><input matInput formControlName="title"><mat-error>Enter a title</mat-error></mat-form-field>
          <mat-form-field appearance="outline"><mat-label>Suite</mat-label><mat-select formControlName="suiteId"><mat-option [value]="null">None</mat-option>
            @for (s of suites.value(); track s.id) { <mat-option [value]="s.id">{{ s.name }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline"><mat-label>Priority</mat-label><mat-select formControlName="priority">@for (l of levels; track l.value) { <mat-option [value]="l.value">{{ l.label }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline"><mat-label>Severity</mat-label><mat-select formControlName="severity">@for (l of levels; track l.value) { <mat-option [value]="l.value">{{ l.label }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline"><mat-label>Automation</mat-label><mat-select formControlName="automationStatus">@for (l of automation; track l.value) { <mat-option [value]="l.value">{{ l.label }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline" class="wide"><mat-label>Tags</mat-label><input matInput formControlName="tags"><mat-hint>Separate tags with commas</mat-hint></mat-form-field>
          <mat-form-field appearance="outline" class="wide"><mat-label>Preconditions</mat-label><textarea matInput rows="2" formControlName="preconditions"></textarea></mat-form-field>
          <mat-form-field appearance="outline" class="wide"><mat-label>Test data</mat-label><textarea matInput rows="2" formControlName="testData"></textarea><mat-hint>Do not enter real passwords. Store those on the environment.</mat-hint></mat-form-field>
          @if (session.can('requirement.view')) {
            <mat-form-field appearance="outline" class="wide"><mat-label>Requirements</mat-label><mat-select formControlName="requirementIds" multiple>
              @for (r of requirements.value()?.items; track r.id) { <mat-option [value]="r.id">REQ-{{ r.number }} {{ r.title }}</mat-option> }</mat-select></mat-form-field>
          }
        </div></section>
        <section class="panel"><header><h2>Steps</h2>@if (editable) { <button matButton="tonal" type="button" (click)="steps.push(newStep())">Add step</button> }</header>
          <div class="body" formArrayName="steps">
            @for (s of steps.controls; track s; let i = $index) {
              <div class="step" [formGroupName]="i"><span class="muted">{{ i + 1 }}</span>
                <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Action</mat-label><textarea matInput rows="2" formControlName="action"></textarea></mat-form-field>
                <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Expected result</mat-label><textarea matInput rows="2" formControlName="expectedResult"></textarea></mat-form-field>
                @if (editable) { <div>
                  <button matIconButton type="button" [disabled]="i === 0" (click)="move(i)" [attr.aria-label]="'Move step ' + (i + 1) + ' up'"><mat-icon>arrow_upward</mat-icon></button>
                  <button matIconButton type="button" (click)="steps.removeAt(i)" [attr.aria-label]="'Delete step ' + (i + 1)"><mat-icon>delete</mat-icon></button></div> }
              </div>
            } @empty { <p class="muted">No steps. The tester will choose one overall result.</p> }
          </div></section>
      </form>
      @if (c) {
        <section class="panel"><header><h2>Execution history</h2></header>
          @if (c.history.length) {
            <div class="scroll"><table class="t"><thead><tr><th>Run</th><th>Result</th><th>Kind</th><th>Executed by</th><th>Finished</th></tr></thead><tbody>
              @for (h of c.history; track h.id) { <tr><td><a [routerLink]="['/p', pid(), 'executions', h.id]">RUN-{{ h.number }}</a></td><td><span class="tag" [class]="tone(h.status)">{{ label(h.status) }}</span></td>
                <td>{{ label(h.kind) }}</td><td>{{ h.executedBy ?? '–' }}</td><td>{{ h.finishedAt ? (h.finishedAt | date: 'medium') : '–' }}</td></tr> }
            </tbody></table></div>
          } @else { <p class="empty">Never run.</p> }</section>
      }
    }</div>`,
  styles: `
    .page-form { display: grid; gap: 20px; }
    .step { display: grid; grid-template-columns: 20px 1fr 1fr auto; gap: 12px; align-items: center; }
    @media (max-width: 700px) { .step { grid-template-columns: 20px 1fr; } .step > :nth-child(n + 3) { grid-column: 2; } }`,
})
export class TestCasePage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly isNew = computed(() => this.id() === 'new');
  readonly editable = this.session.can('testcase.manage');
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly newStep = () => step();
  readonly levels = LEVELS; readonly automation = options(['manual', 'planned', 'automated']);
  readonly busy = signal(false);
  readonly steps = new FormArray<ReturnType<typeof step>>([]);
  readonly form = new FormGroup({
    title: control('', Validators.required, Validators.maxLength(300)), suiteId: new FormControl<string | null>(null), priority: control('medium'), severity: control('medium'),
    automationStatus: control('manual'), tags: control(''), preconditions: control(''), testData: control(''), requirementIds: new FormControl<string[]>([], { nonNullable: true }), steps: this.steps,
  });
  private readonly base = computed(() => `projects/${this.pid()}`);
  readonly data = resource({ params: () => this.isNew() ? undefined : `${this.base()}/test-cases/${this.id()}`, loader: ({ params }) => this.api.get<Detail>(params) });
  readonly suites = resource({ params: () => `${this.base()}/test-suites`, loader: ({ params }) => this.api.get<Suite[]>(params) });
  readonly requirements = resource({
    params: () => this.session.can('requirement.view') ? `${this.base()}/requirements` : undefined,
    loader: ({ params }) => this.api.get<Page<{ id: string; number: number; title: string }>>(params, { pageSize: 100 }),
  });

  constructor() {
    if (!this.editable) this.form.disable();
    effect(() => {
      const c = this.data.hasValue() ? this.data.value() : undefined;
      if (c) untracked(() => {
        this.steps.clear();
        for (const s of c.steps) this.steps.push(step(s.action, s.expectedResult));
        this.form.patchValue({ ...c, steps: undefined, tags: c.tags.join(', '), requirementIds: c.requirements.map((r) => r.id) });
        if (!this.editable) this.form.disable();
        this.form.markAsPristine();
      });
    });
  }

  move(i: number): void { const s = this.steps.at(i); this.steps.removeAt(i); this.steps.insert(i - 1, s); }

  async save(): Promise<boolean> {
    this.form.markAllAsTouched();
    if (this.form.invalid) { this.ui.toast('Fill in the title and the action of every step'); return false; }
    const v = this.form.getRawValue();
    const body = { ...v, tags: [...new Set(v.tags.split(',').map((t) => t.trim()).filter(Boolean))] };
    this.busy.set(true);
    const path = `${this.base()}/test-cases`;
    const ok = await this.ui.run(async () => {
      if (!this.isNew()) { await this.api.send('PATCH', `${path}/${this.id()}`, body); this.data.reload(); }
      else await this.router.navigate(['/p', this.pid(), 'test-cases', (await this.api.send<{ id: string }>('POST', path, body)).id]);
    }, 'Test case saved');
    this.busy.set(false);
    return ok;
  }
  writeScript(testCaseId: string): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), { task: 'script_generation', testCaseId }); }
  async setStatus(status: string): Promise<void> {
    // Approval must cover what is on the screen.
    if (this.form.dirty && !await this.save()) return;
    if (await this.ui.run(() => this.api.send('PATCH', `${this.base()}/test-cases/${this.id()}`, { status }), `Test case ${status}`)) this.data.reload();
  }
}
