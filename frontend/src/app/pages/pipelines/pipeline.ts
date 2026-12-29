import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, Session } from '../../core/api';
import { List } from '../../core/list';
import { Live } from '../../core/live';
import { Ui } from '../../core/ui';
import { KIND_NAMES, type Pipeline, pipelineForm, RUN_FILTERS, runColumns, SECURITY } from './pipelines';

type Detail = Pipeline & { collections: { id: string; name: string; kind: string }[] };

/** Starts the pipeline, waits, and ends with an error when the gate did not pass. */
const script = (origin: string, commit: string, branch: string): string => `set -eu
api="${origin}/api/v1/ci/runs"
run=$(curl -fsS -X POST "$api" -H "Authorization: Bearer $TEST_IQ_TOKEN" -H "Content-Type: application/json" -d "{\\"commit\\":\\"${commit}\\",\\"branch\\":\\"${branch}\\"}")
id=$(printf '%s' "$run" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/')
until printf '%s' "$run" | grep -q '"finished":true'; do sleep 10; run=$(curl -fsS "$api/$id" -H "Authorization: Bearer $TEST_IQ_TOKEN"); done
printf '%s\\n' "$run"
printf '%s' "$run" | grep -q '"status":"passed"'`;
const indent = (text: string, by: number): string => text.split('\n').map((l) => ' '.repeat(by) + l).join('\n');
const SNIPPETS: { value: string; label: string; text: (origin: string) => string }[] = [
  { value: 'github', label: 'GitHub Actions', text: (o) => `test-iq:
  runs-on: self-hosted
  steps:
    - shell: bash
      env:
        TEST_IQ_TOKEN: \${{ secrets.TEST_IQ_TOKEN }}
        BRANCH: \${{ github.ref_name }}
      run: |
${indent(script(o, '$GITHUB_SHA', '$BRANCH'), 8)}` },
  { value: 'gitlab', label: 'GitLab CI', text: (o) => `test-iq:
  script:
    - |
${indent(script(o, '$CI_COMMIT_SHA', '$CI_COMMIT_REF_NAME'), 6)}` },
  { value: 'azure', label: 'Azure Pipelines', text: (o) => `- bash: |
${indent(script(o, '$BUILD_SOURCEVERSION', '$BUILD_SOURCEBRANCHNAME'), 4)}
  env:
    TEST_IQ_TOKEN: $(TEST_IQ_TOKEN)` },
  { value: 'shell', label: 'Any other, as a shell script', text: (o) => script(o, '$COMMIT', '$BRANCH') },
];

