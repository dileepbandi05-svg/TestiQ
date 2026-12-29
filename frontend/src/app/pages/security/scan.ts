import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Session, tone } from '../../core/api';
import { EvidencePanel } from '../../core/evidence';
import { Column, List } from '../../core/list';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';
import { alarm, FINDING_STATUS, SCANS, scanStatus } from './security';

interface Scan {
  id: string; number: number; kind: string; active: boolean; target: string; state: string; decision: string; createdAt: string; jobId: string | null; jobNumber: number | null; status: string | null; error: string | null; finishedAt: string | null; requestedBy: string | null; decidedBy: string | null;
  summary: { tools: Record<string, string>; found: number; new: number; reopened: number; gone: number; components: number | null; failOn: string; addresses?: number; commit?: string; complete?: boolean } | null;
  settings: { exclude?: string[]; minutes?: number; openApiPath?: string; header?: { name: string; secret: string } };
}

@Component({
  selector: 'q-scan', imports: [List, DatePipe, RouterLink, MatButtonModule, MatProgressBarModule, EvidencePanel], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'security']">Security testing</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let s = data.value();
      <div class="head"><h1>SCAN-{{ s.number }} {{ s.target }}</h1><div class="actions">
        @if (s.state === 'requested' && session.can('security.approve')) { <button matButton="outlined" (click)="reject()">Reject</button><button matButton="filled" (click)="approve(s)">Approve and start</button> }
        @if (s.jobId) { <a matButton="outlined" [routerLink]="['/p', pid(), 'security-tests', 'runs', s.jobId]">Open the run and its log</a> }</div></div>
      <section class="panel">@if (s.jobId && !s.finishedAt) { <mat-progress-bar mode="indeterminate" aria-label="Scanning" /> }<div class="body">
        @if (s.state === 'requested') { <p role="status">This scan sends attacks. It starts after an Admin Tester approved it.</p> }
        <dl class="facts"><div><dt>Status</dt><dd aria-live="polite"><span class="tag" [class]="tone(status(s))">{{ label(status(s)) }}</span></dd></div><div><dt>Kind</dt><dd>{{ kinds[s.kind] }}</dd></div>
          <div><dt>Requested</dt><dd>{{ s.createdAt | date: 'medium' }}, {{ s.requestedBy }}</dd></div>
          @if (s.decidedBy && s.active) { <div><dt>{{ s.state === 'rejected' ? 'Rejected by' : 'Approved by' }}</dt><dd>{{ s.decidedBy }}{{ s.decision ? ': ' + s.decision : '' }}</dd></div> }
          @if (s.active) { <div><dt>Longest attack</dt><dd>{{ s.settings.minutes ?? 15 }} minutes</dd></div> }
          @if (s.settings.openApiPath) { <div><dt>OpenAPI document</dt><dd>{{ s.settings.openApiPath }}</dd></div> }
          @if (s.settings.header; as h) { <div><dt>Signed in with</dt><dd>{{ h.name }} from the secret {{ h.secret }}</dd></div> }
          @if (s.settings.exclude?.length) { <div><dt>Left out</dt><dd>{{ s.settings.exclude!.join(', ') }}</dd></div> }</dl>
        @if (s.error) { <p role="alert" class="pre bad">{{ s.error }}</p> }</div></section>
      @if (s.summary; as r) {
        <section class="panel"><header><h2>Result</h2></header><div class="body"><dl class="facts">
          <div><dt>Found</dt><dd class="big">{{ r.found }}</dd></div><div><dt>New</dt><dd class="big">{{ r.new }}</dd></div><div><dt>Back again</dt><dd class="big">{{ r.reopened }}</dd></div><div><dt>Verified as gone</dt><dd class="big">{{ r.gone }}</dd></div>
          @if (r.components !== null) { <div><dt>Libraries and packages</dt><dd class="big">{{ r.components }}</dd></div> } @if (r.addresses) { <div><dt>Addresses opened</dt><dd class="big">{{ r.addresses }}</dd></div> }</dl>
          @if (r.complete === false) { <p>The time was used up before every attack was tried, so more weaknesses can exist. What was not found is not marked as gone.</p> }
          <p class="muted">Fails from severity {{ r.failOn }}. Scanned with {{ tools(r.tools) }}{{ r.commit ? ', commit ' + r.commit.slice(0, 12) : '' }}. A scan without findings does not prove that the target is safe.</p></div></section>
        <h2>Findings last seen in this scan</h2>
        <q-list [path]="'projects/' + pid() + '/security/findings?scanId=' + s.id" [columns]="columns" empty="None. A newer scan may have seen them too, then they are listed there." />
      }
      @if (s.jobId && s.finishedAt) { <q-evidence [projectId]="pid()" [jobId]="s.jobId" /> }
    }</div>`,
  styles: '.page { grid-template-columns: minmax(0, 1fr); } .big { font-size: 22px; font-weight: 620; } .bad { color: var(--q-bad); } h1 { overflow-wrap: anywhere; }',
})
export class ScanPage {
  private readonly api = inject(Api); private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>(); readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly kinds = SCANS; readonly status = scanStatus;
  private readonly path = computed(() => `projects/${this.pid()}/security/scans/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Scan>(params) });
  readonly columns: Column[] = [{ label: 'Number', value: (r) => `VUL-${r.number}` }, { label: 'Finding', value: 'title', link: (r) => ['/p', this.pid(), 'security', 'findings', r.id] }, { label: 'Severity', value: 'severity', tag: true, tone: alarm }, { label: 'Where', value: 'location' }, { label: 'Status', value: 'status', tag: true, tone: alarm, names: FINDING_STATUS }];
  constructor() {
    const live = inject(Live);
    effect((clean) => clean(live.watch({ projectId: this.pid() }, { job: (j: { id: string }) => { if (j.id === this.data.value()?.jobId) this.data.reload(); } })));
  }
  tools(t: Record<string, string>): string { return Object.entries(t).map(([name, version]) => `${name} ${version}`).join(', '); }
  async approve(s: Scan): Promise<void> {
    if (await this.ui.confirm('Approve this attack?', `Real attacks are sent to ${s.target}. They fill in forms, so they create and change data there, and they can slow the application down.`, 'Approve and start')
      && await this.ui.run(() => this.api.send('POST', `${this.path()}/decision`, { approve: true }), 'Scan started')) this.data.reload();
  }
  async reject(): Promise<void> {
    if (await this.ui.form({ title: 'Reject this scan', action: 'Reject', fields: [{ name: 'note', label: 'Reason', type: 'textarea' }], form: new FormGroup({ note: control('', Validators.required) }), submit: (v) => this.api.send('POST', `${this.path()}/decision`, { approve: false, ...v }) })) this.data.reload();
  }
}
