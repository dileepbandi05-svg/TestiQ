import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, resource, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { Router } from '@angular/router';
import { Api, errorText, Session } from '../core/api';
import { Notification, NotificationCenter, Notifications } from '../core/notifications';
import { Ui } from '../core/ui';

const ICONS: Record<string, string> = { run: 'play_circle', automatic: 'schedule', assigned: 'assignment_ind', defect: 'bug_report', ai: 'neurology' };
export const iconOf = (n: Notification) => ICONS[n.kind] ?? 'notifications';

@Component({
  selector: 'q-notifications', changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatButtonModule, MatButtonToggleModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule],
  template: `<div class="page">
    <div class="head"><h1>Notifications</h1><button matButton="outlined" [disabled]="!center.unread()" (click)="readAll()">Mark all as read</button></div>
    <mat-button-toggle-group class="which" aria-label="Which notifications" [value]="unread()" (change)="unread.set($event.value); page.set(1)" hideSingleSelectionIndicator>
      <mat-button-toggle [value]="false">All</mat-button-toggle><mat-button-toggle [value]="true">Unread</mat-button-toggle></mat-button-toggle-group>
    @if (list.isLoading() && !shown()) { <mat-progress-bar mode="indeterminate" /> }
    @if (list.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (shown(); as data) {
      <section class="panel" aria-label="Notifications">
        @for (n of data.items; track n.id) {
          <button type="button" class="note" [class.new]="!n.readAt" (click)="open(n)">
            <mat-icon [class.bad]="n.bad">{{ iconOf(n) }}</mat-icon>
            <span class="text"><b>{{ n.title }}</b>@if (n.body) { <span>{{ n.body }}</span> }<span class="muted">{{ n.projectName }}, {{ n.createdAt | date: 'medium' }}</span></span>
            @if (!n.readAt) { <span class="tag">New</span> }
          </button>
        } @empty { <p class="empty">{{ unread() ? 'You have read everything.' : 'Nothing yet. You are told here when a run ends, a planned run fails, or something is assigned to you.' }}</p> }
      </section>
      @if (data.total > data.pageSize) { <div class="pages"><button matButton [disabled]="page() === 1" (click)="page.set(page() - 1)">Newer</button>
        <span class="muted">Page {{ page() }} of {{ pages() }}</span><button matButton [disabled]="page() >= pages()" (click)="page.set(page() + 1)">Older</button></div> }
    }
    @if (settings.hasValue()) {
      <section class="panel"><header><h2>What you are told about</h2></header><div class="body">
        @for (k of kinds; track k.key) { <mat-slide-toggle [checked]="!settings.value().muted.includes(k.key)" (change)="choose(k.key, $event.checked)">{{ k.label }}</mat-slide-toggle> }
        <p class="muted">This applies to the dashboard and to VS Code. Notifications are kept for 90 days.</p></div></section>
    }</div>`,
  styles: `
    .which { justify-self: start; }
    .note { display: flex; align-items: flex-start; gap: 14px; width: 100%; padding: 12px 18px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .note + .note { border-top: 1px solid var(--q-line); }
    .note:hover { background: color-mix(in srgb, var(--mat-sys-primary) 6%, transparent); }
    .note:focus-visible { outline: 2px solid var(--mat-sys-primary); outline-offset: -2px; }
    .note b { font-weight: 500; } .note.new b { font-weight: 650; }
    .text { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; }
    mat-icon { flex: none; color: var(--q-muted); } mat-icon.bad { color: var(--q-bad); }
    .pages { display: flex; align-items: center; justify-content: center; gap: 12px; }`,
})
export class NotificationsPage {
  private readonly api = inject(Api); private readonly router = inject(Router); private readonly ui = inject(Ui); private readonly session = inject(Session);
  readonly center = inject(NotificationCenter);
  readonly errorText = errorText; readonly iconOf = iconOf;
  readonly unread = signal(false); readonly page = signal(1);
  readonly list = resource({ params: () => ({ page: this.page(), unread: this.unread(), changes: this.center.changes() }), loader: ({ params }) => this.api.get<Notifications>('notifications', { page: params.page, unread: String(params.unread) }) });
  /** Stays on screen while newer ones are fetched. */
  readonly shown = signal<Notifications | null>(null);
  readonly pages = computed(() => Math.ceil((this.shown()?.total ?? 0) / (this.shown()?.pageSize ?? 25)));
  readonly settings = resource({ loader: () => this.api.get<{ muted: string[] }>('notifications/settings') });
  readonly kinds = [
    ...(this.session.can('automation.view') ? [{ key: 'run', label: 'My runs have ended' }, { key: 'automatic', label: 'A schedule, commit or CI system started a run that went wrong' }] : []),
    { key: 'assigned', label: 'A test or defect is assigned to me' }, { key: 'defect', label: 'My defects change, or someone comments on them' },
    ...(this.session.can('ai.use') ? [{ key: 'ai', label: 'The AI has answered' }] : []),
  ];
  constructor() { effect(() => { if (this.list.hasValue()) { const value = this.list.value(); untracked(() => this.shown.set(value)); } }); }

  async open(n: Notification): Promise<void> {
    if (!n.readAt) void this.center.read([n.id]).catch(() => {});
    await this.router.navigateByUrl(n.link);
  }
  readAll(): Promise<boolean> { return this.ui.run(() => this.center.read(), 'All notifications are marked as read.'); }
  async choose(kind: string, wanted: boolean): Promise<void> {
    const muted = this.settings.value()!.muted.filter((k) => k !== kind).concat(wanted ? [] : [kind]);
    if (await this.ui.run(() => this.api.send('PUT', 'notifications/settings', { muted }), 'Saved.')) this.settings.set({ muted }); else this.settings.reload();
  }
}
