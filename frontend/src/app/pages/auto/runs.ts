import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, input, resource, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { Api, errorText, options, Session } from '../../core/api';
import { Column, List } from '../../core/list';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { Configuration, configurationForm, jobLink, KINDS, startRun } from './jobs';

const TYPES: Record<string, string> = { 'browser.run': 'Test run', 'browser.record': 'Recording', 'browser.explore': 'Exploration' };

@Component({
  selector: 'q-browser-runs', imports: [List, DatePipe, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Browser testing</h1>
      @if (session.can('automation.run')) { <button matButton="filled" (click)="run()">Run tests</button> }</div>
    <q-list #list [path]="'projects/' + pid() + '/jobs?area=browser'" [columns]="columns" [filters]="filters" empty="Nothing has run yet. Approve a script, then run it here." />
    <section class="panel"><header><h2>Browser configurations</h2>
        @if (session.can('automation.manage')) { <button matButton="tonal" (click)="edit()">New configuration</button> }</header>
      <div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Browsers</th><th>Window</th><th>Time limit</th><th>Retries</th><th>At once</th><th></th></tr></thead><tbody>
        @for (c of configurations.value(); track c.id) {
          <tr><td>{{ c.name }}</td><td>{{ c.browsers.join(', ') }}</td><td>{{ c.width }} × {{ c.height }}</td><td>{{ c.timeoutMs / 1000 }} s</td><td>{{ c.retries }}</td><td>{{ c.workers }}</td>
            <td>@if (session.can('automation.manage')) { <button matButton (click)="edit(c)">Edit</button><button matButton (click)="remove(c)">Delete</button> }</td></tr>
        } @empty { <tr><td colspan="7" class="muted">{{ configurations.error() ? errorText(configurations.error()) : 'None yet. Without one, tests run in Chromium at 1280 × 720.' }}</td></tr> }
      </tbody></table></div></section>
    <section class="panel"><header><h2>Workers</h2><button matButton (click)="workers.reload()">Refresh</button></header>
      @for (w of workers.value(); track w.id) { <p class="body">{{ w.id }}, Playwright {{ w.capabilities.playwright }}, last seen {{ w.lastSeenAt | date: 'mediumTime' }}</p> }
      @empty { <p class="empty">{{ workers.isLoading() ? 'Loading' : 'No browser worker is running. Runs wait until one starts.' }}</p> }</section></div>`,
})
export class BrowserRuns {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly list = viewChild.required<List>('list');
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText;
  readonly filters = [
    { name: 'status', label: 'Status', options: options(['queued', 'running', 'passed', 'failed', 'cancelled', 'error']) },
    { name: 'type', label: 'Type', options: Object.entries(TYPES).map(([value, label]) => ({ value, label })) }, { name: 'kind', label: 'Kind of test', options: KINDS },
  ];
  private readonly date = new DatePipe('en');
  readonly columns: Column[] = [
    { label: 'Number', value: (r) => `JOB-${r.number}`, link: (r) => jobLink(this.pid(), r) }, { label: 'Title', value: 'title' }, { label: 'Status', value: 'status', tag: true },
    { label: 'Passed', value: (r) => r.total ? `${r.passed} of ${r.total}` : null }, { label: 'Type', value: (r) => TYPES[r.type] }, { label: 'Environment', value: 'environmentName' },
    { label: 'Started by', value: 'createdBy' }, { label: 'Requested', value: (r) => this.date.transform(r.createdAt, 'medium') },
  ];
  readonly configurations = resource({ params: () => this.pid(), loader: ({ params }) => this.api.get<Configuration[]>(`projects/${params}/automation/configurations`) });
  readonly workers = resource({ params: () => this.pid(), loader: async ({ params }) => (await this.api.get<{ id: string; kind: string; capabilities: { playwright: string }; lastSeenAt: string }[]>(`projects/${params}/jobs/workers`)).filter((w) => w.kind === 'browser') });

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => this.list().reload() })));
  }
  async run(): Promise<void> {
    const id = await startRun(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
  async edit(c?: Configuration): Promise<void> { if (await configurationForm(this.api, this.ui, this.pid(), c)) this.configurations.reload(); }
  async remove(c: Configuration): Promise<void> {
    if (await this.ui.confirm(`Delete ${c.name}?`, 'Earlier runs keep the settings they used.', 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', `projects/${this.pid()}/automation/configurations/${c.id}`), 'Configuration deleted')) this.configurations.reload();
  }
}
