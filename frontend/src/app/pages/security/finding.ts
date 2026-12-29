import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, Session } from '../../core/api';
import { control, Ui } from '../../core/ui';
import { askAi } from '../ai/ai';
import { assignees } from '../qa/executions';
import { alarm, CATEGORIES, confirmScan, FINDING_STATUS } from './security';

interface Finding {
  id: string; number: number; tool: string; category: string; rule: string; title: string; severity: string; confidence: string; location: string; target: string; status: string; acceptedUntil: string | null; assignedTo: string | null; assignee: string | null;
  firstSeenAt: string; lastSeenAt: string; lastScanId: string; lastScan: number; lastScanKind: string; missing: boolean; description: string; solution: string; next: string[];
  details: { places?: { method: string; url: string; param: string; attack: string; evidence: string }[]; count?: number; cwe?: string[]; links?: string[]; other?: string; installed?: string; fixed?: string; package?: string; score?: number | null; commit?: string; author?: string; date?: string };
  events: { at: string; by: string | null; scan: number | null; scanId: string | null; status: string; note: string }[];
}
const TOOLS: Record<string, string> = { zap: 'OWASP ZAP', trivy: 'Trivy', gitleaks: 'Gitleaks' };

@Component({
  selector: 'q-finding', imports: [DatePipe, RouterLink, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'security']">Security testing</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let f = data.value();
      <div class="head"><h1>VUL-{{ f.number }} {{ f.title }}</h1>
        @if (session.can('security.scan')) { <div class="actions">
          @if (session.can('ai.use')) { <button matButton (click)="explain(f)">Explain with AI</button> }
          <button matButton (click)="assign(f)">Assign</button><button matButton="outlined" (click)="move(f)">Change status</button><button matButton="filled" (click)="retest(f)">Scan again</button></div> }</div>
      <section class="panel"><div class="body"><dl class="facts">
        <div><dt>Status</dt><dd><span class="tag" [class]="alarm(f.status)">{{ statuses[f.status] }}</span>@if (f.acceptedUntil) { until {{ f.acceptedUntil | date }} }</dd></div>
        <div><dt>Severity</dt><dd><span class="tag" [class]="alarm(f.severity)">{{ label(f.severity) }}</span></dd></div><div><dt>Kind</dt><dd>{{ kinds[f.category] }}</dd></div>
        <div><dt>Found by</dt><dd>{{ tools[f.tool] }}, rule {{ f.rule }}</dd></div>@if (f.confidence) { <div><dt>How sure the scanner is</dt><dd>{{ f.confidence }}</dd></div> }
        <div><dt>Assigned to</dt><dd>{{ f.assignee ?? 'Nobody' }}</dd></div><div><dt>First seen</dt><dd>{{ f.firstSeenAt | date: 'medium' }}</dd></div>
        <div><dt>Last seen</dt><dd>{{ f.lastSeenAt | date: 'medium' }}, <a [routerLink]="['/p', pid(), 'security', 'scans', f.lastScanId]">SCAN-{{ f.lastScan }}</a></dd></div>
        <div class="wide"><dt>Where</dt><dd class="any">{{ f.location }}<br><span class="muted">{{ f.target }}</span></dd></div></dl>
        @if (f.missing && !['verified', 'false_positive'].includes(f.status)) { <p>The newest scan of this kind did not see it. It is marked as gone when somebody resolved it and a complete scan does not find it.</p> }</div></section>
      <section class="panel"><header><h2>What the scanner says</h2></header><div class="body"><p class="pre">{{ f.description }}</p>
        @if (f.solution) { <div><h3>How to repair it</h3><p class="pre">{{ f.solution }}</p></div> }
        @if (f.details.installed) { <dl class="facts"><div><dt>Installed</dt><dd>{{ f.details.package }} {{ f.details.installed }}</dd></div><div><dt>Repaired in</dt><dd>{{ f.details.fixed || 'No version yet' }}</dd></div>@if (f.details.score) { <div><dt>CVSS score</dt><dd>{{ f.details.score }}</dd></div> }</dl> }
        @if (f.details.commit) { <dl class="facts"><div><dt>Commit</dt><dd class="any">{{ f.details.commit }}</dd></div><div><dt>Author</dt><dd>{{ f.details.author }}, {{ f.details.date | date }}</dd></div></dl> }
        @if (f.details.other) { <p class="pre muted">{{ f.details.other }}</p> }
        @if (f.details.cwe?.length || f.details.links?.length) { <p class="any">@for (c of f.details.cwe ?? []; track c) { <span class="tag">{{ c }}</span> } @for (l of f.details.links ?? []; track l) { <br><a [href]="l" target="_blank" rel="noopener noreferrer">{{ l }}</a> }</p> }</div></section>
      @if (f.details.places?.length) { <section class="panel"><header><h2>Places</h2><span class="muted">{{ f.details.places!.length }} shown</span></header><div class="scroll"><table class="t"><thead><tr><th>Address</th><th>Parameter</th><th>What was sent</th><th>What came back</th></tr></thead><tbody>
        @for (p of f.details.places; track $index) { <tr><td class="any">{{ p.method }} {{ p.url }}</td><td>{{ p.param }}</td><td class="any"><code>{{ p.attack }}</code></td><td class="any"><code>{{ p.evidence }}</code></td></tr> }</tbody></table></div></section> }
      <section class="panel"><header><h2>History</h2>@if (session.can('security.scan')) { <button matButton="tonal" (click)="note()">Add note</button> }</header><table class="t"><tbody>
        @for (e of f.events; track $index) { <tr><td class="num">{{ e.at | date: 'medium' }}</td><td><span class="tag" [class]="alarm(e.status)">{{ statuses[e.status] }}</span></td><td class="pre">{{ e.note }}</td><td>@if (e.scanId) { <a [routerLink]="['/p', pid(), 'security', 'scans', e.scanId]">SCAN-{{ e.scan }}</a> } @else { {{ e.by }} }</td></tr> }</tbody></table></section>
    }</div>`,
  styles: '.page { grid-template-columns: minmax(0, 1fr); } h1 { overflow-wrap: anywhere; } h3 { font-size: 14px; margin: 0; } .any { overflow-wrap: anywhere; }',
})
export class FindingPage {
  private readonly api = inject(Api); private readonly ui = inject(Ui); private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>(); readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly alarm = alarm; readonly statuses = FINDING_STATUS; readonly kinds = CATEGORIES; readonly tools = TOOLS;
  private readonly path = computed(() => `projects/${this.pid()}/security/findings/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Finding>(params) });

  explain(f: Finding): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), { task: 'security_finding', vulnerabilityId: f.id }); }
  async move(f: Finding): Promise<void> {
    const until = f.next.includes('accepted');
    if (await this.ui.form({
      title: 'Change status', action: 'Change status', text: 'Only a new scan marks a finding as gone.',
      fields: [{ name: 'status', label: 'New status', type: 'select', options: f.next.map((value) => ({ value, label: FINDING_STATUS[value]! })) }, { name: 'note', label: 'Note', type: 'textarea', hint: 'Needed for resolved, risk accepted and false positive' }, ...(until ? [{ name: 'acceptedUntil', label: 'Risk accepted until', hint: 'Only for an accepted risk, such as 2027-06-30' }] : [])],
      form: new FormGroup({ status: control(f.next[0]!, Validators.required), note: control(''), ...(until && { acceptedUntil: control('', Validators.pattern(/^\d{4}-\d\d-\d\d$/)) }) }),
      submit: ({ acceptedUntil, ...v }) => this.api.send('PATCH', this.path(), { ...v, ...(v['status'] === 'accepted' && acceptedUntil && { acceptedUntil }) }),
    })) this.data.reload();
  }
  async note(): Promise<void> {
    if (await this.ui.form({ title: 'Add note', action: 'Add note', fields: [{ name: 'note', label: 'Note', type: 'textarea' }], form: new FormGroup({ note: control('', Validators.required) }), submit: (v) => this.api.send('PATCH', this.path(), v) })) this.data.reload();
  }
  async assign(f: Finding): Promise<void> {
    let people;
    try { people = await assignees(this.api, this.pid()); } catch (e) { this.ui.toast(errorText(e)); return; }
    if (await this.ui.form({ title: 'Assign finding', action: 'Assign', fields: [{ name: 'person', label: 'Person', type: 'select', options: [{ value: '', label: 'Nobody' }, ...people] }], form: new FormGroup({ person: control(f.assignedTo ?? '') }),
      submit: (v) => this.api.send('PATCH', this.path(), { assignedTo: v['person'] || null }) })) this.data.reload();
  }
  async retest(f: Finding): Promise<void> {
    let made: { id: string; jobId: string | null } | undefined;
    const attacks = ['web_active', 'api'].includes(f.lastScanKind);
    let extra: object | undefined;
    if (attacks || f.lastScanKind === 'web') {
      const production = await this.api.get<{ permits: { baseUrl: string; kind: string }[] }>(`projects/${this.pid()}/security/overview`).then((o) => o.permits.some((p) => p.kind === 'production' && p.baseUrl.startsWith(f.target)), () => false);
      extra = await confirmScan(this.ui, this.session, attacks, production, f.target);
    } else extra = {};
    if (extra && await this.ui.run(async () => { made = await this.api.send('POST', `${this.path()}/retest`, extra); }, attacks && !this.session.can('security.approve') ? 'An Admin Tester was asked for approval' : 'Scan started') && made) void this.router.navigate(['/p', this.pid(), 'security', 'scans', made.id]);
  }
}
