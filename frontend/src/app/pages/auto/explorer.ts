import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, resource, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, Page, Session, tone } from '../../core/api';
import { Column, List } from '../../core/list';
import { Ui } from '../../core/ui';
import { createPageObject } from './framework';
import { startExploration } from './jobs';

interface Version { id: string; number: number; label: string; environmentName: string | null; signedIn: boolean; truncated: boolean; createdAt: string; jobId: string; pageCount: number; componentCount: number }
interface Part { kind: string; name: string; locator: string; details: Record<string, unknown> }
interface MapNode { id: string; route: string; url: string; title: string; httpStatus: number | null; depth: number; requiresLogin: boolean; requests: { method: string; path: string; status: number | null }[]; consoleErrors: string[]; components: Part[] }
interface Detail extends Version { pages: MapNode[]; links: { from: string; to: string; label: string }[] }
interface Difference { route: string; change: string; added: string[]; removed: string[] }
const versionName = (v: Version) => `Map ${v.number}${v.label ? `, version ${v.label}` : ''}`;

@Component({
  selector: 'q-explorer', imports: [List, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Application Explorer</h1>@if (session.can('automation.run')) { <button matButton="filled" (click)="start()">Explore application</button> }</div>
    <q-list [path]="'projects/' + pid() + '/application-versions'" [columns]="columns" empty="No map yet. The explorer opens the application's pages in a real browser and lists what they contain." /></div>`,
})
export class Explorer {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  private readonly date = new DatePipe('en');
  readonly columns: Column[] = [
    { label: 'Map', value: (r) => versionName(r), link: (r) => ['/p', this.pid(), 'application-map', r.id] }, { label: 'Environment', value: 'environmentName' }, { label: 'Pages', value: (r) => String(r.pageCount) },
    { label: 'Components', value: (r) => String(r.componentCount) }, { label: 'Signed in', value: (r) => r.signedIn ? 'Yes' : 'No' }, { label: 'Explored', value: (r) => this.date.transform(r.createdAt, 'medium') },
  ];
  async start(): Promise<void> {
    const id = await startExploration(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'browser-runs', id]);
  }
}

const BOX = { width: 190, height: 44, gapX: 90, gapY: 16 };

@Component({
  selector: 'q-map', imports: [RouterLink, DatePipe, MatButtonModule, MatFormFieldModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'application-map']">All maps</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let v = data.value();
      <div class="head"><div><h1>{{ versionName(v) }}</h1>
          <p class="muted">{{ v.pageCount }} pages, {{ v.componentCount }} components, {{ v.environmentName ?? 'deleted environment' }}, {{ v.createdAt | date: 'medium' }}, {{ v.signedIn ? 'signed in' : 'not signed in' }}</p></div>
        <a matButton="outlined" [routerLink]="['/p', pid(), 'browser-runs', v.jobId]">Log and screenshots</a></div>
      @if (v.truncated) { <p>The page or depth limit was reached, so this map is not complete.</p> }
      <section class="panel"><header><h2>Pages and links</h2><span class="muted">Select a page to see what it contains</span></header>
        <div class="scroll"><svg [attr.width]="graph().width" [attr.height]="graph().height" role="group" aria-label="Pages and the links between them">
          @for (l of graph().links; track $index) { <path [attr.d]="l.path" [class.on]="l.from === selected()?.id || l.to === selected()?.id"><title>{{ l.label }}</title></path> }
          @for (n of graph().nodes; track n.page.id) {
            <g [attr.transform]="'translate(' + n.x + ',' + n.y + ')'" role="button" tabindex="0" [class.on]="n.page.id === selected()?.id" [attr.aria-pressed]="n.page.id === selected()?.id"
               [attr.aria-label]="n.page.route + ', ' + n.page.title" (click)="chosen.set(n.page.id)" (keydown.enter)="chosen.set(n.page.id)">
              <rect width="190" height="44" rx="8" /><text x="12" y="19">{{ short(n.page.route) }}</text><text x="12" y="34" class="sub">{{ short(n.page.title) }}</text></g>
          }</svg></div></section>
      @if (selected(); as p) {
        <section class="panel"><header><h2>{{ p.route }}</h2><span class="muted">{{ p.title }}</span>@if (session.can('automation.manage')) { <button matButton="outlined" (click)="pageObject(p)">Create page object</button> }</header>
          <div class="body"><dl class="facts"><div><dt>Address</dt><dd class="pre">{{ p.url }}</dd></div><div><dt>Answer</dt><dd>{{ p.httpStatus ?? 'Unknown' }}</dd></div>
            <div><dt>Access</dt><dd>{{ !v.signedIn ? 'Not checked' : p.requiresLogin ? 'Needs sign-in' : 'Public' }}</dd></div></dl>
            @if (p.requests.length) { <div><h3>API requests</h3>@for (r of p.requests; track $index) { <div><code>{{ r.method }} {{ r.path }}</code> <span class="muted">{{ r.status }}</span></div> }</div> }
            @if (p.consoleErrors.length) { <div><h3>Console errors</h3>@for (e of p.consoleErrors; track $index) { <div class="pre bad">{{ e }}</div> }</div> }</div>
          <div class="scroll"><table class="t"><thead><tr><th>Component</th><th>Name</th><th>Locator</th><th>Details</th></tr></thead><tbody>
            @for (c of p.components; track $index) { <tr><td>{{ label(c.kind) }}</td><td>{{ c.name }}</td><td><code>{{ c.locator }}</code></td><td class="muted">{{ details(c) }}</td></tr> }
          </tbody></table></div></section>
      }
      <section class="panel"><header><h2>Changes</h2>
          <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Compare with</mat-label><mat-select [value]="before()" (valueChange)="before.set($event)">
            @for (o of others(); track o.id) { <mat-option [value]="o.id">{{ versionName(o) }}</mat-option> }</mat-select></mat-form-field></header>
        @for (d of differences.value(); track d.route) {
          <div class="body change"><div><span class="tag" [class.ok]="d.change === 'added'" [class.bad]="d.change === 'removed'">{{ label(d.change) }}</span> <b>{{ d.route }}</b></div>
            @if (d.change === 'changed') { @for (a of d.added; track a) { <div>Added {{ a }}</div> } @for (r of d.removed; track r) { <div>Removed {{ r }}</div> } }</div>
        } @empty { <p class="empty">{{ !before() ? 'Explore the application again after a release to see what changed.' : differences.error() ? errorText(differences.error()) : differences.isLoading() ? 'Loading' : 'No page or component changed.' }}</p> }
      </section>
    }</div>`,
  styles: `
    svg { display: block; padding: 18px; } path { fill: none; stroke: var(--q-line); stroke-width: 1.5; } path.on { stroke: var(--mat-sys-primary); stroke-width: 2; }
    g { cursor: pointer; outline: none; } rect { fill: var(--q-page); stroke: var(--q-line); } g.on rect, g:focus-visible rect { stroke: var(--mat-sys-primary); stroke-width: 2; }
    text { fill: currentColor; font-size: 13px; font-weight: 600; } .sub { font-size: 11px; font-weight: 400; fill: var(--q-muted); }
    h3 { font-size: 13px; margin: 0 0 4px; } .bad { color: var(--q-bad); } .change + .change { border-top: 1px solid var(--q-line); } .change { gap: 4px; } mat-form-field { width: 260px; }`,
})
export class MapPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone; readonly versionName = versionName;
  private readonly path = computed(() => `projects/${this.pid()}/application-versions`);
  readonly data = resource({ params: () => `${this.path()}/${this.id()}`, loader: ({ params }) => this.api.get<Detail>(params) });
  private readonly versions = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Page<Version>>(params, { pageSize: 100 }) });
  readonly others = computed(() => (this.versions.value()?.items ?? []).filter((v) => v.id !== this.id()));
  /** The map before this one, unless the person chooses another. */
  readonly before = linkedSignal(() => this.others().find((v) => v.number < (this.data.value()?.number ?? 0))?.id ?? '');
  readonly differences = resource({
    params: () => this.before() ? { url: `${this.path()}/${this.id()}/differences`, with: this.before() } : undefined,
    loader: ({ params }) => this.api.get<Difference[]>(params.url, { with: params.with }),
  });
  readonly chosen = signal('');
  readonly selected = computed(() => { const pages = this.data.value()?.pages ?? []; return pages.find((p) => p.id === this.chosen()) ?? pages[0]; });

  /** Pages in columns by the number of clicks from the start page. */
  readonly graph = computed(() => {
    const columns: number[] = [];
    const nodes = (this.data.value()?.pages ?? []).map((page) => {
      const row = (columns[page.depth] = (columns[page.depth] ?? 0) + 1) - 1;
      return { page, x: page.depth * (BOX.width + BOX.gapX) + 2, y: row * (BOX.height + BOX.gapY) + 2 };
    });
    const at = new Map(nodes.map((n) => [n.page.id, n]));
    const links = (this.data.value()?.links ?? []).flatMap((l) => {
      const a = at.get(l.from);
      const b = at.get(l.to);
      // Links back to an earlier page, such as "Home" on every page, would hide the structure.
      if (!a || !b || b.x <= a.x) return [];
      const [x1, y1, x2, y2] = [a.x + BOX.width, a.y + BOX.height / 2, b.x, b.y + BOX.height / 2];
      return [{ ...l, path: `M${x1},${y1} C${x1 + 45},${y1} ${x2 - 45},${y2} ${x2},${y2}` }];
    });
    return { nodes, links, width: Math.max(1, columns.length) * (BOX.width + BOX.gapX) - BOX.gapX + 4, height: Math.max(1, ...columns.map((c) => c ?? 0)) * (BOX.height + BOX.gapY) };
  });
  async pageObject(p: { id: string; route: string; title: string }): Promise<void> {
    const name = (p.route.match(/[A-Za-z][A-Za-z0-9]*/g) ?? ['Home']).slice(0, 4).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
    const id = await createPageObject(this.api, this.ui, this.pid(), { pageId: p.id, name, route: p.route });
    if (id) void this.router.navigate(['/p', this.pid(), 'scripts', id]);
  }
  short(text: string): string { return text.length > 24 ? `${text.slice(0, 23)}…` : text; }
  details(c: Part): string {
    return Object.entries(c.details).filter(([, v]) => v !== null && v !== false && v !== '' && !(Array.isArray(v) && !v.length))
      .map(([k, v]) => `${label(k.replace(/([A-Z])/g, ' $1').toLowerCase())}${v === true ? '' : `: ${Array.isArray(v) ? v.join(', ') : v}`}`).join('. ');
  }
}
