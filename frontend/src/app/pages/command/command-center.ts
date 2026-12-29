import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Session, tone } from '../../core/api';
import { Live } from '../../core/live';
import { NotificationCenter } from '../../core/notifications';
import { Day, DayChart } from './day-chart';

interface Run { id: string; number: number; title: string; type: string; status: string; error: string; link: string; by: string | null; environment: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; passed: number; failed: number }
interface Center {
  mine: { tests: { id: string; number: number; title: string; kind: string }[]; testsTotal: number; defects: { id: string; number: number; title: string; severity: string; status: string }[] };
  defects: { severity: string; open: number }[];
  automation: null | {
    days: Day[]; running: Run[]; failures: Run[]; drafts: number; requirements: { total: number; covered: number };
    pipelines: { id: string; name: string; status: string | null; runId: string | null; finishedAt: string | null }[];
    schedules: { id: string; name: string; pipeline: string; nextRunAt: string; lastProblem: string }[]; workers: { kind: string; ready: number; busy: number }[];
    security: { open: { severity: string; n: number }[]; requested: number; failOn: string; last: { id: string; number: number; status: string; finishedAt: string } | null };
    latest: { ran: number; failing: number; cases: number; caseFailing: number; caseNotRun: number };
  };
}
const WORKERS = [['browser', 'Browser and visual tests'], ['services', 'API, database and load tests'], ['java', 'API tests in Java'], ['android', 'Android tests'], ['security', 'Security scans']];
const WEIGHT = ['low', 'medium', 'high', 'critical'];
const rate = (days: Day[]) => { const passed = days.reduce((n, d) => n + d.passed, 0), all = passed + days.reduce((n, d) => n + d.failed, 0); return all ? Math.floor(passed / all * 1000) / 10 : null; };

