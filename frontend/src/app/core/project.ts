import { inject, Injectable, signal } from '@angular/core';
import { Api, Page, Project } from './api';

/** The project whose requirements, tests and defects are open. */
@Injectable({ providedIn: 'root' })
export class CurrentProject {
  private readonly api = inject(Api);
  readonly all = signal<Project[]>([]);
  readonly id = signal<string | null>(localStorage.getItem('qorvex.project'));

  async load(): Promise<void> {
    this.all.set((await this.api.get<Page<Project>>('projects', { status: 'active', pageSize: 100 })).items);
    if (!this.all().some((p) => p.id === this.id())) this.select(this.all()[0]?.id ?? null);
  }
  select(id: string | null): void {
    this.id.set(id);
    if (id) localStorage.setItem('qorvex.project', id);
    else localStorage.removeItem('qorvex.project');
  }
}
