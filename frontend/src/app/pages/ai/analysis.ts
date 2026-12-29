import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, OnDestroy, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, LEVELS, Session, tone } from '../../core/api';
import { CodeEditor } from '../../core/code-editor';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';
import { startRun } from '../auto/jobs';
import { askAi, TASKS } from './ai';

interface TestCase { title: string; technique: string; preconditions: string; testData: string; priority: string; criteria: number[]; steps: { action: string; expectedResult: string }[] }
interface Draft { path: string; code: string }
interface Suggestion { id: string; kind: 'test_case' | 'script'; content: any; edited: boolean; status: string; decidedBy: string | null; decidedAt: string | null; testCaseId: string | null; testCaseNumber: number | null; fileId: string | null }
interface Detail {
  id: string; number: number; task: string; title: string; status: string; origin: string; progress: string; error: string; model: string; createdBy: string; createdAt: string; startedAt: string | null; finishedAt: string | null;
  cancelRequested: boolean; request: { task: string; text?: string } & Record<string, unknown>; output: any; requirementId: string | null; testCaseId: string | null; defectId: string | null; vulnerabilityId: string | null; jobId: string | null; suggestions: Suggestion[];
}
interface Call { step: string; model: string; prompt: string; response: string; promptTokens: number; responseTokens: number; durationMs: number; outcome: string; at: string }

const CATEGORY: Record<string, string> = {
  application_defect: 'Defect in the application', test_script: 'Problem in the test script', test_data: 'Test data', environment: 'Environment', timing: 'Timing', unknown: 'Not clear from the data',
};
/** One step per line, action and expected result separated by "=>". */
const stepsText = (steps: TestCase['steps']): string => steps.map((s) => `${s.action} => ${s.expectedResult}`).join('\n');
const textSteps = (text: string): TestCase['steps'] => text.split('\n').filter((l) => l.trim()).map((l) => { const [action, ...rest] = l.split('=>'); return { action: action!.trim(), expectedResult: rest.join('=>').trim() }; });

