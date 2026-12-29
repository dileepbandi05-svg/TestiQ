import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Session } from '../../core/api';
import { Ui } from '../../core/ui';

interface Scenario { name: string; kind: 'positive' | 'negative'; groups: string[]; before?: { endpoint: string }[]; auth?: string; path?: Record<string, string>; query?: Record<string, string>; body?: unknown; status: number[]; schema?: string }
interface Detail {
  id: string; method: string; path: string; name: string; area: string; secured: boolean; statuses: number[]; payload: unknown; scenarios: Scenario[]; notes: string[];
  definition: { parameters: { name: string; in: string; required: boolean; schema: { type?: string } }[]; answers: Record<string, { description: string }> };
  recentCalls: { jobId: string; jobNumber: number; title: string; status: number; durationMs: number; at: string }[];
}

@Component({
  selector: 'q-api-endpoint', imports: [DatePipe, RouterLink, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'api-automation']">API automation</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let e = data.value();
      <div class="head"><h1>{{ e.method }} {{ e.path }}</h1>@if (session.can('automation.manage')) { <button matButton="filled" (click)="generate(e)">Generate tests</button> }</div>
      <section class="panel"><div class="body"><p>{{ e.name }}</p><dl class="facts"><div><dt>Area</dt><dd>{{ e.area }}</dd></div><div><dt>Sign-in</dt><dd>{{ e.secured ? 'Needed' : 'Not needed' }}</dd></div>
          @if (e.definition.parameters.length) { <div class="wide"><dt>Parameters</dt><dd>@for (p of e.definition.parameters; track p.in + p.name) { {{ p.name }} ({{ p.in }}, {{ p.schema.type ?? 'any' }}{{ p.required ? ', required' : '' }}){{ $last ? '' : ', ' }} }</dd></div> }
          <div class="wide"><dt>Documented answers</dt><dd>@for (s of answers(e); track s) { <div>{{ s }}</div> }</dd></div></dl></div></section>
      @if (e.payload !== null) { <section class="panel"><header><h2>Valid request body</h2></header><div class="body"><pre>{{ show(e.payload) }}</pre></div></section> }
      <section class="panel"><header><h2>Recommended scenarios</h2><span class="muted">From the rules of the OpenAPI document</span></header><div class="scroll"><table class="t"><thead><tr><th>Scenario</th><th>Kind</th><th>Expected answer</th><th>Suites</th></tr></thead><tbody>
        @for (s of e.scenarios; track s.name) { <tr><td>{{ s.name }}@if (s.before?.length) { <br><span class="muted">After {{ s.before![0]!.endpoint }}</span> }</td><td><span class="tag" [class]="s.kind === 'positive' ? 'ok' : ''">{{ label(s.kind) }}</span></td><td>{{ s.status.join(' or ') }}{{ s.schema ? ', and the documented form' : '' }}</td><td>{{ s.groups.join(', ') }}</td></tr> }</tbody></table></div>
        @if (e.notes.length) { <div class="body"><ul>@for (n of e.notes; track n) { <li>{{ n }}</li> }</ul></div> }</section>
      <section class="panel"><header><h2>Latest requests</h2></header>@if (e.recentCalls.length) { <div class="scroll"><table class="t"><thead><tr><th>Test</th><th>Answer</th><th class="num">Time</th><th>Run</th><th>When</th></tr></thead><tbody>
        @for (c of e.recentCalls; track $index) { <tr><td>{{ c.title }}</td><td>{{ c.status }}</td><td class="num">{{ c.durationMs }} ms</td><td><a [routerLink]="['/p', pid(), 'api-automation', 'runs', c.jobId]">JOB-{{ c.jobNumber }}</a></td><td>{{ c.at | date: 'medium' }}</td></tr> }</tbody></table></div> }
        @else { <p class="empty">No test has called this endpoint yet.</p> }</section>
    }</div>`,
  styles: `.page { grid-template-columns: minmax(0, 1fr); } pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; } ul { margin: 0; padding-left: 20px; } h1 { overflow-wrap: anywhere; }`,
})
export class ApiEndpoint {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label;
  readonly data = resource({ params: () => `projects/${this.pid()}/api-automation/endpoints/${this.id()}`, loader: ({ params }) => this.api.get<Detail>(params) });
  answers(e: Detail): string[] { return Object.entries(e.definition.answers).map(([s, a]) => `${s} ${a.description}`.trim()); }
  show(value: unknown): string { return JSON.stringify(value, null, 2); }
  async generate(e: Detail): Promise<void> {
    let made = { created: [] as unknown[], kept: [] as string[] };
    if (await this.ui.run(async () => { made = await this.api.send('POST', `projects/${this.pid()}/api-automation/generate`, { endpointIds: [e.id] }); }, '')) this.ui.toast(made.created.length ? `${made.created.length} draft files created for ${e.area}` : 'All files of this area exist already.');
  }
}
