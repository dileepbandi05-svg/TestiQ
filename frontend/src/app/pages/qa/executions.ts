import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { Api, errorText, label, Member, options, Page, roleName, Session, User } from '../../core/api';
import { Column, Filter, List } from '../../core/list';
import { control, Ui } from '../../core/ui';

/** People who can be assigned a run: project members and Admin Testers. */
export async function assignees(api: Api, pid: string): Promise<{ value: string; label: string }[]> {
  const [members, users] = await Promise.all([api.get<Member[]>(`projects/${pid}/members`), api.get<Page<User>>('users', { pageSize: 100 })]);
  const people = new Map(users.items.filter((u) => u.role === 'admin_tester' && u.isActive).map((u) => [u.id, u as { displayName: string; role: string }]));
  for (const m of members) if (m.isActive) people.set(m.userId, m);
  return [...people].map(([value, p]) => ({ value, label: `${p.displayName} (${roleName(p.role)})` })).sort((a, b) => a.label.localeCompare(b.label));
}

export async function assignRuns(api: Api, ui: Ui, pid: string, target: { testPlanId?: string; testCaseIds?: string[] }, count: number): Promise<boolean> {
  let people;
  try { people = await assignees(api, pid); } catch (e) { ui.toast(errorText(e)); return false; }
  return ui.form({
    title: `Assign ${count} ${count === 1 ? 'run' : 'runs'}`, action: 'Assign', form: new FormGroup({ assignedTo: control('') }),
    fields: [{ name: 'assignedTo', label: 'Tester', type: 'select', options: [{ value: '', label: 'Nobody yet' }, ...people] }],
    submit: (v) => api.send('POST', `projects/${pid}/executions`, { ...target, assignedTo: v['assignedTo'] || undefined }),
  });
}

@Component({
  selector: 'q-executions', imports: [List], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Manual testing</h1></div>
    <q-list [path]="'projects/' + pid() + '/executions'" [columns]="columns" [filters]="filters()"
      [empty]="session.can('execution.manage') ? 'No runs yet. Open a test plan and assign its runs.' : 'No tests are assigned to you.'" /></div>`,
})
export class Executions {
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly columns: Column[] = [
    { label: 'Run', value: (r) => `RUN-${r.number}`, link: (r) => ['/p', this.pid(), 'executions', r.id] }, { label: 'Test case', value: 'title' },
    { label: 'Result', value: 'status', tag: true }, { label: 'Kind', value: (r) => label(r.kind) }, { label: 'Plan', value: 'planName' },
    { label: 'Environment', value: 'environmentName' }, { label: 'Assigned to', value: 'assigneeName' },
  ];
  readonly filters = computed<Filter[]>(() => [
    { name: 'status', label: 'Result', options: options(['not_run', 'passed', 'failed', 'blocked', 'skipped', 'retest_required']) },
    ...(this.session.can('execution.manage') ? [{ name: 'assigned', label: 'Assigned to', options: [{ value: 'me', label: 'Me' }] }] : []),
  ]);
}