@Component({
  selector: 'q-analysis', imports: [RouterLink, DatePipe, MatButtonModule, MatProgressBarModule, CodeEditor], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'ai']">AI Intelligence</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let a = data.value();
      <div class="head"><h1>AI-{{ a.number }} {{ a.title }}</h1><div class="actions">
        @if (!a.finishedAt) { <button matButton="outlined" [disabled]="a.cancelRequested" (click)="cancel()">{{ a.cancelRequested ? 'Stopping' : 'Cancel' }}</button> }
        @else { <button matButton="outlined" (click)="again(a)">Ask again</button> }</div></div>
      <section class="panel">
        @if (!a.finishedAt) { <mat-progress-bar mode="indeterminate" aria-label="The AI is working" /> }
        <div class="body"><dl class="facts">
          <div><dt>Status</dt><dd aria-live="polite"><span class="tag" [class]="tone(a.status)">{{ label(a.status) }}</span> {{ progress() || a.progress }}</dd></div>
          <div><dt>Type</dt><dd>{{ tasks[a.task] }}</dd></div><div><dt>Model</dt><dd>{{ a.model }}, on this server</dd></div>
          <div><dt>Asked</dt><dd>{{ a.createdAt | date: 'medium' }}, {{ a.createdBy }}{{ a.origin === 'editor' ? ', from the editor' : '' }}</dd></div>
          @if (subject(a); as s) { <div><dt>About</dt><dd><a [routerLink]="s.link">{{ s.label }}</a></dd></div> }
        </dl>
        @if (a.error) { <p role="alert" class="bad">{{ a.error }}</p> }
        @if (a.request.text && a.request.text !== a.title) { <p class="pre">{{ a.request.text }}</p> }
        @if (a.status === 'completed') { <p class="muted">Written by a local AI model. Check it before you rely on it.</p> }</div></section>

      @if (a.output; as o) {
        @switch (a.task) {
          @case ('requirement_analysis') {
            <section class="panel"><div class="body"><p>{{ o.summary }}</p>
              @if (o.ambiguities.length) { <div><h2>Unclear parts</h2><ul>@for (x of o.ambiguities; track $index) { <li>“{{ x.quote }}”<br>{{ x.question }}</li> }</ul></div> }
              @if (o.missing.length) { <div><h2>Not covered</h2><ul>@for (x of o.missing; track $index) { <li>{{ x }}</li> }</ul></div> }
              @if (o.risks.length) { <div><h2>Risks</h2><ul>@for (x of o.risks; track $index) { <li>{{ x.risk }} <span class="tag" [class]="tone(x.level)">{{ label(x.level) }}</span></li> }</ul></div> }
              @if (o.suggested_criteria.length) { <div><h2>Acceptance criteria to consider</h2><ul>@for (x of o.suggested_criteria; track $index) { <li>{{ x }}</li> }</ul></div> }
              <div class="actions"><button matButton="filled" (click)="generate(a)">Generate test cases</button></div></div></section>
          }
          @case ('failure_analysis') {
            <section class="panel"><div class="body">
              <dl class="facts"><div><dt>Likely cause</dt><dd>{{ category[o.category] }}</dd></div><div><dt>Confidence of the model</dt><dd>{{ label(o.confidence) }}</dd></div></dl>
              <p>{{ o.cause }}</p>
              @if (o.evidence.length) { <div><h2>Evidence from the run</h2>@for (x of o.evidence; track $index) { <pre>{{ x }}</pre> }</div> }
              @else { <p class="bad">The model could not point to a line in the run that shows this, so treat it as a guess.</p> }
              <div><h2>Next steps</h2><ol>@for (x of o.next_steps; track $index) { <li>{{ x }}</li> }</ol></div></div></section>
          }
          @case ('security_finding') {
            <section class="panel"><div class="body"><p class="muted">These are suggestions of the AI. What the scanner found is on the page of the finding.</p>
              <div><h2>In plain words</h2><p>{{ o.explanation }}</p></div><div><h2>What could happen</h2><p>{{ o.impact }}</p></div>
              <div><h2>Suggested repair</h2><ol>@for (x of o.steps; track $index) { <li>{{ x }}</li> }</ol></div><div><h2>How to check the repair</h2><ul>@for (x of o.checks; track $index) { <li>{{ x }}</li> }</ul></div>
              @if (o.could_be_false_positive) { <p>{{ o.false_positive_reason }}</p> }
              @if (o.problems.length) { <div class="bad">Check these statements, because the finding does not contain them:<ul>@for (x of o.problems; track $index) { <li>{{ x }}</li> }</ul></div> }</div></section>
          }
          @case ('defect_triage') {
            <section class="panel"><div class="body">
              <dl class="facts"><div><dt>Suggested severity</dt><dd><span class="tag" [class]="tone(o.severity)">{{ label(o.severity) }}</span></dd></div><div class="wide"><dt>Reason</dt><dd>{{ o.severity_reason }}</dd></div><div class="wide"><dt>Possible cause</dt><dd>{{ o.possible_cause }}</dd></div></dl>
              <div><h2>Similar defects</h2>@for (x of o.comparisons; track x.defectId) {
                <p><a [routerLink]="['/p', pid(), 'defects', x.defectId]">{{ x.label }} {{ x.title }}</a> <span class="tag" [class.bad]="x.sameProblem">{{ x.sameProblem ? 'Probably the same problem' : 'Different problem' }}</span><br><span class="muted">{{ x.reason }}</span></p>
              } @empty { <p>No similar defect found.</p> }</div></div></section>
          }
          @case ('assistant') { <section class="panel"><div class="body"><p class="answer">{{ o.answer }}</p></div></section> }
          @case ('command') {
            @if (o.proposal; as p) {
              <section class="panel"><header><h2>Proposed tests</h2>@if (p.tests.length && session.can('automation.run')) { <button matButton="filled" (click)="run(p.tests)">Run {{ p.tests.length === 1 ? 'this test' : 'these ' + p.tests.length + ' tests' }}</button> }</header>
                @if (o.platform === 'android') { <p class="body bad">Commands in words start only browser tests, and these are browser tests. Start Android tests on the page Android Testing.</p> }
                <table class="t"><tbody>@for (t of p.tests; track t.id) { <tr><td><a [routerLink]="['/p', pid(), 'scripts', t.id]">{{ t.path }}</a></td><td class="muted">{{ t.reason }}</td></tr> }
                  @empty { <tr><td class="empty">No approved test matches{{ o.kind === 'any' ? '' : ' with the tag ' + o.kind }}.</td></tr> }</tbody></table>
                @if (p.withoutTests.length) { <p class="body">No approved test was found for: {{ p.withoutTests.join(', ') }}</p> }</section>
            } @else { <section class="panel"><p class="body">{{ other(o.action) }}</p></section> }
          }
          @case ('api_scenarios') { @if (o.uncovered.length) { <p>Acceptance criteria without a scenario: {{ o.uncovered.join(', ') }}</p> } }
          @case ('test_generation') { @if (o.uncovered.length) { <p>Acceptance criteria without a suggested case: {{ o.uncovered.join(', ') }}</p> } }
        }
      }
      @for (s of a.suggestions; track s.id) {
        <section class="panel"><header><h2>{{ s.kind === 'script' ? s.content.path : s.content.title }}</h2>
          <div class="actions">
            @if (s.status === 'proposed') {
              <button matButton (click)="reject(s)">Reject</button>
              @if (s.kind === 'test_case') { <button matButton="outlined" (click)="edit(s)">Edit</button> }
              @else if (edited(s)) { <button matButton="outlined" (click)="saveCode(s)">Save changes</button> }
              <button matButton="filled" (click)="accept(s)">{{ s.kind === 'script' ? 'Accept as draft script' : 'Accept as draft test case' }}</button>
            } @else { <span class="tag" [class]="s.status === 'accepted' ? 'ok' : ''">{{ label(s.status) }}</span> }</div></header>
          @if (s.status !== 'proposed') { <p class="body muted">{{ s.decidedBy }}, {{ s.decidedAt | date: 'medium' }}{{ s.edited ? ', edited before' : '' }}
            @if (s.testCaseId) { <a [routerLink]="['/p', pid(), 'test-cases', s.testCaseId]">Open TC-{{ s.testCaseNumber }}</a> } @if (s.fileId) { <a [routerLink]="['/p', pid(), 'scripts', s.fileId]">Open script</a> }</p> }
          @if (s.kind === 'script') {
            @if (a.output.problems.length) { <div class="body bad"><div>Check before you accept:<ul>@for (p of a.output.problems; track $index) { <li>{{ p }}</li> }</ul></div></div> }
            <q-code [value]="code()[s.id] ?? s.content.code" (valueChange)="keep(s.id, $event)" [readOnly]="s.status !== 'proposed'" label="Suggested script" [path]="s.content.path" />
            @for (f of s.content.files ?? []; track f.path) { <h3 class="file">{{ f.path }}</h3><q-code [value]="code()[s.id + f.path] ?? f.code" (valueChange)="keep(s.id + f.path, $event)" [readOnly]="s.status !== 'proposed'" [label]="f.path" [path]="f.path" /> }
          } @else {
            <div class="body"><dl class="facts"><div><dt>Technique</dt><dd>{{ label(s.content.technique) }}</dd></div><div><dt>Priority</dt><dd>{{ label(s.content.priority) }}</dd></div>
                <div><dt>Checks criteria</dt><dd>{{ s.content.criteria?.length ? s.content.criteria.join(', ') : 'None named' }}</dd></div></dl>
              @if (s.content.preconditions) { <p class="pre">Preconditions: {{ s.content.preconditions }}</p> } @if (s.content.testData) { <p class="pre">Test data: {{ s.content.testData }}</p> }
              <table class="t"><thead><tr><th>Step</th><th>Expected result</th></tr></thead><tbody>@for (x of s.content.steps; track $index) { <tr><td>{{ $index + 1 }}. {{ x.action }}</td><td>{{ x.expectedResult }}</td></tr> }</tbody></table></div>
          }
        </section>
      }
      @if (a.finishedAt) {
        <section class="panel"><header><h2>What the model was given</h2><button matButton (click)="audit.set(!audit())">{{ audit() ? 'Hide' : 'Show' }}</button></header>
          @if (audit()) { <div class="body">@for (c of calls.value(); track $index) {
            <details><summary>{{ c.step }} <span class="muted">{{ c.model }}, {{ c.promptTokens }} + {{ c.responseTokens }} tokens, {{ (c.durationMs / 1000).toFixed(1) }} s, {{ label(c.outcome) }}</span></summary><h3>Prompt</h3><pre>{{ c.prompt }}</pre><h3>Answer</h3><pre>{{ c.response }}</pre></details>
          } @empty { <p class="muted">{{ calls.isLoading() ? 'Loading' : 'No model was called.' }}</p> }</div> }</section>
      }
    }</div>`,
  styles: `
    pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0; padding: 10px 12px; background: var(--q-page); border-radius: 6px; font-size: 12.5px; max-height: 420px; overflow: auto; }
    .answer { white-space: pre-wrap; overflow-wrap: anywhere; } .bad { color: var(--q-bad); } ul, ol { margin: 6px 0 0; padding-left: 22px; } li { margin-bottom: 4px; } summary { cursor: pointer; } h3 { font-size: 13px; margin: 10px 0 0; } .file { margin: 14px 18px 6px; }`,
})
export class AnalysisPage implements OnDestroy {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly tasks = TASKS; readonly category = CATEGORY;
  private readonly path = computed(() => `projects/${this.pid()}/ai/analyses/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Detail>(params) });
  readonly progress = signal('');
  readonly audit = signal(false);
  readonly calls = resource({ params: () => this.audit() ? `${this.path()}/calls` : undefined, loader: ({ params }) => this.api.get<Call[]>(params) });
  /** Unsaved changes to suggested scripts. */
  readonly code = signal<Record<string, string>>({});
  private readonly poll = setInterval(() => { if (!this.live.connected() && !this.data.value()?.finishedAt) this.data.reload(); }, 4000);

  constructor() {
    effect((onCleanup) => {
      const id = this.id();
      onCleanup(this.live.watch({ projectId: this.pid() }, { analysis: (a: { id: string; progress: string }) => {
        if (a.id !== id) return;
        this.progress.set(a.progress);
        if (!a.progress || this.data.value()?.status === 'queued') this.data.reload();
      } }));
    });
  }
  ngOnDestroy(): void { clearInterval(this.poll); }

  subject(a: Detail): { label: string; link: string[] } | undefined {
    const to = (section: string, id: string, text: string) => ({ label: text, link: ['/p', this.pid(), section, id] });
    return a.requirementId ? to('requirements', a.requirementId, 'Requirement') : a.defectId ? to('defects', a.defectId, 'Defect') : a.vulnerabilityId ? { label: 'Security finding', link: ['/p', this.pid(), 'security', 'findings', a.vulnerabilityId] } : a.testCaseId ? to('test-cases', a.testCaseId, 'Test case') : a.jobId ? to('browser-runs', a.jobId, 'Automated run') : undefined;
  }
  other(action: string): string {
    return ({
      generate_test_cases: 'To get test cases, open the requirement and choose Generate test cases.', write_script: 'To get a script, choose Write an automated test on the AI page.',
      analyse_failure: 'To explain a failure, open the automated run and choose Explain failure next to the failed test.',
    } as Record<string, string>)[action] ?? 'This is not a command the AI can prepare. It can propose tests to run.';
  }
  keep(id: string, value: string): void { this.code.update((c) => ({ ...c, [id]: value })); }
  async cancel(): Promise<void> { if (await this.ui.run(() => this.api.send('POST', `${this.path()}/cancel`), 'The request is being stopped')) this.data.reload(); }
  again(a: Detail): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), a.request); }
  generate(a: Detail): Promise<void> { return askAi(this.api, this.ui, this.router, this.pid(), { task: 'test_generation', requirementId: a.requirementId! }); }
  async run(tests: { id: string }[]): Promise<void> {
    const id = await startRun(this.api, this.ui, this.pid(), tests.map((t) => t.id));
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
  async edit(s: Suggestion): Promise<void> {
    const c = s.content as TestCase;
    if (await this.ui.form({
      title: 'Edit suggestion', action: 'Save changes', text: 'What the AI wrote stays on record.',
      form: new FormGroup({ title: control(c.title, Validators.required, Validators.maxLength(300)), priority: control(c.priority), preconditions: control(c.preconditions), testData: control(c.testData), steps: control(stepsText(c.steps), Validators.required) }),
      fields: [{ name: 'title', label: 'Title' }, { name: 'priority', label: 'Priority', type: 'select', options: LEVELS }, { name: 'preconditions', label: 'Preconditions', type: 'textarea' }, { name: 'testData', label: 'Test data', type: 'textarea' },
        { name: 'steps', label: 'Steps', type: 'textarea', hint: 'One step per line: action => expected result' }],
      submit: (v) => this.api.send('PATCH', this.suggestion(s), { content: { ...v, steps: textSteps(v['steps']) } }),
    })) this.data.reload();
  }
  /** The suggested files with the changes made on this page. */
  private script(s: Suggestion): { path: string; code: string; files?: Draft[] } {
    const now = this.code();
    const files = (s.content.files as Draft[] | undefined)?.map((f) => ({ path: f.path, code: now[s.id + f.path] ?? f.code }));
    return { path: s.content.path, code: now[s.id] ?? s.content.code, ...(files && { files }) };
  }
  edited(s: Suggestion): boolean { const now = this.script(s); return now.code !== s.content.code || !!now.files?.some((f, i) => f.code !== s.content.files[i].code); }
  async saveCode(s: Suggestion): Promise<void> {
    if (await this.ui.run(() => this.api.send('PATCH', this.suggestion(s), { content: this.script(s) }), 'Changes saved')) this.data.reload();
  }
  async accept(s: Suggestion): Promise<void> {
    if (s.kind === 'test_case') { await this.decide(s, 'accepted', 'Draft test case created'); return; }
    if (await this.ui.form({
      title: 'Accept as draft script', action: 'Create draft script', text: 'Read the script first. It can run on your servers once someone starts it.', form: new FormGroup({ path: control(s.content.path, Validators.required) }), fields: [{ name: 'path', label: 'File', hint: 'For example tests/login.spec.ts' }],
      submit: async (v) => {
        await this.api.send('PATCH', this.suggestion(s), { content: { ...this.script(s), path: v['path'] } });
        await this.api.send('POST', `${this.suggestion(s)}/decision`, { decision: 'accepted' });
      },
    })) this.data.reload();
  }
  reject(s: Suggestion): Promise<void> { return this.decide(s, 'rejected', 'Suggestion rejected'); }
  private suggestion(s: Suggestion): string { return `projects/${this.pid()}/ai/suggestions/${s.id}`; }
  private async decide(s: Suggestion, decision: string, done: string): Promise<void> {
    if (await this.ui.run(() => this.api.send('POST', `${this.suggestion(s)}/decision`, { decision }), done)) this.data.reload();
  }
}
