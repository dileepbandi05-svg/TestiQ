import { computed, inject, Injectable, signal } from '@angular/core';
import { Api, Page, Session } from './api';
import { Live } from './live';

export interface Notification { id: number; kind: string; bad: boolean; title: string; body: string; link: string; projectId: string; projectName: string; createdAt: string; readAt: string | null }
export type Notifications = Page<Notification> & { unread: number };

/** The notifications of the signed-in person, up to date while the page is open. */
@Injectable({ providedIn: 'root' })
export class NotificationCenter {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly session = inject(Session);
  readonly unread = signal(0);
  readonly latest = signal<Notification[]>([]);
  /** Goes up whenever something changed, so that the page can load again. */
  readonly changes = signal(0);
  readonly badge = computed(() => this.unread() > 99 ? '99+' : this.unread() || '');

  start(): void {
    if (!this.session.me()) return;
    let wait: ReturnType<typeof setTimeout> | undefined;
    // Many can arrive at once, for example when a plan is assigned.
    this.live.connection().on('notification', () => { clearTimeout(wait); wait = setTimeout(() => void this.load(), 250); });
    void this.load();
    // The live connection can be away for a while.
    setInterval(() => { if (!document.hidden) void this.load(); }, 60_000);
  }
  async load(): Promise<void> {
    try {
      const { items, unread } = await this.api.get<Notifications>('notifications', { pageSize: 8 });
      const known = this.latest().map((n) => `${n.id} ${n.title} ${n.readAt}`).join();
      this.latest.set(items);
      this.unread.set(unread);
      if (known !== items.map((n) => `${n.id} ${n.title} ${n.readAt}`).join()) this.changes.update((n) => n + 1);
    } catch { /* the next round tries again */ }
  }
  async read(ids?: number[]): Promise<void> {
    await this.api.send('POST', 'notifications/read', ids ? { ids } : {});
    await this.load();
  }
}
