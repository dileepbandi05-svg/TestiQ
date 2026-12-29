import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, viewChild } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatTabsModule } from '@angular/material/tabs';
import { Router } from '@angular/router';
import { Api, errorText, LEVELS, Notice, options, Session } from '../../core/api';
import { Column, Filter, List } from '../../core/list';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';

export const SCANS: Record<string, string> = { web: 'Website, looking only', web_active: 'Website, with attacks', api: 'API, with attacks', repository: 'Repository', image: 'Container image' };
export const CATEGORIES: Record<string, string> = { web: 'Website or API', dependency: 'Library', configuration: 'Configuration', secret: 'Secret in the code' };
export const FINDING_STATUS: Record<string, string> = { open: 'Open', confirmed: 'Confirmed', in_progress: 'In progress', resolved: 'Resolved, not verified', verified: 'Verified as gone', reopened: 'Reopened', accepted: 'Risk accepted', false_positive: 'False positive' };
export const SEVERITIES = options(['critical', 'high', 'medium', 'low', 'info']);
/** Severities and states that need somebody's eyes. */
export const alarm = (key: string): string => ['critical', 'high', 'reopened'].includes(key) ? 'bad' : key === 'verified' ? 'ok' : '';
export interface Permit { environmentId: string; name: string; kind: string; baseUrl: string; active: boolean | null; reason: string | null; validUntil: string | null; valid: boolean; permittedBy: string | null }
interface Overview { open: { severity: string; n: number }[]; toVerify: number; requested: number; scanned: boolean; failOn: string; permits: Permit[]; worker: Record<string, string> | null }
interface Repository { id: string; path: string; branch: string }

/** Says once more what an attack or production means. Resolves to the extra fields of the request, or undefined to stop. */
export async function confirmScan(ui: Ui, session: Session, attacks: boolean, production: boolean, target: string): Promise<object | undefined> {
  if (production && !(await ui.confirm('Scan the production environment?', `The scan opens the pages of ${target}. It sends no attacks and no forms.`, 'Scan production'))) return undefined;
  if (attacks && session.can('security.approve') && !(await ui.confirm('Attack this target?', `The scan sends real attacks to ${target}. It fills in forms, so it creates and changes data there, and it can slow the application down. Use a test environment whose data may be lost.`, 'Start attacks'))) return undefined;
  return { ...(production && { confirmProduction: true }), ...(attacks && session.can('security.approve') && { confirmActive: true }) };
}

