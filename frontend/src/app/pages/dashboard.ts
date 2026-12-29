import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, resource } from '@angular/core';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { Api, AuditRecord, errorText, Page, Project, Session } from '../core/api';
import { CurrentProject } from '../core/project';

interface Overview { projectId: string; running: number; failedRuns: number; blockedPipelines: number; criticalDefects: number; criticalFindings: number }

@Component({
  selector: 'q-dashboard',
  imports: [RouterLink, MatProgressBarModule, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="head"><h1>Dashboard</h1>@if (current.id(); as id) { <a [routerLink]="['/p', id, 'command-center']">Command Center</a> }</div>
      @if (projects.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
      @if (projects.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
      @if (projects.hasValue()) {
        <section class="panel">
          <header><h2>Active projects</h2><span class="muted">{{ projects.value().total }}</span></header>
          @for (p of projects.value().items; track p.id) {
            <a class="row" [routerLink]="['/projects', p.id]">
              <span><b>{{ p.name }}</b><code class="muted key">{{ p.key }}</code>@for (s of state(p.id); track s.text) { <span class="tag key" [class.bad]="s.bad">{{ s.text }}</span> }</span>
              <span class="muted">{{ p.environmentCount }} {{ p.environmentCount === 1 ? 'environment' : 'environments' }},
                {{ p.memberCount }} {{ p.memberCount === 1 ? 'member' : 'members' }}</span>
            </a>
          } @empty { <p class="empty">You are not a member of any project yet. Ask an Admin Tester to add you.</p> }
        </section>
      }
      @if (activity.hasValue() && activity.value(); as log) {
        <section class="panel">
          <header><h2>Recent activity</h2><a routerLink="/settings/audit">Audit log</a></header>
          @for (a of log.items; track a.id) {
            <div class="row"><span><code>{{ a.action }}</code><span class="key">{{ a.projectName }}</span></span>
              <span class="muted">{{ a.actorName ?? 'System' }}, {{ a.occurredAt | date: 'medium' }}</span></div>
          } @empty { <p class="empty">Nothing has been recorded yet.</p> }
        </section>
      }
    </div>`,
  styles: `
    .key { margin-left: 8px; }
    .row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 16px; padding: 12px 18px; color: inherit; text-decoration: none; }
    .row + .row { border-top: 1px solid var(--q-line); }
    a.row:hover { background: color-mix(in srgb, var(--mat-sys-primary) 6%, transparent); }`,
})
export class Dashboard {
  private readonly api = inject(Api);
  private readonly session = inject(Session);
  readonly current = inject(CurrentProject);
  readonly errorText = errorText;
  readonly projects = resource({ loader: () => this.api.get<Page<Project>>('projects', { status: 'active', pageSize: 100 }) });
  private readonly overview = resource({ loader: () => this.api.get<Overview[]>('overview') });
  /** What stands out in a project, nothing if all is quiet. */
  state(id: string): { text: string; bad: boolean }[] {
    const o = this.overview.hasValue() ? this.overview.value().find((x) => x.projectId === id) : undefined;
    if (!o) return [];
    const say = (n: number, one: string, many: string, bad = true) => n ? [{ text: `${n} ${n === 1 ? one : many}`, bad }] : [];
    return [...say(o.running, 'run in progress', 'runs in progress', false), ...say(o.failedRuns, 'failed run in 24 hours', 'failed runs in 24 hours'), ...say(o.blockedPipelines, 'gate not passed', 'gates not passed'), ...say(o.criticalDefects, 'critical defect', 'critical defects'), ...say(o.criticalFindings, 'critical security finding', 'critical security findings')];
  }
  readonly activity = resource({
    loader: async () => this.session.can('audit.view') ? this.api.get<Page<AuditRecord>>('audit-logs', { pageSize: 8 }) : null,
  });
}
