import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource, viewChildren } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, errorText, Notice, options, Session } from '../../core/api';
import { Column, List } from '../../core/list';
import { control, Ui } from '../../core/ui';

export interface Repository {
  id: string; provider: 'github' | 'gitlab' | 'azure'; apiUrl: string; path: string; branch: string; hasToken: boolean; areas: { pattern: string; tag: string }[]; checkedAt: string | null; checkError: string; connectedBy: string | null;
}
const PROVIDERS = [{ value: 'github', label: 'GitHub' }, { value: 'gitlab', label: 'GitLab' }, { value: 'azure', label: 'Azure DevOps' }];
const EXAMPLE: Record<string, string> = { github: 'owner/repository', gitlab: 'group/repository', azure: 'organisation/project/repository' };
const TOKEN_HINT = 'Needs the right to read code and pull requests, and to write commit statuses if results are sent back. Encrypted, and never shown again.';
export const firstLine = (text: string): string => text.split('\n')[0]!;

@Component({
  selector: 'q-git', imports: [List, DatePipe, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Git Intelligence</h1>
      @if (session.can('environment.manage')) { <button matButton="filled" (click)="connect()">Connect repository</button> }</div>
    <section class="panel"><header><h2>Repositories</h2></header>
      @if (repositories.value()?.length) { <div class="scroll"><table class="t"><thead><tr><th>Repository</th><th>Branch</th><th>Last checked</th><th>Tests by file</th><th></th></tr></thead><tbody>
        @for (r of repositories.value(); track r.id) {
          <tr><td>{{ r.path }}<br><span class="muted">{{ provider(r) }}{{ r.hasToken ? ', token stored' : ', without a token' }}</span></td><td>{{ r.branch }}</td>
            <td>{{ r.checkedAt ? (r.checkedAt | date: 'medium') : 'Not yet' }}@if (r.checkError) { <br><span class="bad" role="alert">{{ r.checkError }}</span> }</td>
            <td>{{ r.areas.length || 'None set' }}</td>
            <td>@if (session.can('automation.run')) { <button matButton [attr.aria-label]="'Check ' + r.path + ' now'" (click)="check(r)">Check now</button> }
              @if (session.can('environment.manage')) { <button matButton (click)="areas(r)">Tests by file</button><button matButton (click)="edit(r)">Edit</button><button matButton (click)="remove(r)">Disconnect</button> }</td></tr>
        }</tbody></table></div> }
      @else { <p class="empty">{{ repositories.error() ? errorText(repositories.error()) : repositories.isLoading() ? 'Loading' : 'No repository yet. An Admin Tester connects one. TestiQ then shows its commits and pull requests with the tests each one concerns.' }}</p> }</section>
    @if (repositories.value()?.length) {
      <div class="head"><h2>Pull requests</h2></div>
      <q-list [path]="base() + '/pulls'" [columns]="pulls" [filters]="states" empty="This repository has no pull requests." />
      <div class="head"><h2>Commits</h2></div>
      <q-list [path]="base() + '/commits'" [columns]="commits" empty="No commits have been read yet." />
    }</div>`,
  styles: '.bad { color: var(--q-bad); }',
})
export class GitPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly lists = viewChildren(List);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText;
  readonly base = computed(() => `projects/${this.pid()}/git`);
  readonly repositories = resource({ params: () => this.base(), loader: ({ params }) => this.api.get<Repository[]>(`${params}/repositories`) });
  readonly states = [{ name: 'state', label: 'State', options: options(['open', 'merged', 'closed']) }];
  private readonly date = new DatePipe('en');
  private readonly tested: Column = { label: 'Pipeline', value: (r) => r.lastRunStatus ?? 'not_run', tag: true };
  readonly pulls: Column[] = [
    { label: 'Title', value: (r) => `#${r.number} ${r.title}`, link: (r) => ['/p', this.pid(), 'git', 'pulls', r.id] }, { label: 'State', value: 'state', tag: true }, { label: 'Author', value: 'author' },
    { label: 'Repository', value: 'repository' }, this.tested, { label: 'Changed', value: (r) => this.date.transform(r.changedAt, 'medium') },
  ];
  readonly commits: Column[] = [
    { label: 'Message', value: (r) => firstLine(r.message).slice(0, 120) || '(no message)', link: (r) => ['/p', this.pid(), 'git', 'commits', r.id] }, { label: 'Commit', value: (r) => r.sha.slice(0, 8) }, { label: 'Author', value: 'author' },
    { label: 'Repository', value: 'repository' }, this.tested, { label: 'Date', value: (r) => this.date.transform(r.committedAt, 'medium') },
  ];
  provider(r: Repository): string { return PROVIDERS.find((p) => p.value === r.provider)!.label; }
  private reload(): void { this.repositories.reload(); for (const list of this.lists()) list.reload(); }

  async connect(): Promise<void> {
    if (await this.ui.form({
      title: 'Connect repository', action: 'Connect', text: 'TestiQ reads commits, pull requests and the names of changed files. It does not copy your code.',
      fields: [
        { name: 'provider', label: 'Where the code is hosted', type: 'select', options: PROVIDERS },
        { name: 'path', label: 'Repository', hint: 'GitHub: owner/repository. GitLab: group/repository. Azure DevOps: organisation/project/repository' },
        { name: 'token', label: 'Access token', type: 'password', hint: `${TOKEN_HINT} Public repositories work without one, but are checked less often.` },
        { name: 'branch', label: 'Branch to follow', hint: 'Empty uses the default branch.' },
        { name: 'apiUrl', label: 'API address of your own server', hint: 'Empty for github.com, gitlab.com and dev.azure.com' },
      ],
      form: new FormGroup({ provider: control('github'), path: control('', Validators.required, Validators.maxLength(300)), token: control(''), branch: control(''), apiUrl: control('', Validators.pattern(/^https?:\/\/\S+$/)) }),
      submit: (v) => {
        if (v['path'].includes('://')) throw new Notice(`Enter only ${EXAMPLE[v['provider']]}, not the whole address.`);
        return this.api.send('POST', `${this.base()}/repositories`, { provider: v['provider'], path: v['path'].trim(), token: v['token'].trim() || undefined, branch: v['branch'].trim() || undefined, apiUrl: v['apiUrl'].trim() || undefined });
      },
    })) { this.ui.toast('Repository connected'); this.reload(); }
  }
  async edit(r: Repository): Promise<void> {
    if (await this.ui.form({
      title: `Edit ${r.path}`, action: 'Save changes',
      fields: [{ name: 'branch', label: 'Branch to follow' }, { name: 'token', label: 'New access token', type: 'password', hint: `${r.hasToken ? 'Leave empty to keep the stored token. ' : ''}${TOKEN_HINT}` }],
      form: new FormGroup({ branch: control(r.branch, Validators.required), token: control('') }),
      submit: (v) => this.api.send('PUT', `${this.base()}/repositories/${r.id}`, { branch: v['branch'].trim(), token: v['token'].trim() || undefined }),
    })) { this.ui.toast('Repository saved'); this.reload(); }
  }
  async areas(r: Repository): Promise<void> {
    if (await this.ui.form({
      title: 'Tests by file', action: 'Save', text: 'Say which browser tests check which files. Write one rule per line: the files, an equals sign, and the tag of the tests. ** stands for any folders and * for any part of a name.',
      fields: [{ name: 'rules', label: 'Rules', type: 'textarea', hint: 'For example: src/login/** = login' }],
      form: new FormGroup({ rules: control(r.areas.map((a) => `${a.pattern} = ${a.tag}`).join('\n')) }),
      submit: (v) => {
        const areas = (v['rules'] as string).split('\n').filter((line) => line.trim()).map((line) => {
          const [, pattern, tag] = /^\s*(.+?)\s*=\s*([^=]+?)\s*$/.exec(line) ?? [];
          if (!pattern || !tag) throw new Notice(`This line is not a rule: ${line.trim()}`);
          return { pattern, tag };
        });
        return this.api.send('PUT', `${this.base()}/repositories/${r.id}`, { areas });
      },
    })) { this.ui.toast('Rules saved'); this.reload(); }
  }
  async check(r: Repository): Promise<void> {
    const ok = await this.ui.run(async () => {
      const { checkError } = await this.api.send<{ checkError: string }>('POST', `${this.base()}/repositories/${r.id}/check`);
      if (checkError) throw new Notice(checkError);
    }, 'Repository checked');
    if (ok) this.reload(); else this.repositories.reload();
  }
  async remove(r: Repository): Promise<void> {
    if (await this.ui.confirm(`Disconnect ${r.path}?`, 'Its commits, pull requests, rules and stored token are removed from TestiQ. The repository itself is not changed.', 'Disconnect')
      && await this.ui.run(() => this.api.send('DELETE', `${this.base()}/repositories/${r.id}`), 'Repository disconnected')) this.reload();
  }
}