@Component({
  selector: 'q-command-center', imports: [DatePipe, RouterLink, MatProgressBarModule, DayChart], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>Command Center</h1><span class="muted" role="status">{{ live.connected() ? 'Updates by itself' : 'Connecting' }}</span></div>
    @if (data.isLoading() && !shown()) { <mat-progress-bar mode="indeterminate" /> }
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (shown(); as c) {
      <section class="panel" aria-label="Key figures"><dl class="facts body">
        @if (c.automation; as a) {
          <div><dt>Pass rate, last 7 days</dt><dd class="big">{{ week() === null ? 'No results' : week() + '%' }}</dd>@if (change(); as t) { <dd class="muted">{{ t }}</dd> }</div>
          <div><dt>Running now</dt><dd class="big">{{ a.running.length === 10 ? '10 or more' : a.running.length }}</dd></div>
          <div><dt>Release gates not passed</dt><dd class="big" [class.bad]="blocked()">{{ blocked() }} of {{ judged() }}</dd></div>
        }
        <div><dt>Open defects</dt><dd class="big">{{ openDefects() }}</dd>@if (critical()) { <dd class="bad">{{ critical() }} critical</dd> }</div>
        @if (c.automation; as a) { <div><dt>Security findings to deal with</dt><dd class="big">{{ a.security.last || findings() ? findings() : 'Not scanned yet' }}</dd>@if (weak('critical')) { <dd class="bad">{{ weak('critical') }} critical</dd> }</div> }
        @if (c.automation; as a) { <div><dt>Requirements with tests</dt><dd class="big">{{ a.requirements.total ? a.requirements.covered + ' of ' + a.requirements.total : 'None yet' }}</dd></div> }
      </dl></section>

      @if (c.automation; as a) {
        <section class="panel"><header><h2>Release readiness</h2><span class="tag" [class]="ready().tone">{{ ready().text }}</span></header>
          @for (x of checks(); track x.name) { <a class="row" [routerLink]="x.link"><span><b>{{ x.name }}</b><br><span class="muted">{{ x.text }}</span></span><span class="tag" [class]="x.state === 'no' ? 'bad' : x.state === 'yes' ? 'ok' : ''">{{ x.state === 'yes' ? 'Fine' : x.state === 'no' ? 'In the way' : 'Not known' }}</span></a> }
          <p class="body muted">Worked out from the records of this project by fixed rules, not by AI. A person decides on the release.</p></section>
        @if (problems().length) { <section class="panel"><header><h2>Needs attention</h2></header>@for (x of problems(); track x.text) { <a class="row" [routerLink]="x.link"><span>{{ x.text }}</span><span class="muted">{{ x.hint }}</span></a> }</section> }
        <div class="two">
          <section class="panel"><header><h2>Results of the last 14 days</h2></header><div class="body">
            @if (hasResults()) { <q-day-chart [days]="a.days" /> } @else { <p class="empty">No tests have run in the last 14 days.</p> }</div></section>
          <section class="panel"><header><h2>Running now</h2></header>
            @for (j of a.running; track j.id) { <a class="row" [routerLink]="j.link"><span><b>JOB-{{ j.number }}</b> {{ j.title }}<br><span class="muted">{{ j.environment }}{{ j.by ? ', ' + j.by : '' }}</span></span>
              <span class="end"><span class="tag">{{ label(j.status) }}</span>@if (j.passed + j.failed) { <span class="muted">{{ j.passed }} passed, {{ j.failed }} failed</span> }</span></a> } @empty { <p class="empty">Nothing is running.</p> }</section>
        </div>
        <div class="two">
          <section class="panel"><header><h2>Latest failures</h2></header>
            @for (j of a.failures; track j.id) { <a class="row" [routerLink]="j.link"><span><b>JOB-{{ j.number }}</b> {{ j.title }}<br><span class="muted">{{ j.error || j.failed + ' failed, ' + j.passed + ' passed' }}</span></span><span class="muted">{{ j.finishedAt | date: 'd MMM, HH:mm' }}</span></a> }
            @empty { <p class="empty">No failed runs in the last 14 days.</p> }</section>
          <section class="panel"><header><h2>Release gates</h2><a [routerLink]="['/p', pid(), 'pipelines']">Pipelines</a></header>
            @for (l of a.pipelines.slice(0, 8); track l.id) { <a class="row" [routerLink]="l.runId ? ['/p', pid(), 'pipelines', 'runs', l.runId] : ['/p', pid(), 'pipelines', l.id]"><span>{{ l.name }}</span>
              <span class="end">@if (l.status) { <span class="tag" [class]="tone(l.status)">{{ label(l.status) }}</span><span class="muted">{{ l.finishedAt | date: 'd MMM, HH:mm' }}</span> } @else { <span class="muted">Not run yet</span> }</span></a> }
            @empty { <p class="empty">No pipelines yet.</p> }</section>
        </div>
      }
      <div class="two">
        <section class="panel"><header><h2>Assigned to me</h2></header>
          @for (d of c.mine.defects; track d.id) { <a class="row" [routerLink]="['/p', pid(), 'defects', d.id]"><span><b>DEF-{{ d.number }}</b> {{ d.title }}</span><span class="tag" [class]="tone(d.severity)">{{ label(d.severity) }}</span></a> }
          @for (t of c.mine.tests; track t.id) { <a class="row" [routerLink]="['/p', pid(), 'executions', t.id]"><span><b>RUN-{{ t.number }}</b> {{ t.title }}</span><span class="tag">{{ label(t.kind) }}</span></a> }
          @if (c.mine.testsTotal > c.mine.tests.length) { <a class="row" [routerLink]="['/p', pid(), 'executions']"><span>All {{ c.mine.testsTotal }} tests assigned to you</span></a> }
          @if (!c.mine.defects.length && !c.mine.tests.length) { <p class="empty">Nothing is assigned to you.</p> }</section>
        @if (c.automation; as a) {
          <section class="panel"><header><h2>Next planned runs</h2><a [routerLink]="['/p', pid(), 'schedules']">Schedules</a></header>
            @for (s of a.schedules; track s.id) { <div class="row"><span>{{ s.name }}<br><span class="muted">{{ s.pipeline }}</span></span><span class="muted">{{ s.nextRunAt | date: 'EEE, d MMM, HH:mm' }}</span></div> } @empty { <p class="empty">Nothing is planned.</p> }</section>
        }
      </div>
      @if (c.automation) {
        <section class="panel"><header><h2>Workers</h2></header><dl class="facts body">@for (w of workers(); track w.name) { <div><dt>{{ w.name }}</dt><dd [class.muted]="!w.ready">{{ w.text }}</dd></div> }</dl></section>
      }
    }</div>`,
  styles: `
    .big { font-size: 22px; font-weight: 620; } .bad { color: var(--q-bad); } dd { margin: 0; } dt { color: var(--q-muted); font-size: 13px; }
    .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 20px; align-items: start; }
    .row { display: flex; justify-content: space-between; gap: 4px 16px; padding: 10px 18px; color: inherit; text-decoration: none; } .row > :first-child { min-width: 0; overflow-wrap: anywhere; } .row > :last-child { flex: none; max-width: 50%; }
    .row + .row { border-top: 1px solid var(--q-line); } a.row:hover { background: color-mix(in srgb, var(--mat-sys-primary) 6%, transparent); } .row b { font-weight: 600; } .row .tag { align-self: start; }
    .end { display: grid; justify-items: end; gap: 2px; }`,
})
export class CommandCenter {
  private readonly api = inject(Api); private readonly session = inject(Session); private readonly center = inject(NotificationCenter);
  readonly live = inject(Live);
  readonly pid = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  private readonly again = signal(0);
  readonly data = resource({ params: () => ({ pid: this.pid(), again: this.again(), told: this.center.changes() }), loader: async ({ params }) => ({ pid: params.pid, center: await this.api.get<Center>(`projects/${params.pid}/command-center`) }) });
  private readonly last = signal<{ pid: string; center: Center } | null>(null);
  /** Stays on screen while it is loaded again, but never shows another project. */
  readonly shown = computed(() => this.last()?.pid === this.pid() ? this.last()!.center : null);

  readonly week = computed(() => rate(this.shown()?.automation?.days.slice(7) ?? []));
  readonly change = computed(() => {
    const [now, before] = [this.week(), rate(this.shown()?.automation?.days.slice(0, 7) ?? [])];
    if (now === null || before === null) return '';
    const by = Math.round((now - before) * 10) / 10;
    return by === 0 ? 'The same as the week before' : `${Math.abs(by)} points ${by > 0 ? 'better' : 'worse'} than the week before`;
  });
  readonly hasResults = computed(() => this.shown()?.automation?.days.some((d) => d.passed + d.failed) ?? false);
  readonly openDefects = computed(() => this.shown()?.defects.reduce((n, d) => n + d.open, 0) ?? 0);
  readonly critical = computed(() => this.shown()?.defects.find((d) => d.severity === 'critical')?.open ?? 0);
  readonly judged = computed(() => this.shown()?.automation?.pipelines.filter((l) => l.status && l.status !== 'running').length ?? 0);
  readonly blocked = computed(() => this.shown()?.automation?.pipelines.filter((l) => ['failed', 'error'].includes(l.status ?? '')).length ?? 0);
  readonly workers = computed(() => WORKERS.map(([kind, name]) => {
    const w = this.shown()?.automation?.workers.find((x) => x.kind === kind);
    return { name: name!, ready: !!w, text: !w ? 'Not running' : w.busy ? `${w.busy} of ${w.ready} busy` : 'Ready' };
  }));
  readonly problems = computed(() => {
    const c = this.shown(), a = c?.automation, p = `/p/${this.pid()}`;
    if (!a) return [];
    const none = (kind: string) => !a.workers.some((w) => w.kind === kind);
    const kindOf = (type: string) => type === 'security.run' ? 'security' : type === 'java.run' ? 'java' : type === 'android.run' ? 'android' : /^(api|database|performance)\./.test(type) ? 'services' : 'browser';
    return [
      ...(this.critical() ? [{ text: `${this.critical()} critical ${this.critical() === 1 ? 'defect is' : 'defects are'} open`, hint: 'Defects', link: `${p}/defects` }] : []),
      ...(this.weak('critical') ? [{ text: `${this.weak('critical')} critical security ${this.weak('critical') === 1 ? 'finding is' : 'findings are'} open`, hint: 'Security Testing', link: `${p}/security` }] : []),
      ...(a.security.requested ? [{ text: `${a.security.requested} security ${a.security.requested === 1 ? 'scan waits' : 'scans wait'} for the approval of an Admin Tester`, hint: 'Security Testing', link: `${p}/security` }] : []),
      ...a.running.filter((j) => j.status === 'queued' && none(kindOf(j.type))).slice(0, 1).map((j) => ({ text: `JOB-${j.number} waits, because its worker is not running`, hint: 'Start the worker', link: j.link })),
      ...a.schedules.filter((s) => s.lastProblem).map((s) => ({ text: `${s.name}: ${s.lastProblem}`, hint: 'Schedules', link: `${p}/schedules` })),
      ...(a.drafts ? [{ text: `${a.drafts} ${a.drafts === 1 ? 'script waits' : 'scripts wait'} for approval`, hint: 'Automation', link: `${p}/scripts` }] : []),
      ...(a.requirements.total > a.requirements.covered ? [{ text: `${a.requirements.total - a.requirements.covered} ${a.requirements.total - a.requirements.covered === 1 ? 'requirement has' : 'requirements have'} no approved test case`, hint: 'Requirements', link: `${p}/requirements` }] : []),
    ];
  });

  weak(severity: string): number { return this.shown()?.automation?.security.open.find((o) => o.severity === severity)?.n ?? 0; }
  readonly findings = computed(() => this.shown()?.automation?.security.open.reduce((n, o) => n + o.n, 0) ?? 0);
  /** What has to be true for a release. "Not known" is never shown as fine. */
  readonly checks = computed((): { name: string; text: string; state: 'yes' | 'no' | 'unknown'; link: string }[] => {
    const c = this.shown(), a = c?.automation, p = `/p/${this.pid()}`;
    if (!a) return [];
    const { security: s, latest: l, requirements: r } = a, open = r.total - r.covered;
    const against = WEIGHT.slice(WEIGHT.indexOf(s.failOn)).reduce((n, x) => n + this.weak(x), 0);
    const old = s.last ? Math.floor((Date.now() - Date.parse(s.last.finishedAt)) / 86_400_000) : 0;
    const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    return [
      { name: 'Release gates', link: `${p}/pipelines`, state: this.blocked() ? 'no' : this.judged() ? 'yes' : 'unknown', text: this.blocked() ? `${count(this.blocked(), 'gate', 'gates')} not passed` : this.judged() ? `${count(this.judged(), 'gate', 'gates')} passed` : 'No pipeline has run yet' },
      { name: 'Automated tests', link: `${p}/browser-runs`, state: l.failing ? 'no' : l.ran ? 'yes' : 'unknown', text: l.failing ? `${l.failing} of ${l.ran} failed at the last run` : l.ran ? `${l.ran === 1 ? 'The only one' : `All ${l.ran}`} that ran in the last 30 days passed` : 'Nothing ran in the last 30 days' },
      { name: 'Test cases', link: `${p}/test-cases`, state: l.caseFailing ? 'no' : l.cases && !l.caseNotRun ? 'yes' : 'unknown', text: !l.cases ? 'No approved test case' : l.caseFailing ? `${l.caseFailing} of ${l.cases} failed or were blocked at the last run` : l.caseNotRun ? `${l.caseNotRun} of ${l.cases} never ran` : `All ${l.cases} passed at the last run or were skipped` },
      { name: 'Critical defects', link: `${p}/defects`, state: this.critical() ? 'no' : 'yes', text: this.critical() ? `${this.critical()} open` : 'None open' },
      { name: 'Requirements', link: `${p}/requirements`, state: !r.total ? 'unknown' : open ? 'no' : 'yes', text: !r.total ? 'No requirements recorded' : open ? `${open} of ${r.total} have no approved test case` : `All ${r.total} have approved test cases` },
      { name: 'Security', link: `${p}/security`, state: against ? 'no' : s.last && old <= 30 ? 'yes' : 'unknown', text: against ? `${count(against, 'finding', 'findings')} of severity ${s.failOn}${s.failOn === 'critical' ? '' : ' or higher'} open` : !s.last ? 'Not scanned yet' : old > 30 ? `The last scan was ${old} days ago` : 'No open finding that is against the rules' },
    ];
  });
  readonly ready = computed(() => {
    const all = this.checks(), bad = all.filter((x) => x.state === 'no').length, unknown = all.filter((x) => x.state === 'unknown').length;
    return bad ? { text: `Not ready, ${bad} in the way`, tone: 'bad' } : unknown ? { text: `${unknown} not known`, tone: '' } : { text: 'Nothing in the way', tone: 'ok' };
  });

  constructor() {
    effect(() => { if (this.data.hasValue()) { const value = this.data.value(); untracked(() => this.last.set(value)); } });
    let wait: ReturnType<typeof setTimeout> | undefined;
    // Runs report often. One request in two seconds is enough.
    const soon = () => { wait ??= setTimeout(() => { wait = undefined; this.again.update((n) => n + 1); }, 2000); };
    effect((clean) => { const projectId = this.pid(); if (this.session.can('automation.view')) clean(untracked(() => this.live.watch({ projectId }, { job: soon }))); });
    const timer = setInterval(() => { if (!document.hidden) this.again.update((n) => n + 1); }, 60_000);
    inject(DestroyRef).onDestroy(() => { clearInterval(timer); clearTimeout(wait); });
  }
}
