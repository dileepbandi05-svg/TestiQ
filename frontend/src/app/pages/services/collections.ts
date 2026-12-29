import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, viewChildren } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { Api, errorText, Notice, options, Session } from '../../core/api';
import { Column, List } from '../../core/list';
import { Live } from '../../core/live';
import { control, Field, Ui } from '../../core/ui';
import { AndroidApps, type AndroidApp } from './android-apps';
import { choices, environments, jobLink, type Kind } from '../auto/jobs';

const TEXT: Record<Kind, { title: string; empty: string }> = {
  api: { title: 'API testing', empty: 'No collections yet. A collection holds requests that are sent in order, with checks of each answer.' },
  database: { title: 'Database testing', empty: 'No collections yet. A collection holds queries that only read, with checks of what they return.' },
  performance: { title: 'Performance testing', empty: 'No collections yet. A collection holds requests that many users send at the same time, with limits for time and failures.' },
  visual: { title: 'Visual and accessibility testing', empty: 'No collections yet. A collection holds pages whose pictures are compared with approved ones, and that are checked for barriers.' },
  android: { title: 'Android testing', empty: 'No collections yet. A collection holds tests of one app, each with steps such as tap, type and should see.' },
};
interface Secret { id: string; environmentId: string; environmentName: string; name: string; updatedAt: string }
export interface Connection {
  id: string; environmentId: string; environmentName: string; name: string; engine: 'postgresql' | 'mysql'; host: string; port: number; database: string; username: string; hasPassword: boolean; tls: string;
}
const ENGINES = [{ value: 'postgresql', label: 'PostgreSQL' }, { value: 'mysql', label: 'MySQL or MariaDB' }];
const TLS = [{ value: 'off', label: 'Not encrypted' }, { value: 'require', label: 'Encrypted, accept any certificate' }, { value: 'verify', label: 'Encrypted, check the certificate' }];

/** Creates or changes a collection. Resolves to its id, or undefined when the person cancels. */
export async function collectionForm(api: Api, ui: Ui, pid: string, kind: Kind, c?: { id: string; name: string; description: string; connection: string | null }): Promise<string | undefined> {
  const fields: Field[] = [{ name: 'name', label: 'Name' }, { name: 'description', label: 'Description', type: 'textarea' }];
  let names: string[] = [];
  if (kind === 'database') {
    try { names = [...new Set((await api.get<Connection[]>(`projects/${pid}/services/connections`)).map((d) => d.name))]; } catch (e) { ui.toast(errorText(e)); return undefined; }
    if (c?.connection && !names.includes(c.connection)) names.unshift(c.connection);
    if (!names.length) { ui.toast('Add a database connection first. An Admin Tester can do that on this page.'); return undefined; }
    fields.push({ name: 'connection', label: 'Database connection', type: 'select', options: names.map((n) => ({ value: n, label: n })), hint: 'Each environment can have its own connection of this name.' });
  }
  if (kind === 'android') {
    try { names = (await api.get<AndroidApp[]>(`projects/${pid}/android-apps`)).map((a) => a.name); } catch (e) { ui.toast(errorText(e)); return undefined; }
    if (c?.connection && !names.includes(c.connection)) names.unshift(c.connection);
    if (!names.length) { ui.toast('Add an app first, further down on this page.'); return undefined; }
    fields.push({ name: 'connection', label: 'App', type: 'select', options: names.map((n) => ({ value: n, label: n })), hint: 'Its newest build is used.' });
  }
  let id = c?.id;
  const saved = await ui.form({
    title: c ? 'Edit collection' : 'New collection', action: c ? 'Save changes' : 'Create collection', fields,
    form: new FormGroup({
      name: control(c?.name ?? '', Validators.required, Validators.maxLength(120)), description: control(c?.description ?? '', Validators.maxLength(4000)),
      ...(names.length && { connection: control(c?.connection ?? names[0]!, Validators.required) }),
    }),
    submit: async (v) => {
      if (c) await api.send('PUT', `projects/${pid}/services/collections/${c.id}`, v);
      else id = (await api.send<{ id: string }>('POST', `projects/${pid}/services/collections`, { ...v, kind })).id;
    },
  });
  return saved ? id : undefined;
}

