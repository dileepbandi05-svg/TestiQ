import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, model, resource, signal } from '@angular/core';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Page, tone } from './api';

export interface Column {
  label: string;
  /** Property to show, or a function for composed text. */
  value: string | ((row: any) => string | number | null);
  /** Router link of the cell. */
  link?: (row: any) => string[];
  /** Shows a status label. */
  tag?: boolean;
  /** Colour of the label, if the usual one does not fit. */
  tone?: (key: string) => string;
  /** Words for the label. */
  names?: Record<string, string>;
}
export interface Filter { name: string; label: string; options: { value: string; label: string }[]; initial?: string }

/** A searchable, filterable, paged table over one list endpoint. */
@Component({
  selector: 'q-list',
  imports: [RouterLink, MatFormFieldModule, MatInputModule, MatSelectModule, MatPaginatorModule, MatProgressBarModule, MatCheckboxModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="filters">
      <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search</mat-label>
        <input matInput type="search" [value]="search()" (change)="search.set($any($event.target).value)"></mat-form-field>
      @for (f of filters(); track f.name) {
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>{{ f.label }}</mat-label>
          <mat-select [value]="chosen()[f.name]" (valueChange)="choose(f.name, $event)">
            <mat-option value="">All</mat-option>
            @for (o of f.options; track o.value) { <mat-option [value]="o.value">{{ o.label }}</mat-option> }
          </mat-select></mat-form-field>
      }
    </div>
    <section class="panel">
      @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
      @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
      @if (data.hasValue()) {
        @if (data.value().items.length) {
          <div class="scroll"><table class="t">
            <thead><tr>
              @if (selectable()) { <th style="width: 48px"></th> }
              @for (c of columns(); track c.label) { <th scope="col">{{ c.label }}</th> }
            </tr></thead>
            <tbody>
              @for (row of data.value().items; track row.id) {
                <tr>
                  @if (selectable()) { <td><mat-checkbox [checked]="selected().includes(row.id)" (change)="toggle(row.id)" [aria-label]="'Select ' + row.title" /></td> }
                  @for (c of columns(); track c.label) {
                    <td>
                      @if (c.link) { <a [routerLink]="c.link(row)">{{ text(c, row) }}</a> }
                      @else if (c.tag) { @if (raw(c, row); as key) { <span class="tag" [class]="(c.tone ?? tone)(key)">{{ c.names?.[key] ?? label(key) }}</span> } }
                      @else { {{ text(c, row) }} }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table></div>
        } @else { <p class="empty">{{ filtered() ? 'Nothing matches these filters.' : empty() }}</p> }
        @if (data.value().total > 25) {
          <mat-paginator [length]="data.value().total" [pageIndex]="page() - 1" [pageSize]="25" hidePageSize (page)="page.set($event.pageIndex + 1)" />
        }
      }
    </section>`,
  styles: ':host { display: grid; gap: 16px; } .tag.ok, .tag.bad { border-color: currentColor; }',
})
export class List {
  private readonly api = inject(Api);
  readonly path = input.required<string>();
  readonly columns = input.required<Column[]>();
  readonly filters = input<Filter[]>([]);
  readonly empty = input('Nothing here yet.');
  readonly selectable = input(false);
  readonly selected = model<string[]>([]);

  readonly search = signal('');
  readonly chosen = linkedSignal<Record<string, string>>(() => Object.fromEntries(this.filters().map((f) => [f.name, f.initial ?? ''])));
  readonly page = linkedSignal({ source: () => [this.search(), this.chosen(), this.path()], computation: () => 1 });
  readonly filtered = computed(() => !!this.search() || Object.values(this.chosen()).some(Boolean));
  readonly data = resource({
    params: () => ({ path: this.path(), query: { ...this.chosen(), search: this.search(), page: this.page() } }),
    loader: ({ params }) => this.api.get<Page<any>>(params.path, params.query),
  });
  readonly errorText = errorText;
  readonly label = label;
  readonly tone = tone;

  reload(): void { this.data.reload(); }
  choose(name: string, value: string): void { this.chosen.update((c) => ({ ...c, [name]: value })); }
  toggle(id: string): void { this.selected.update((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]); }
  raw(c: Column, row: any): string { return String((typeof c.value === 'string' ? row[c.value] : c.value(row)) ?? ''); }
  text(c: Column, row: any): string { return this.raw(c, row) || '–'; }
}
