import { BreakpointObserver } from '@angular/cdk/layout';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { MatBadgeModule } from '@angular/material/badge';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import { MatSidenavModule } from '@angular/material/sidenav';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { map } from 'rxjs';
import { roleName, Session } from './core/api';
import { sectionHidden } from './core/edition';
import { Notification, NotificationCenter } from './core/notifications';
import { CurrentProject } from './core/project';

interface NavItem { label: string; icon: string; path?: string; section?: string; permission?: string }

const NAV: NavItem[] = [
  { label: 'Dashboard', icon: 'space_dashboard', path: '/dashboard' },
  { label: 'Command Center', icon: 'monitoring', section: 'command-center' },
  { label: 'Projects', icon: 'folder_open', path: '/projects' },
  { label: 'Application Explorer', icon: 'travel_explore', section: 'application-map', permission: 'automation.view' },
  { label: 'Requirements', icon: 'checklist', section: 'requirements', permission: 'requirement.view' },
  { label: 'Test Planner', icon: 'edit_calendar', section: 'test-plans', permission: 'plan.manage' },
  { label: 'Test Cases', icon: 'fact_check', section: 'test-cases' },
  { label: 'Manual Testing', icon: 'touch_app', section: 'executions' },
  { label: 'Automation', icon: 'smart_toy', section: 'scripts', permission: 'automation.view' },
  { label: 'Browser Testing', icon: 'web', section: 'browser-runs', permission: 'automation.view' },
  { label: 'Android Testing', icon: 'phone_android', section: 'android-tests', permission: 'automation.view' },
  { label: 'API Testing', icon: 'api', section: 'api-tests', permission: 'automation.view' },
  { label: 'API Automation', icon: 'data_object', section: 'api-automation', permission: 'automation.view' },
  { label: 'Database Testing', icon: 'database', section: 'database-tests', permission: 'automation.view' },
  { label: 'Performance Testing', icon: 'speed', section: 'performance-tests', permission: 'automation.view' },
  { label: 'Visual Testing', icon: 'compare', section: 'visual-tests', permission: 'automation.view' },
  { label: 'Security Testing', icon: 'security', section: 'security', permission: 'security.view' },
  { label: 'Defects', icon: 'bug_report', section: 'defects' },
  { label: 'Git Intelligence', icon: 'commit', section: 'git', permission: 'automation.view' },
  { label: 'CI/CD Pipelines', icon: 'conversion_path', section: 'pipelines', permission: 'automation.view' },
  { label: 'AI Intelligence', icon: 'neurology', section: 'ai', permission: 'ai.use' },
  { label: 'Reports', icon: 'summarize', section: 'reports' },
  { label: 'Schedules', icon: 'schedule', section: 'schedules', permission: 'automation.view' },
  { label: 'Users', icon: 'group', path: '/settings/users', permission: 'user.manage' },
  { label: 'Audit log', icon: 'policy', path: '/settings/audit', permission: 'audit.view' },
];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, DatePipe, MatBadgeModule, MatSidenavModule, MatButtonModule, MatIconModule, MatMenuModule, MatFormFieldModule, MatSelectModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.me(); as me) {
      <mat-sidenav-container>
        <mat-sidenav #nav [mode]="narrow() ? 'over' : 'side'" [opened]="!narrow()">
          <div class="brand"><strong>Test</strong>iQ</div>
          <nav aria-label="Main">
            @for (item of available(); track item.label) {
              <a [routerLink]="item.path" routerLinkActive="on" ariaCurrentWhenActive="page" (click)="narrow() && nav.close()">
                <mat-icon>{{ item.icon }}</mat-icon>{{ item.label }}
              </a>
            }
          </nav>
        </mat-sidenav>
        <mat-sidenav-content>
          <header class="bar">
            @if (narrow()) { <button matIconButton aria-label="Open menu" (click)="nav.toggle()"><mat-icon>menu</mat-icon></button> }
            @if (projects.all().length) {
              <mat-form-field class="project" appearance="outline" subscriptSizing="dynamic"><mat-label>Project</mat-label>
                <mat-select [value]="projects.id()" (valueChange)="switchProject($event)">
                  @for (p of projects.all(); track p.id) { <mat-option [value]="p.id">{{ p.name }}</mat-option> }
                </mat-select></mat-form-field>
            }
            <span class="gap"></span>
            <button matIconButton [matMenuTriggerFor]="news" [attr.aria-label]="center.unread() ? 'Notifications, ' + center.unread() + ' unread' : 'Notifications'">
              <mat-icon [matBadge]="center.badge()" [matBadgeHidden]="!center.unread()" matBadgeSize="small" aria-hidden="true">notifications</mat-icon></button>
            <mat-menu #news="matMenu" class="news" xPosition="before">
              @for (n of center.latest(); track n.id) {
                <button mat-menu-item (click)="open(n)"><span class="news-row" [class.new]="!n.readAt"><span class="news-title" [class.bad]="n.bad">{{ n.title }}</span>
                  <span class="muted">{{ n.projectName }}, {{ n.createdAt | date: 'd MMM, HH:mm' }}</span></span></button>
              } @empty { <div class="who muted">No notifications yet.</div> }
              <a mat-menu-item routerLink="/notifications"><b>All notifications and settings</b></a>
            </mat-menu>
            <button matIconButton (click)="toggleTheme()" [attr.aria-label]="dark() ? 'Use light theme' : 'Use dark theme'">
              <mat-icon>{{ dark() ? 'light_mode' : 'dark_mode' }}</mat-icon>
            </button>
            <button matButton [matMenuTriggerFor]="account"><mat-icon>account_circle</mat-icon>{{ me.displayName }}</button>
            <mat-menu #account="matMenu">
              <div class="who">{{ me.email }}<br><span class="muted">{{ roleName(me.role) }}</span></div>
              <a mat-menu-item routerLink="/settings/editors"><mat-icon>code</mat-icon>Connected editors</a>
              <button mat-menu-item (click)="session.signOut()"><mat-icon>logout</mat-icon>Sign out</button>
            </mat-menu>
          </header>
          <main><router-outlet /></main>
        </mat-sidenav-content>
      </mat-sidenav-container>
    } @else {
      <main class="page"><h1>You cannot use TestiQ yet</h1>
        <p role="alert">{{ session.problem() }}</p>
        <div><button matButton="filled" (click)="session.signOut()">Sign in with another account</button></div>
      </main>
    }`,
  styles: `
    mat-sidenav-container { height: 100dvh; background: transparent; }
    mat-sidenav { width: 248px; background: var(--q-panel); border-right: 1px solid var(--q-line); border-radius: 0; }
    .brand { padding: 18px 22px 14px; font-size: 17px; letter-spacing: .02em; }
    .brand strong { font-weight: 720; }
    nav { padding: 0 10px 24px; }
    nav a { display: flex; align-items: center; gap: 12px; min-height: 36px; padding: 0 12px; border-radius: 7px; color: inherit; text-decoration: none; }
    nav a:hover { background: color-mix(in srgb, var(--mat-sys-primary) 8%, transparent); }
    nav a.on { background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); font-weight: 600; }
    nav h3 { font-size: 12px; font-weight: 600; color: var(--q-muted); margin: 20px 12px 6px; }
    nav mat-icon { font-size: 20px; width: 20px; height: 20px; flex: none; }
    .bar { display: flex; align-items: center; gap: 4px; height: 60px; padding: 0 16px; background: var(--q-panel); border-bottom: 1px solid var(--q-line); position: sticky; top: 0; z-index: 2; }
    .project { width: min(240px, 46vw); }
    .gap { flex: 1; }
    .who { padding: 8px 16px; }`,
})
export class App {
  readonly session = inject(Session);
  private readonly router = inject(Router);
  readonly roleName = roleName;
  readonly narrow = toSignal(inject(BreakpointObserver).observe('(max-width: 900px)').pipe(map((s) => s.matches)), { initialValue: false });
  readonly projects = inject(CurrentProject);
  readonly center = inject(NotificationCenter);
  readonly available = computed(() => NAV.filter((i) => (i.path || (i.section && this.projects.id())) && (!i.permission || this.session.can(i.permission)) && !sectionHidden(i.section))
    .map((i) => ({ ...i, path: i.path ?? `/p/${this.projects.id()}/${i.section}` })));
  readonly dark = signal(this.initialDark());

  constructor() {
    this.applyTheme();
    this.center.start();
    const url = this.session.returnUrl();
    if (url && this.session.me()) void this.router.navigateByUrl(url);
  }

  open(n: Notification): void {
    if (!n.readAt) void this.center.read([n.id]).catch(() => {});
    void this.router.navigateByUrl(n.link);
  }

  /** Opens the same section in the other project. */
  switchProject(id: string): void {
    this.projects.select(id);
    const section = /^\/p\/[^/]+\/([^/?]+)/.exec(this.router.url)?.[1];
    if (section) void this.router.navigate(['/p', id, section]);
  }

  toggleTheme(): void {
    this.dark.update((d) => !d);
    localStorage.setItem('qorvex.theme', this.dark() ? 'dark' : 'light');
    this.applyTheme();
  }
  private initialDark(): boolean {
    const saved = localStorage.getItem('qorvex.theme');
    return saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  }
  private applyTheme(): void { document.documentElement.dataset['theme'] = this.dark() ? 'dark' : 'light'; }
}
