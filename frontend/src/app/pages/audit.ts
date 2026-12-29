import { DatePipe, JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, resource, signal } from '@angular/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { Api, AuditRecord, errorText, Page } from '../core/api';

@Component({
  selector: 'q-audit',
  imports: [DatePipe, JsonPipe, MatTableModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatPaginatorModule, MatProgressBarModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="head"><h1>Audit log</h1></div>
      <div class="filters">
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search action or person</mat-label>
          <input matInput [value]="search()" (change)="search.set($any($event.target).value); page.set(1)"></mat-form-field>
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Outcome</mat-label>
          <mat-select [value]="outcome()" (valueChange)="outcome.set($event); page.set(1)">
            <mat-option value="">All</mat-option><mat-option value="success">Success</mat-option><mat-option value="denied">Denied</mat-option>
          </mat-select></mat-form-field>
      </div>
      <section class="panel">
        @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
        @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
        @if (data.hasValue()) {
          <div class="scroll"><table mat-table [dataSource]="data.value().items">
            <ng-container matColumnDef="time"><th mat-header-cell *matHeaderCellDef>Time</th><td mat-cell *matCellDef="let a" style="white-space: nowrap">{{ a.occurredAt | date: 'medium' }}</td></ng-container>
            <ng-container matColumnDef="actor"><th mat-header-cell *matHeaderCellDef>Person</th><td mat-cell *matCellDef="let a">{{ a.actorName ?? 'System' }}</td></ng-container>
            <ng-container matColumnDef="action"><th mat-header-cell *matHeaderCellDef>Action</th><td mat-cell *matCellDef="let a"><code>{{ a.action }}</code></td></ng-container>
            <ng-container matColumnDef="project"><th mat-header-cell *matHeaderCellDef>Project</th><td mat-cell *matCellDef="let a">{{ a.projectName }}</td></ng-container>
            <ng-container matColumnDef="outcome"><th mat-header-cell *matHeaderCellDef>Outcome</th>
              <td mat-cell *matCellDef="let a"><span class="tag" [class.ok]="a.outcome === 'success'" [class.bad]="a.outcome === 'denied'">{{ a.outcome }}</span></td></ng-container>
            <ng-container matColumnDef="details"><th mat-header-cell *matHeaderCellDef>Details</th><td mat-cell *matCellDef="let a"><code>{{ a.details | json }}</code></td></ng-container>
            <tr mat-header-row *matHeaderRowDef="columns"></tr><tr mat-row *matRowDef="let r; columns: columns"></tr>
          </table></div>
          @if (!data.value().items.length) { <p class="empty">No records match.</p> }
          <mat-paginator [length]="data.value().total" [pageIndex]="page() - 1" [pageSize]="25" hidePageSize (page)="page.set($event.pageIndex + 1)" />
        }
      </section>
    </div>`,
})
export class Audit {
  private readonly api = inject(Api);
  readonly errorText = errorText;
  readonly columns = ['time', 'actor', 'action', 'project', 'outcome', 'details'];
  readonly search = signal('');
  readonly outcome = signal('');
  readonly page = signal(1);
  readonly data = resource({
    params: () => ({ search: this.search(), outcome: this.outcome(), page: this.page() }),
    loader: ({ params }) => this.api.get<Page<AuditRecord>>('audit-logs', params),
  });
}