@Component({
  selector: 'q-collections', imports: [List, DatePipe, MatButtonModule, AndroidApps], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>{{ text().title }}</h1>
      @if (session.can('automation.manage')) { <button matButton="filled" (click)="create()">New collection</button> }</div>
    <q-list [path]="'projects/' + pid() + '/services/collections?kind=' + kind()" [columns]="columns()"
      [empty]="text().empty" />

    @if (kind() === 'android') { <q-android-apps [pid]="pid()" /> }
    @if (kind() === 'api' || kind() === 'performance' || kind() === 'android') {
      <section class="panel"><header><h2>Secrets</h2>
          @if (session.can('environment.manage')) { <button matButton="tonal" (click)="secret()">Add secret</button> }</header>
        <p class="body muted">Keys, tokens and other values that tests need. Write the name in double braces, for example {{ '{' + '{apiKey}' + '}' }}. Values are stored encrypted, never shown again, and masked in logs.</p>
        @if (secrets.value()?.length) { <div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Environment</th><th>Changed</th><th></th></tr></thead><tbody>
          @for (s of secrets.value(); track s.id) {
            <tr><td><code>{{ s.name }}</code></td><td>{{ s.environmentName }}</td><td>{{ s.updatedAt | date: 'medium' }}</td>
              <td>@if (session.can('environment.manage')) { <button matButton (click)="secret(s)">Replace</button><button matButton (click)="removeSecret(s)">Delete</button> }</td></tr>
          }</tbody></table></div> }
        @else if (secrets.error()) { <p class="empty" role="alert">{{ errorText(secrets.error()) }}</p> }</section>
    } @else if (kind() === 'database') {
      <section class="panel"><header><h2>Database connections</h2>
          @if (session.can('environment.manage')) { <button matButton="tonal" (click)="connection()">Add connection</button> }</header>
        @if (connections.value()?.length) { <div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Environment</th><th>Database</th><th>User</th><th></th></tr></thead><tbody>
          @for (d of connections.value(); track d.id) {
            <tr><td>{{ d.name }}</td><td>{{ d.environmentName }}</td><td>{{ d.engine === 'mysql' ? 'MySQL' : 'PostgreSQL' }}, {{ d.host }}:{{ d.port }}/{{ d.database }}</td><td>{{ d.username }}{{ d.hasPassword ? ', password stored' : '' }}</td>
              <td>@if (session.can('environment.manage')) { <button matButton (click)="connection(d)">Edit</button><button matButton (click)="removeConnection(d)">Delete</button> }</td></tr>
          }</tbody></table></div> }
        @else { <p class="empty">{{ connections.error() ? errorText(connections.error()) : connections.isLoading() ? 'Loading' : 'No connections yet. An Admin Tester adds the address and a database user, best one that can only read.' }}</p> }</section>
    }
    <div class="head"><h2>Runs</h2></div>
    <q-list [path]="'projects/' + pid() + '/jobs?area=' + kind()" [columns]="runColumns" [filters]="filters" empty="Nothing has run yet." /></div>`,
})
export class Collections {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly lists = viewChildren(List);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  /** From the route. */
  readonly kind = input.required<Kind>();
  readonly errorText = errorText;
  readonly text = computed(() => TEXT[this.kind()]);
  private readonly date = new DatePipe('en');
  readonly columns = computed((): Column[] => [
    { label: 'Name', value: 'name', link: (r) => ['/p', this.pid(), `${this.kind()}-tests`, r.id] }, { label: 'Tests', value: (r) => String(r.testCount) },
    ...(this.kind() === 'database' ? [{ label: 'Connection', value: 'connection' }] : this.kind() === 'android' ? [{ label: 'App', value: 'connection' }] : []),
    { label: 'Last run', value: (r) => r.lastStatus ?? 'not_run', tag: true }, { label: 'Created by', value: 'createdBy' }, { label: 'Changed', value: (r) => this.date.transform(r.updatedAt, 'medium') },
  ]);
  readonly runColumns: Column[] = [
    { label: 'Number', value: (r) => `JOB-${r.number}`, link: (r) => jobLink(this.pid(), r) }, { label: 'Title', value: 'title' }, { label: 'Status', value: 'status', tag: true },
    { label: 'Passed', value: (r) => r.total ? `${r.passed} of ${r.total}` : null }, { label: 'Environment', value: 'environmentName' }, { label: 'Started by', value: 'createdBy' },
    { label: 'Requested', value: (r) => this.date.transform(r.createdAt, 'medium') },
  ];
  readonly filters = [{ name: 'status', label: 'Status', options: options(['queued', 'running', 'passed', 'failed', 'cancelled', 'error']) }];
  private readonly base = computed(() => `projects/${this.pid()}/services`);
  readonly secrets = resource({ params: () => ['api', 'performance', 'android'].includes(this.kind()) ? this.base() : undefined, loader: ({ params }) => this.api.get<Secret[]>(`${params}/secrets`) });
  readonly connections = resource({ params: () => this.kind() === 'database' ? this.base() : undefined, loader: ({ params }) => this.api.get<Connection[]>(`${params}/connections`) });

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => { for (const list of this.lists()) list.reload(); } })));
  }
  async create(): Promise<void> {
    const id = await collectionForm(this.api, this.ui, this.pid(), this.kind());
    if (id) void this.router.navigate(['/p', this.pid(), `${this.kind()}-tests`, id]);
  }

  async secret(s?: Secret): Promise<void> {
    const all = await environments(this.api, this.ui, this.pid());
    if (!all) return;
    if (await this.ui.form({
      title: s ? `Replace ${s.name}` : 'Add secret', action: 'Save secret', ...(s && { text: `Environment: ${s.environmentName}` }),
      fields: [
        ...(s ? [] : [{ name: 'environmentId', label: 'Environment', type: 'select' as const, options: choices(all) }, { name: 'name', label: 'Name', hint: 'Letters, digits and _, for example apiKey' }]),
        { name: 'value', label: 'Value', type: 'password', hint: 'Encrypted, and never shown again.' },
      ],
      form: new FormGroup({
        environmentId: control(s?.environmentId ?? all[0]!.id), name: control(s?.name ?? '', Validators.required, Validators.pattern(/^[A-Za-z_]\w{0,59}$/)), value: control('', Validators.required),
      }),
      submit: (v) => {
        if (!s && this.secrets.value()?.some((x) => x.environmentId === v['environmentId'] && x.name === v['name'])) throw new Notice('This environment already has a secret with this name. Use Replace in the list.');
        return this.api.send('PUT', `${this.base()}/secrets/${v['environmentId']}/${v['name']}`, { value: v['value'] });
      },
    })) { this.ui.toast('Secret saved'); this.secrets.reload(); }
  }
  async removeSecret(s: Secret): Promise<void> {
    if (await this.ui.confirm(`Delete ${s.name}?`, `Tests that use it in ${s.environmentName} will fail.`, 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', `${this.base()}/secrets/${s.environmentId}/${s.name}`), 'Secret deleted')) this.secrets.reload();
  }

  async connection(d?: Connection): Promise<void> {
    const all = await environments(this.api, this.ui, this.pid());
    if (!all) return;
    const form = new FormGroup({
      name: control(d?.name ?? 'main', Validators.required, Validators.maxLength(60)), environmentId: control(d?.environmentId ?? all[0]!.id), engine: control(d?.engine ?? 'postgresql'),
      host: control(d?.host ?? '', Validators.required, Validators.pattern(/^[A-Za-z0-9._:-]{1,253}$/)), port: control(String(d?.port ?? 5432), Validators.required, Validators.pattern(/^\d{1,5}$/), Validators.min(1), Validators.max(65535)),
      database: control(d?.database ?? '', Validators.required, Validators.maxLength(128)), username: control(d?.username ?? '', Validators.required, Validators.maxLength(128)), password: control(''), tls: control(d?.tls ?? 'off'),
    });
    // Follows the engine until someone types another port.
    form.controls.engine.valueChanges.subscribe((engine) => { if (['5432', '3306'].includes(form.controls.port.value)) form.controls.port.setValue(engine === 'mysql' ? '3306' : '5432'); });
    if (await this.ui.form({
      title: d ? 'Edit connection' : 'Add connection', action: d ? 'Save changes' : 'Add connection', text: 'Tests can only read. A database user without write permission is still the safest choice.', form,
      fields: [
        { name: 'name', label: 'Name', hint: 'The same name in another environment makes the tests run there too.' }, { name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) },
        { name: 'engine', label: 'Type', type: 'select', options: ENGINES }, { name: 'host', label: 'Server', hint: 'For a database on the computer that runs TestiQ: host.docker.internal' },
        { name: 'port', label: 'Port', hint: '1 to 65535' }, { name: 'database', label: 'Database name' }, { name: 'username', label: 'Database user' },
        { name: 'password', label: 'Password', type: 'password', hint: d?.hasPassword ? 'Leave empty to keep the stored password.' : 'Encrypted, and never shown again.' },
        { name: 'tls', label: 'Encryption', type: 'select', options: TLS },
      ],
      submit: (v) => this.api.send(d ? 'PUT' : 'POST', `${this.base()}/connections${d ? `/${d.id}` : ''}`, { ...v, port: Number(v['port']), password: v['password'] || undefined }),
    })) { this.ui.toast('Connection saved'); this.connections.reload(); }
  }
  async removeConnection(d: Connection): Promise<void> {
    if (await this.ui.confirm(`Delete ${d.name}?`, `Its stored password is removed. Tests that use it cannot run in ${d.environmentName}.`, 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', `${this.base()}/connections/${d.id}`), 'Connection deleted')) this.connections.reload();
  }
}
