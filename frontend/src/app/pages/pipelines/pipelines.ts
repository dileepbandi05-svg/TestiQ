import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, input, viewChildren } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { Api, errorText, Notice, options, Page, Session } from '../../core/api';
import { Column, List } from '../../core/list';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';
import { SUITES } from '../java/java';
import { choices, type Configuration, environments } from '../auto/jobs';
import type { Repository } from '../git/git';

export type Step = { type: 'browser'; tag?: string } | { type: 'java'; suite?: string } | { type: 'collection'; collectionId: string } | { type: 'security'; scan: 'web' | 'repository' };
export const SECURITY = { web: 'Security: look at the website', repository: 'Security: scan the repository' };
export interface Pipeline {
  id: string; name: string; environmentId: string | null; environmentName: string | null; production: boolean; configurationId: string | null; steps: Step[]; minPassRate: number; blockOnCritical: boolean;
  repositoryId: string | null; repository: string | null; onCommit: boolean; onPullRequest: boolean; reportStatus: boolean; hasToken: boolean; updatedBy: string | null; updatedAt: string; lastRunId: string | null; lastStatus: string | null;
}
export const TRIGGERS: Record<string, string> = { person: 'By hand', ci: 'CI system', commit: 'New commit', pull_request: 'Pull request', schedule: 'Schedule' };
export const KIND_NAMES: Record<string, string> = { api: 'API', database: 'Database', performance: 'Performance', visual: 'Visual', android: 'Android' };
export const runColumns = (pid: () => string, withName: boolean): Column[] => {
  const date = new DatePipe('en');
  return [
    { label: 'Number', value: (r) => `RUN-${r.number}`, link: (r) => ['/p', pid(), 'pipelines', 'runs', r.id] }, ...(withName ? [{ label: 'Pipeline', value: 'name' }] : []), { label: 'Status', value: 'status', tag: true },
    { label: 'Passed', value: (r) => r.total ? `${r.passed} of ${r.total}` : null }, { label: 'Started by', value: (r) => r.trigger === 'person' ? r.createdBy : TRIGGERS[r.trigger]! },
    { label: 'Commit', value: (r) => r.commit ? `${r.commit.slice(0, 8)}${r.pull ? ` (#${r.pull})` : ''}` : null }, { label: 'Started', value: (r) => date.transform(r.createdAt, 'medium') },
  ];
};
export const RUN_FILTERS = [{ name: 'status', label: 'Status', options: options(['running', 'passed', 'failed', 'cancelled', 'error']) }];

const encode = (s: Step): string => s.type === 'security' ? `security:${s.scan}` : s.type === 'browser' ? `browser:${s.tag ?? ''}` : s.type === 'java' ? `java:${s.suite ?? ''}` : `collection:${s.collectionId}`;
const decode = (v: string): Step => v.startsWith('security:') ? { type: 'security', scan: v.slice(9) as 'web' | 'repository' } : v.startsWith('collection:') ? { type: 'collection', collectionId: v.slice(11) } : v.startsWith('java:') ? { type: 'java', ...(v.length > 5 && { suite: v.slice(5) }) } : { type: 'browser', ...(v.length > 8 && { tag: v.slice(8) }) };
const YES_NO = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }];

