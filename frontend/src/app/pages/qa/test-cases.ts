import { ChangeDetectionStrategy, Component, computed, inject, input, resource, viewChild } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { RouterLink } from '@angular/router';
import { Api, errorText, options, Session } from '../../core/api';
import { Column, Filter, List } from '../../core/list';
import { control, Ui } from '../../core/ui';

export interface Suite { id: string; name: string; testCaseCount: number }
export const CASE_COLUMNS = (pid: () => string): Column[] => [
  { label: 'Number', value: (r) => `TC-${r.number}` },
  { label: 'Title', value: 'title', link: (r) => ['/p', pid(), 'test-cases', r.id] },
  { label: 'Suite', value: 'suiteName' }, { label: 'Priority', value: 'priority', tag: true },
  { label: 'Status', value: 'status', tag: true }, { label: 'Latest result', value: 'lastResult', tag: true },
  { label: 'Tags', value: (r) => r.tags.join(', ') },
];

@Component({
  selector: 'q-test-cases', imports: [List, MatButtonModule, MatMenuModule, RouterLink], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>Test cases</h1>
      <div class="actions">
        <button matButton [matMenuTriggerFor]="more">Import and export</button>
        <mat-menu #more="matMenu">
          @if (session.can('testcase.manage')) { <button mat-menu-item (click)="import()">Import CSV or Excel</button> }
          <button mat-menu-item (click)="export('xlsx')">Export to Excel</button><button mat-menu-item (click)="export('csv')">Export to CSV</button>
        </mat-menu>
        @if (session.can('testcase.manage')) {
          <button matButton (click)="newSuite()">New suite</button>
          <a matButton="filled" [routerLink]="['/p', pid(), 'test-cases', 'new']">New test case</a>
        }
      </div></div>
    <q-list [path]="path()" [columns]="columns" [filters]="filters()"
      [empty]="session.can('testcase.manage') ? 'No test cases yet. Create one, or import a CSV or Excel file.' : 'No test cases are assigned to you.'" />
  </div>`,
})
export class TestCases {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly path = computed(() => `projects/${this.pid()}/test-cases`);
  readonly list = viewChild.required(List);
  readonly columns = CASE_COLUMNS(() => this.pid());
  readonly suites = resource({ params: () => `projects/${this.pid()}/test-suites`, loader: ({ params }) => this.api.get<Suite[]>(params) });
  readonly filters = computed<Filter[]>(() => [
    { name: 'status', label: 'Status', options: options(['draft', 'approved', 'archived']) },
    { name: 'suiteId', label: 'Suite', options: (this.suites.value() ?? []).map((s) => ({ value: s.id, label: s.name })) },
  ]);

  async newSuite(): Promise<void> {
    if (await this.ui.form({
      title: 'New suite', action: 'Create suite', form: new FormGroup({ name: control('', Validators.required, Validators.maxLength(120)), description: control('') }),
      fields: [{ name: 'name', label: 'Name' }, { name: 'description', label: 'Description', type: 'textarea' }],
      submit: (v) => this.api.send('POST', `projects/${this.pid()}/test-suites`, v),
    })) { this.ui.toast('Suite created'); this.suites.reload(); }
  }
  async export(format: string): Promise<void> {
    const { search, chosen } = this.list();
    try { await this.api.save(`${this.path()}/export`, `test-cases.${format}`, { format, search: search(), ...chosen() }); }
    catch (e) { this.ui.toast(errorText(e)); }
  }
  async import(): Promise<void> {
    if (!await this.ui.confirm('Import test cases', 'Use the same columns as the export: Title, Suite, Preconditions, Test Data, Priority, Severity, Tags, Automation, Step, Expected Result. A row without a title adds a step to the case above. Imported cases start as drafts.', 'Choose file')) return;
    const file = await this.ui.pickFile('.csv,.xlsx');
    if (file && await this.ui.run(() => this.api.upload(`${this.path()}/import`, file), 'Test cases imported')) { this.list().reload(); this.suites.reload(); }
  }
}