@Component({
  selector: 'q-security', imports: [List, DatePipe, MatButtonModule, MatTabsModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Security testing</h1>
      @if (data.hasValue() && session.can('security.scan')) { <button matButton="filled" (click)="start()">New scan</button> }</div>
    <p class="muted">Scans run on this server with OWASP ZAP, Trivy and Gitleaks. Scan only what you are allowed to.</p>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let d = data.value();
      @if (!d.worker) { <section class="panel"><p class="body" role="status">The security worker is not running, so scans wait until it starts.</p></section> }
      @if (d.requested) { <section class="panel"><p class="body" role="status">{{ d.requested === 1 ? 'One scan waits' : d.requested + ' scans wait' }} for the approval of an Admin Tester. See the tab Scans.</p></section> }
      @if (!d.scanned && !d.open.length) { <section class="panel"><p class="body" role="status">Not scanned yet. Nothing is known about the security of this project.</p></section> }
      @else { <section class="panel" aria-label="Findings to deal with"><dl class="facts body">
        @for (s of severities; track s.value) { <div><dt>{{ s.label }}</dt><dd class="big" [class.bad]="count(s.value) && alarm(s.value) === 'bad'">{{ count(s.value) }}</dd></div> }
        <div><dt>Resolved, waiting for a scan</dt><dd class="big">{{ d.toVerify }}</dd></div></dl></section> }

      <mat-tab-group animationDuration="0" mat-stretch-tabs="false">
        <mat-tab label="Findings"><q-list #findings [path]="'projects/' + pid() + '/security/findings'" [columns]="findingColumns" [filters]="findingFilters" empty="No findings. Either nothing was scanned yet, or the scans found nothing." /></mat-tab>
        <mat-tab label="Scans"><ng-template matTabContent><q-list #scans [path]="'projects/' + pid() + '/security/scans'" [columns]="scanColumns" [filters]="scanFilters" empty="Nothing was scanned yet." /></ng-template></mat-tab>
        <mat-tab label="Software"><ng-template matTabContent><p class="muted">The libraries and system packages in the newest scan of each repository and image. The file sbom.cdx.json of a scan has the same list in the CycloneDX format.</p>
          <q-list [path]="'projects/' + pid() + '/security/components'" [columns]="componentColumns" empty="Scan a repository or an image to see what it is made of." /></ng-template></mat-tab>
        <mat-tab label="Permits and rules">
          <section class="panel"><header><h2>Which environments may be scanned</h2></header><div class="scroll"><table class="t"><thead><tr><th>Environment</th><th>Permitted</th><th>Reason</th><th></th></tr></thead><tbody>
            @for (e of d.permits; track e.environmentId) { <tr><td>{{ e.name }} ({{ e.kind }})<br><span class="muted wrap">{{ e.baseUrl }}</span></td>
              <td>@if (!e.validUntil) { No } @else if (!e.valid) { <span class="tag bad">Not valid any more</span> } @else { {{ e.active ? 'Looking and attacking' : 'Looking only' }}<br><span class="muted">until {{ e.validUntil | date }}, by {{ e.permittedBy }}</span> }</td><td class="wrap">{{ e.reason }}</td>
              <td>@if (session.can('security.approve')) { <button matButton (click)="permit(e)">{{ e.validUntil ? 'Change' : 'Permit' }}<span class="cdk-visually-hidden"> {{ e.name }}</span></button>
                @if (e.validUntil) { <button matButton (click)="withdraw(e)">Withdraw<span class="cdk-visually-hidden"> {{ e.name }}</span></button> } }</td></tr> }
            @empty { <tr><td colspan="4" class="empty">This project has no environment yet.</td></tr> }</tbody></table></div>
            <p class="body muted">Only an Admin Tester gives permits. A permit belongs to one address and ends when the address changes. Scans that attack need the approval of an Admin Tester each time, and never run against production.</p></section>
          <section class="panel"><header><h2>When a scan fails</h2>@if (session.can('security.approve')) { <button matButton="tonal" (click)="policy()">Change</button> }</header>
            <p class="body">A scan fails while a finding of severity {{ d.failOn }}{{ d.failOn === 'critical' ? '' : ' or higher' }} is open. The same counts for scans in pipelines.</p></section>
          <section class="panel"><header><h2>Scanners</h2></header>@if (d.worker; as w) { <dl class="facts body">@for (t of tools(w); track t[0]) { <div><dt>{{ t[0] }}</dt><dd>{{ t[1] }}</dd></div> }</dl> } @else { <p class="empty">Not running</p> }</section>
        </mat-tab>
      </mat-tab-group>
    }</div>`,
  styles: `.page { grid-template-columns: minmax(0, 1fr); } .big { font-size: 22px; font-weight: 620; } .bad { color: var(--q-bad); } .wrap { overflow-wrap: anywhere; }
    :host ::ng-deep .mat-mdc-tab-body-content { height: auto; box-sizing: border-box; padding: 16px 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }`,
})
export class Security {
  private readonly api = inject(Api); private readonly ui = inject(Ui); private readonly router = inject(Router);
  private readonly findings = viewChild<List>('findings'); private readonly scans = viewChild<List>('scans');
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText; readonly alarm = alarm; readonly severities = SEVERITIES;
  private readonly base = computed(() => `projects/${this.pid()}/security`);
  readonly data = resource({ params: () => this.base(), loader: ({ params }) => this.api.get<Overview>(`${params}/overview`) });
  private readonly date = new DatePipe('en');
  readonly findingColumns: Column[] = [
    { label: 'Number', value: (r) => `VUL-${r.number}` }, { label: 'Finding', value: 'title', link: (r) => ['/p', this.pid(), 'security', 'findings', r.id] }, { label: 'Severity', value: 'severity', tag: true, tone: alarm }, { label: 'Kind', value: (r) => CATEGORIES[r.category]! },
    { label: 'Status', value: (r) => r.status, tag: true, tone: alarm, names: FINDING_STATUS }, { label: 'Assigned to', value: 'assignee' }, { label: 'Last seen', value: (r) => this.date.transform(r.lastSeenAt, 'mediumDate') }];
  readonly findingFilters: Filter[] = [
    { name: 'status', label: 'Status', initial: 'to_do', options: [{ value: 'to_do', label: 'To deal with' }, ...Object.entries(FINDING_STATUS).map(([value, text]) => ({ value, label: text }))] }, { name: 'severity', label: 'Severity', options: SEVERITIES },
    { name: 'category', label: 'Kind', options: Object.entries(CATEGORIES).map(([value, text]) => ({ value, label: text })) }];
  readonly scanColumns: Column[] = [
    { label: 'Number', value: (r) => `SCAN-${r.number}`, link: (r) => ['/p', this.pid(), 'security', 'scans', r.id] }, { label: 'Kind', value: (r) => SCANS[r.kind]! }, { label: 'Target', value: 'target' }, { label: 'Status', value: (r) => scanStatus(r), tag: true },
    { label: 'Found', value: (r) => r.summary ? r.summary.found : null }, { label: 'New', value: (r) => r.summary ? r.summary.new : null }, { label: 'Requested by', value: 'requestedBy' }, { label: 'Requested', value: (r) => this.date.transform(r.createdAt, 'medium') }];
  readonly scanFilters: Filter[] = [{ name: 'kind', label: 'Kind', options: Object.entries(SCANS).map(([value, text]) => ({ value, label: text })) }, { name: 'state', label: 'State', options: [{ value: 'requested', label: 'Waits for approval' }, { value: 'started', label: 'Started' }, { value: 'rejected', label: 'Rejected' }] }];
  readonly componentColumns: Column[] = [{ label: 'Name', value: 'name' }, { label: 'Version', value: 'version' }, { label: 'Kind', value: 'kind' }, { label: 'Licence', value: (r) => r.licences.join(', ') }, { label: 'Worst weakness', value: 'worst', tag: true, tone: alarm }, { label: 'Weaknesses', value: (r) => r.weaknesses || null }, { label: 'In', value: 'target' }];

  constructor() {
    const live = inject(Live);
    effect((clean) => clean(live.watch({ projectId: this.pid() }, { job: (j: { type?: string; status: string }) => { this.scans()?.reload(); if (['passed', 'failed', 'error', 'cancelled'].includes(j.status)) this.reload(); } })));
  }
  count(severity: string): number { return this.data.value()?.open.find((o) => o.severity === severity)?.n ?? 0; }
  tools(w: Record<string, string>): [string, string][] { return Object.entries(w); }
  private reload(): void { this.data.reload(); this.findings()?.reload(); }

  async policy(): Promise<void> {
    if (await this.ui.form({ title: 'When a scan fails', action: 'Save', fields: [{ name: 'failOn', label: 'Fails from this severity', type: 'select', options: LEVELS }], form: new FormGroup({ failOn: control(this.data.value()!.failOn) }), submit: (v) => this.api.send('PUT', `${this.base()}/policy`, v) })) this.data.reload();
  }
  async permit(e: Permit): Promise<void> {
    const production = e.kind === 'production';
    if (await this.ui.form({
      title: `Permit scans of ${e.name}`, action: 'Permit', text: `This permits scans of ${e.baseUrl}. Be sure that the owner of the system agreed, also the host or cloud provider if there is one.${production ? ' Production may only be looked at.' : ''}`,
      fields: [{ name: 'active', label: 'Permitted', type: 'select', options: [{ value: 'no', label: 'Looking at pages only' }, ...(production ? [] : [{ value: 'yes', label: 'Also attacks, each approved by an Admin Tester' }])] },
        { name: 'reason', label: 'Who agreed, and why', type: 'textarea' }, { name: 'validUntil', label: 'Valid until', hint: 'A day within one year, such as 2027-06-30' }],
      form: new FormGroup({ active: control(e.active ? 'yes' : 'no'), reason: control(e.reason ?? '', Validators.required, Validators.minLength(5)), validUntil: control(new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10), Validators.required, Validators.pattern(/^\d{4}-\d\d-\d\d$/)) }),
      submit: (v) => this.api.send('PUT', `${this.base()}/permits/${e.environmentId}`, { ...v, active: v['active'] === 'yes' }),
    })) this.data.reload();
  }
  async withdraw(e: Permit): Promise<void> {
    if (await this.ui.confirm('Withdraw this permit?', `${e.name} can then not be scanned any more. Findings stay.`, 'Withdraw') && await this.ui.run(() => this.api.send('DELETE', `${this.base()}/permits/${e.environmentId}`), 'Permit withdrawn')) this.data.reload();
  }

  async start(): Promise<void> {
    // Production last, so that it is never the choice made in advance if there is another.
    const permits = this.data.value()!.permits.filter((e) => e.valid).sort((a, b) => Number(a.kind === 'production') - Number(b.kind === 'production'));
    let repositories: Repository[] = [];
    try { repositories = await this.api.get<Repository[]>(`projects/${this.pid()}/git/repositories`); } catch { /* The choice is then missing. */ }
    const attackable = permits.filter((e) => e.active);
    const targets = [
      ...permits.map((e) => ({ value: `web|${e.environmentId}`, label: `${e.name}: look at the website` })), ...attackable.map((e) => ({ value: `web_active|${e.environmentId}`, label: `${e.name}: attack the website` })), ...attackable.map((e) => ({ value: `api|${e.environmentId}`, label: `${e.name}: attack the API` })),
      ...repositories.map((r) => ({ value: `repository|${r.id}`, label: `Repository ${r.path} (${r.branch})` })), { value: 'image|', label: 'A container image' }];
    let made: { id: string; jobId: string | null } | undefined;
    const list = (text: string) => text.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    const done = await this.ui.form({
      title: 'New scan', action: 'Start scan', text: `Environments appear here once they are permitted.${this.session.can('security.approve') ? '' : ' A scan that attacks starts after an Admin Tester approved it.'}`,
      fields: [{ name: 'target', label: 'What to scan', type: 'select', options: targets }, { name: 'image', label: 'Image', hint: 'Only for images, such as nginx:1.29' }, { name: 'openApiPath', label: 'OpenAPI document', hint: 'Only for APIs, such as /openapi.json' },
        { name: 'minutes', label: 'Longest attack, in minutes', hint: 'Only for attacks, 1 to 45' }, { name: 'exclude', label: 'Paths to leave out', type: 'textarea', hint: 'One in each line, such as /payment. Pages for signing out are always left out.' },
        { name: 'header', label: 'Header for signing in', hint: 'Optional, for websites and APIs, such as Authorization' }, { name: 'prefix', label: 'Text before the secret', hint: 'Such as Bearer, with nothing after it' }, { name: 'secret', label: 'Name of the secret', hint: 'A stored secret of the environment. See Projects.' }],
      form: new FormGroup({ target: control(targets[0]!.value, Validators.required), image: control(''), openApiPath: control('/openapi.json'), minutes: control('15', Validators.pattern(/^([1-9]|[1-3]\d|4[0-5])$/)), exclude: control(''), header: control(''), prefix: control(''), secret: control('') }),
      submit: async (v) => {
        const [kind, id] = (v['target'] as string).split('|') as [string, string];
        const e = permits.find((x) => x.environmentId === id), website = !['repository', 'image'].includes(kind), attacks = ['web_active', 'api'].includes(kind);
        const extra = await confirmScan(this.ui, this.session, attacks, e?.kind === 'production', e?.name ?? '');
        if (!extra) throw new Notice('Not started.');
        made = await this.api.send('POST', `${this.base()}/scans`, {
          kind, ...(website && { environmentId: id, exclude: list(v['exclude']) }), ...(kind === 'repository' && { repositoryId: id }), ...(kind === 'image' && { image: v['image'].trim() }), ...(kind === 'api' && { openApiPath: v['openApiPath'].trim() }), ...(attacks && { minutes: Number(v['minutes']) }),
          ...(website && v['header'].trim() && { header: { name: v['header'].trim(), prefix: v['prefix'].trim() ? `${v['prefix'].trim()} ` : '', secret: v['secret'].trim() } }), ...extra,
        });
      },
    });
    if (!done || !made) return;
    if (!made.jobId) this.ui.toast('An Admin Tester was asked for approval');
    void this.router.navigate(['/p', this.pid(), 'security', 'scans', made.id]);
  }
}
/** A scan that waits or was rejected has no run whose status could be shown. */
export const scanStatus = (s: { state: string; status: string | null }): string => s.state === 'requested' ? 'waits_for_approval' : s.state === 'rejected' ? 'rejected' : s.status ?? 'deleted';