/** Creates or changes a pipeline. Resolves to its id, or undefined when the person cancels. */
export async function pipelineForm(api: Api, ui: Ui, pid: string, p?: Pipeline): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  const base = `projects/${pid}`;
  let steps: { value: string; label: string }[], repositories: Repository[], configurations: Configuration[];
  try {
    const [scripts, java, repos, configs, ...collections] = await Promise.all([
      api.get<Page<{ tags: string[] }>>(`${base}/automation/scripts`, { status: 'approved', engine: 'playwright', pageSize: 100 }), api.get<Page<unknown>>(`${base}/automation/scripts`, { status: 'approved', engine: 'java', isTest: 'true', pageSize: 1 }), api.get<Repository[]>(`${base}/git/repositories`), api.get<Configuration[]>(`${base}/automation/configurations`),
      ...Object.keys(KIND_NAMES).map((kind) => api.get<Page<{ id: string; name: string }>>(`${base}/services/collections`, { kind, pageSize: 100 }).then((r) => r.items.map((c) => ({ value: `collection:${c.id}`, label: `${KIND_NAMES[kind]}: ${c.name}` })))),
    ]);
    const tags = [...new Set(scripts.items.flatMap((s) => s.tags))].sort();
    steps = [{ value: 'browser:', label: 'Browser: all approved tests' }, ...tags.map((t) => ({ value: `browser:${t}`, label: `Browser: approved tests tagged ${t}` })), ...(java.total ? [{ value: 'java:', label: 'Java API tests: all approved' }, ...SUITES.map((s) => ({ value: `java:${s}`, label: `Java API tests: suite ${s}` }))] : []), ...collections.flat(), { value: 'security:web', label: SECURITY.web }, ...(repos.length ? [{ value: 'security:repository', label: SECURITY.repository }] : [])];
    for (const s of p?.steps ?? []) if (!steps.some((x) => x.value === encode(s))) steps.push({ value: encode(s), label: s.type === 'security' ? SECURITY[s.scan] : s.type === 'browser' ? `Browser: approved tests tagged ${s.tag}` : s.type === 'java' ? `Java API tests: ${s.suite ? `suite ${s.suite}` : 'all approved'}` : 'A deleted collection' });
    repositories = repos; configurations = configs;
  } catch (e) { ui.toast(errorText(e)); return undefined; }

  let id = p?.id;
  const yes = (value?: boolean) => control(value ? 'yes' : 'no');
  const saved = await ui.form({
    title: p ? 'Edit pipeline' : 'New pipeline', action: p ? 'Save changes' : 'Create pipeline',
    fields: [
      { name: 'name', label: 'Name' }, { name: 'steps', label: 'Tests to run', type: 'multi', options: steps }, { name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) },
      ...(configurations.length ? [{ name: 'configurationId', label: 'Browsers', type: 'select' as const, options: [{ value: '', label: 'Chromium, default settings' }, ...configurations.map((c) => ({ value: c.id, label: c.name }))] }] : []),
      { name: 'minPassRate', label: 'Tests that must pass, in percent', hint: '1 to 100' }, { name: 'blockOnCritical', label: 'Fail while a critical defect is open', type: 'select', options: YES_NO },
      ...(repositories.length ? [
        { name: 'repositoryId', label: 'Repository', type: 'select' as const, options: [{ value: '', label: 'None' }, ...repositories.map((r) => ({ value: r.id, label: `${r.path} (${r.branch})` }))] },
        { name: 'onCommit', label: 'Start on a new commit', type: 'select' as const, options: YES_NO, hint: 'Tests the environment as it is. Your deployment must already have the change.' },
        { name: 'onPullRequest', label: 'Start on a pull request', type: 'select' as const, options: YES_NO },
        { name: 'reportStatus', label: 'Show the result at the Git host', type: 'select' as const, options: YES_NO, hint: 'Everyone who can see the commit there sees the pipeline name and how many tests passed.' }] : []),
    ],
    form: new FormGroup({
      name: control(p?.name ?? '', Validators.required, Validators.maxLength(120)), steps: new FormControl((p?.steps ?? []).map(encode), { nonNullable: true, validators: Validators.required }),
      environmentId: control(p?.environmentId ?? all[0]!.id, Validators.required), configurationId: control(p?.configurationId ?? ''), minPassRate: control(String(p?.minPassRate ?? 100), Validators.required, Validators.pattern(/^([1-9]\d?|100)$/)),
      blockOnCritical: yes(p?.blockOnCritical), repositoryId: control(p?.repositoryId ?? ''), onCommit: yes(p?.onCommit), onPullRequest: yes(p?.onPullRequest), reportStatus: yes(p?.reportStatus),
    }),
    submit: async (v) => {
      const on = (name: string) => v[name] === 'yes';
      const production = all.find((e) => e.id === v['environmentId'])?.kind === 'production';
      if (production && !(await ui.confirm('Use the production environment?', 'This pipeline will act on the live application and its real data, also when a commit, a schedule or a CI system starts it.', 'Use production'))) throw new Notice('Not saved.');
      const body = {
        name: v['name'], environmentId: v['environmentId'], configurationId: v['configurationId'] || undefined, steps: (v['steps'] as string[]).map(decode), minPassRate: Number(v['minPassRate']), blockOnCritical: on('blockOnCritical'),
        repositoryId: v['repositoryId'] || undefined, onCommit: on('onCommit'), onPullRequest: on('onPullRequest'), reportStatus: on('reportStatus'), ...(production && { confirmProduction: true }),
      };
      if (p) await api.send('PUT', `${base}/pipelines/${p.id}`, body); else id = (await api.send<{ id: string }>('POST', `${base}/pipelines`, body)).id;
    },
  });
  return saved ? id : undefined;
}

@Component({
  selector: 'q-pipelines', imports: [List, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>CI/CD Pipelines</h1>
      @if (session.can('automation.manage')) { <button matButton="filled" (click)="create()">New pipeline</button> }</div>
    <q-list [path]="'projects/' + pid() + '/pipelines'" [columns]="columns" empty="No pipelines yet. A pipeline runs a set of tests together and decides whether the result is good enough for a release." />
    <div class="head"><h2>Runs</h2></div>
    <q-list [path]="'projects/' + pid() + '/pipelines/runs'" [columns]="runs" [filters]="filters" empty="No pipeline has run yet." /></div>`,
})
export class Pipelines {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly lists = viewChildren(List);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly filters = RUN_FILTERS;
  readonly columns: Column[] = [
    { label: 'Name', value: 'name', link: (r) => ['/p', this.pid(), 'pipelines', r.id] }, { label: 'Environment', value: 'environmentName' }, { label: 'Last run', value: (r) => r.lastStatus ?? 'not_run', tag: true },
    { label: 'Starts on', value: (r: Pipeline) => [r.onCommit && 'commits', r.onPullRequest && 'pull requests', r.hasToken && 'calls of a CI system'].filter(Boolean).join(', ') || 'by hand or schedule' }, { label: 'Must pass', value: (r) => `${r.minPassRate}%` },
  ];
  readonly runs = runColumns(() => this.pid(), true);

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => { for (const list of this.lists()) list.reload(); } })));
  }
  async create(): Promise<void> {
    const id = await pipelineForm(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'pipelines', id]);
  }
}
