import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, Environment, errorText, label, options } from '../../core/api';
import { Column, List } from '../../core/list';
import { control, Field, Ui } from '../../core/ui';
import { assignRuns } from './executions';
import { CASE_COLUMNS } from './test-cases';

const KINDS = options(['smoke', 'sanity', 'regression', 'functional', 'negative', 'release']);
interface Plan { id: string; number: number; name: string; description: string; kind: string; status: string; environmentId: string | null; environmentName: string | null; testCaseCount: number; testCases: { id: string }[] }

async function planForm(api: Api, ui: Ui, pid: string, plan: Plan | null, submit: (v: Record<string, unknown>) => Promise<unknown>): Promise<boolean> {
  let environments: Environment[];
  try { environments = await api.get<Environment[]>(`projects/${pid}/environments`); } catch (e) { ui.toast(errorText(e)); return false; }
  const fields: Field[] = [
    { name: 'name', label: 'Name' }, { name: 'kind', label: 'Kind', type: 'select', options: KINDS },
    { name: 'environmentId', label: 'Environment', type: 'select', options: [{ value: '', label: 'None' }, ...environments.map((e) => ({ value: e.id, label: e.name }))] },
    { name: 'description', label: 'Description', type: 'textarea' },
  ];
  const form = new FormGroup({ name: control(plan?.name ?? '', Validators.required, Validators.maxLength(200)), kind: control(plan?.kind ?? 'smoke'), environmentId: control(plan?.environmentId ?? ''), description: control(plan?.description ?? ''),
    ...(plan ? { status: control(plan.status) } : {}) });
  if (plan) fields.push({ name: 'status', label: 'Status', type: 'select', options: options(['draft', 'active', 'completed']) });
  return ui.form({ title: plan ? 'Edit plan' : 'New plan', action: plan ? 'Save changes' : 'Create plan', fields, form, submit: (v) => submit({ ...v, environmentId: v['environmentId'] || null }) });
}

@Component({
  selector: 'q-plans', imports: [List, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Test plans</h1><button matButton="filled" (click)="create()">New plan</button></div>
    <q-list [path]="'projects/' + pid() + '/test-plans'" [columns]="columns" empty="No plans yet. A plan groups approved test cases that are run together." /></div>`,
})
export class Plans {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly pid = input.required<string>();
  readonly columns: Column[] = [
    { label: 'Number', value: (r) => `PLAN-${r.number}` }, { label: 'Name', value: 'name', link: (r) => ['/p', this.pid(), 'test-plans', r.id] },
    { label: 'Kind', value: (r) => label(r.kind) }, { label: 'Status', value: 'status', tag: true }, { label: 'Environment', value: 'environmentName' }, { label: 'Test cases', value: (r) => String(r.testCaseCount) },
  ];
  async create(): Promise<void> {
    let id = '';
    if (await planForm(this.api, this.ui, this.pid(), null, async (v) => { id = (await this.api.send<{ id: string }>('POST', `projects/${this.pid()}/test-plans`, v)).id; }))
      void this.router.navigate(['/p', this.pid(), 'test-plans', id]);
  }
}

@Component({
  selector: 'q-plan', imports: [List, RouterLink, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'test-plans']">All plans</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let p = data.value();
      <div class="head"><div><h1>PLAN-{{ p.number }} {{ p.name }}</h1><p class="muted">{{ label(p.kind) }}, {{ label(p.status).toLowerCase() }}, environment: {{ p.environmentName ?? 'none' }}</p></div>
        <div class="actions"><button matButton="outlined" (click)="edit(p)">Edit plan</button>
          <button matButton="filled" [disabled]="changed() || !p.testCaseCount || p.status === 'completed'" (click)="run(p)">Assign runs</button></div></div>
      @if (p.description) { <p class="pre">{{ p.description }}</p> }
      <div class="head"><h2>Test cases ({{ selected().length }} selected)</h2>
        <button matButton="tonal" [disabled]="!changed()" (click)="saveCases()">Save selection</button></div>
      <q-list [path]="'projects/' + pid() + '/test-cases'" [columns]="columns" [filters]="filters" [selectable]="true" [(selected)]="selected" empty="This project has no approved test cases yet." />
    }</div>`,
})
export class PlanPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label;
  readonly columns = CASE_COLUMNS(() => this.pid());
  readonly filters = [{ name: 'status', label: 'Status', options: options(['approved']), initial: 'approved' }];
  readonly selected = signal<string[]>([]);
  private readonly path = computed(() => `projects/${this.pid()}/test-plans/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Plan>(params) });
  readonly changed = computed(() => {
    const saved = this.data.hasValue() ? this.data.value().testCases.map((c) => c.id) : [];
    return saved.length !== this.selected().length || saved.some((id) => !this.selected().includes(id));
  });
  constructor() { effect(() => { if (this.data.hasValue()) this.selected.set(this.data.value().testCases.map((c) => c.id)); }); }

  async edit(p: Plan): Promise<void> { if (await planForm(this.api, this.ui, this.pid(), p, (v) => this.api.send('PATCH', this.path(), v))) this.data.reload(); }
  async saveCases(): Promise<void> { if (await this.ui.run(() => this.api.send('PATCH', this.path(), { testCaseIds: this.selected() }), 'Selection saved')) this.data.reload(); }
  async run(p: Plan): Promise<void> {
    if (await assignRuns(this.api, this.ui, this.pid(), { testPlanId: p.id }, p.testCaseCount)) void this.router.navigate(['/p', this.pid(), 'executions']);
  }
}