@Component({
  selector: 'q-pipeline', imports: [RouterLink, List, MatButtonModule, MatFormFieldModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'pipelines']">All pipelines</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let p = data.value();
      <div class="head"><h1>{{ p.name }}</h1><div class="actions">
        @if (session.can('automation.manage')) { <button matButton="outlined" (click)="edit(p)">Edit pipeline</button><button matButton="outlined" (click)="remove(p)">Delete</button> }
        @if (session.can('automation.run')) { <button matButton="filled" [disabled]="!p.environmentId" (click)="run(p)">Run pipeline</button> }</div></div>
      <section class="panel"><div class="body"><dl class="facts">
        <div><dt>Environment</dt><dd>{{ p.environmentName ?? 'Deleted. Choose another one.' }}</dd></div>
        <div><dt>Passes when</dt><dd>{{ p.minPassRate }}% of the tests pass{{ p.blockOnCritical ? ' and no critical defect is open' : '' }}</dd></div>
        <div><dt>Starts</dt><dd>{{ starts(p) }}</dd></div>
        @if (p.repository) { <div><dt>Repository</dt><dd>{{ p.repository }}{{ p.reportStatus ? ', results are shown there' : '' }}</dd></div> }
        <div><dt>Automatic runs use the rights of</dt><dd>{{ p.updatedBy }}</dd></div></dl></div></section>
      <section class="panel"><header><h2>Tests</h2></header>
        <ul>@for (s of p.steps; track $index) { <li>@if (s.type === 'browser') { {{ s.tag ? 'Approved browser tests tagged ' + s.tag : 'All approved browser tests' }} } @else if (s.type === 'java') { {{ s.suite ? 'Approved Java API tests of the suite ' + s.suite : 'All approved Java API tests' }} }
          @else if (s.type === 'security') { {{ security[s.scan] }} }
          @else if (collection(p, s); as c) { {{ kinds[c.kind] }}: <a [routerLink]="['/p', pid(), c.kind + '-tests', c.id]">{{ c.name }}</a> } @else { <span class="bad">A deleted collection. Edit the pipeline to remove it.</span> }</li> }</ul></section>

      @if (session.can('automation.manage')) {
        <section class="panel"><header><h2>Start from a CI system</h2><div class="actions">
            <button matButton="tonal" (click)="token(p)">{{ p.hasToken ? 'Replace token' : 'Create token' }}</button>@if (p.hasToken) { <button matButton (click)="removeToken()">Remove token</button> }</div></header>
          <div class="body">
            @if (secret(); as t) { <p role="status"><b>Copy this token now. It is not shown again.</b></p><p><code class="token">{{ t }}</code> <button matButton (click)="copy(t)">Copy token</button></p> }
            <p class="muted">Store the token as the secret variable TEST_IQ_TOKEN of your CI system, then add this step after your deployment. The step fails when the pipeline does not pass.</p>
            @if (local) { <p>This TestiQ is reachable only on this computer, so the CI runner must also run on this computer.</p> }
            <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>CI system</mat-label><mat-select [value]="system()" (valueChange)="system.set($event)">
              @for (s of snippets; track s.value) { <mat-option [value]="s.value">{{ s.label }}</mat-option> }</mat-select></mat-form-field>
            <pre>{{ snippet() }}</pre><button matButton (click)="copy(snippet())">Copy step</button></div></section>
      }
      <div class="head"><h2>Runs</h2></div>
      <q-list #list [path]="'projects/' + pid() + '/pipelines/runs?pipelineId=' + p.id" [columns]="columns" [filters]="filters" empty="This pipeline has not run yet." />
    }</div>`,
  styles: 'ul { margin: 0; padding: 14px 18px 14px 36px; display: grid; gap: 6px; } pre { overflow-x: auto; white-space: pre; } .token { overflow-wrap: anywhere; } .bad { color: var(--q-bad); }',
})
export class PipelinePage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  private readonly list = viewChild<List>('list');
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly kinds = KIND_NAMES; readonly filters = RUN_FILTERS; readonly snippets = SNIPPETS;
  readonly columns = runColumns(() => this.pid(), false);
  readonly local = ['localhost', '127.0.0.1'].includes(location.hostname);
  readonly system = signal('github');
  readonly secret = signal('');
  readonly snippet = computed(() => SNIPPETS.find((s) => s.value === this.system())!.text(location.origin));
  readonly path = computed(() => `projects/${this.pid()}/pipelines/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Detail>(params) });

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => this.list()?.reload() })));
  }
  readonly security = SECURITY;
  collection(p: Detail, s: Pipeline['steps'][number]) { return s.type === 'collection' ? p.collections.find((c) => c.id === s.collectionId) : undefined; }
  starts(p: Pipeline): string { return ['by hand', 'by schedule', p.onCommit && 'on new commits', p.onPullRequest && 'on pull requests', p.hasToken && 'from a CI system'].filter(Boolean).join(', '); }
  copy(text: string): void { void this.ui.run(() => navigator.clipboard.writeText(text), 'Copied'); }

  async run(p: Pipeline): Promise<void> {
    if (p.production && !(await this.ui.confirm('Use the production environment?', 'The tests act on the live application and its real data.', 'Use production'))) return;
    let id = '';
    if (await this.ui.run(async () => { ({ id } = await this.api.send<{ id: string }>('POST', `${this.path()}/runs`, p.production ? { confirmProduction: true } : {})); }, 'Pipeline started')) void this.router.navigate(['/p', this.pid(), 'pipelines', 'runs', id]);
  }
  async edit(p: Pipeline): Promise<void> { if (await pipelineForm(this.api, this.ui, this.pid(), p)) this.data.reload(); }
  async remove(p: Pipeline): Promise<void> {
    if (await this.ui.confirm(`Delete ${p.name}?`, 'Its schedules are removed and its token stops working. Earlier runs are kept.', 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', this.path()), 'Pipeline deleted')) void this.router.navigate(['/p', this.pid(), 'pipelines']);
  }
  async token(p: Pipeline): Promise<void> {
    if (p.hasToken && !(await this.ui.confirm('Replace the token?', 'The present token stops working at once.', 'Replace token'))) return;
    if (await this.ui.run(async () => this.secret.set((await this.api.send<{ token: string }>('POST', `${this.path()}/token`)).token), 'Token created')) this.data.reload();
  }
  async removeToken(): Promise<void> {
    if (await this.ui.confirm('Remove the token?', 'CI systems can no longer start this pipeline.', 'Remove token') && await this.ui.run(() => this.api.send('DELETE', `${this.path()}/token`), 'Token removed')) { this.secret.set(''); this.data.reload(); }
  }
}
