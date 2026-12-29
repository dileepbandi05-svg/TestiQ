import { ChangeDetectionStrategy, Component, inject, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { Api, errorText, Page, Project, Session } from '../core/api';
import { CurrentProject } from '../core/project';
import { control, Ui } from '../core/ui';

@Component({
  selector: 'q-projects',
  imports: [RouterLink, MatTableModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatPaginatorModule, MatProgressBarModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="head"><h1>Projects</h1>
        @if (session.can('project.manage')) { <button matButton="filled" (click)="create()">New project</button> }
      </div>
      <div class="filters">
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search</mat-label>
          <input matInput [value]="search()" (change)="search.set($any($event.target).value); page.set(1)"></mat-form-field>
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Status</mat-label>
          <mat-select [value]="status()" (valueChange)="status.set($event); page.set(1)">
            <mat-option value="">All</mat-option><mat-option value="active">Active</mat-option><mat-option value="archived">Archived</mat-option>
          </mat-select></mat-form-field>
      </div>
      <section class="panel">
        @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
        @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
        @if (data.hasValue()) {
          <div class="scroll"><table mat-table [dataSource]="data.value().items">
            <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>Name</th>
              <td mat-cell *matCellDef="let p"><a [routerLink]="['/projects', p.id]">{{ p.name }}</a></td></ng-container>
            <ng-container matColumnDef="key"><th mat-header-cell *matHeaderCellDef>Key</th><td mat-cell *matCellDef="let p"><code>{{ p.key }}</code></td></ng-container>
            <ng-container matColumnDef="url"><th mat-header-cell *matHeaderCellDef>Application URL</th><td mat-cell *matCellDef="let p">{{ p.applicationUrl ?? 'Not set' }}</td></ng-container>
            <ng-container matColumnDef="env"><th mat-header-cell *matHeaderCellDef>Environments</th><td mat-cell *matCellDef="let p">{{ p.environmentCount }}</td></ng-container>
            <ng-container matColumnDef="members"><th mat-header-cell *matHeaderCellDef>Members</th><td mat-cell *matCellDef="let p">{{ p.memberCount }}</td></ng-container>
            <ng-container matColumnDef="status"><th mat-header-cell *matHeaderCellDef>Status</th>
              <td mat-cell *matCellDef="let p"><span class="tag" [class.ok]="p.status === 'active'">{{ p.status === 'active' ? 'Active' : 'Archived' }}</span></td></ng-container>
            <tr mat-header-row *matHeaderRowDef="columns"></tr><tr mat-row *matRowDef="let row; columns: columns"></tr>
          </table></div>
          @if (!data.value().items.length) { <p class="empty">No projects match.</p> }
          <mat-paginator [length]="data.value().total" [pageIndex]="page() - 1" [pageSize]="25" hidePageSize (page)="page.set($event.pageIndex + 1)" />
        }
      </section>
    </div>`,
})
export class Projects {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly current = inject(CurrentProject);
  readonly session = inject(Session);
  readonly errorText = errorText;
  readonly columns = ['name', 'key', 'url', 'env', 'members', 'status'];
  readonly search = signal('');
  readonly status = signal('active');
  readonly page = signal(1);
  readonly data = resource({
    params: () => ({ search: this.search(), status: this.status(), page: this.page() }),
    loader: ({ params }) => this.api.get<Page<Project>>('projects', params),
  });

  async create(): Promise<void> {
    const saved = await this.ui.form({
      title: 'New project', action: 'Create project',
      form: new FormGroup({
        name: control('', Validators.required, Validators.maxLength(120)),
        key: control('', Validators.required, Validators.pattern(/^[A-Z][A-Z0-9]{1,9}$/)),
        applicationUrl: control('', Validators.pattern(/^https?:\/\/.+/)),
        description: control('', Validators.maxLength(4000)),
      }),
      fields: [
        { name: 'name', label: 'Name' },
        { name: 'key', label: 'Key', hint: '2 to 10 capital letters or digits. It cannot be changed later.' },
        { name: 'applicationUrl', label: 'Application URL', type: 'url', hint: 'Starts with http:// or https://' },
        { name: 'description', label: 'Description', type: 'textarea' },
      ],
      submit: (v) => this.api.send('POST', 'projects', { ...v, applicationUrl: v['applicationUrl'] || null }),
    });
    if (saved) { this.ui.toast('Project created'); this.data.reload(); void this.current.load(); }
  }
}
