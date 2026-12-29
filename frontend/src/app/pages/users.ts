import { ChangeDetectionStrategy, Component, inject, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTableModule } from '@angular/material/table';
import { Api, errorText, Page, roleName, ROLES, Session, User } from '../core/api';
import { control, Ui } from '../core/ui';

const ROLE_OPTIONS = ROLES.map((r) => ({ value: r.key, label: r.name }));
const PASSWORD_HINT = 'At least 12 characters. It must be changed at first sign-in.';

@Component({
  selector: 'q-users',
  imports: [MatTableModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatPaginatorModule, MatProgressBarModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="head"><h1>Users</h1><button matButton="filled" (click)="create()">New user</button></div>
      <div class="filters"><mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Search name or email</mat-label>
        <input matInput [value]="search()" (change)="search.set($any($event.target).value); page.set(1)"></mat-form-field></div>
      <section class="panel">
        @if (data.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
        @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
        @if (data.hasValue()) {
          <div class="scroll"><table mat-table [dataSource]="data.value().items">
            <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>Name</th><td mat-cell *matCellDef="let u">{{ u.displayName }}</td></ng-container>
            <ng-container matColumnDef="email"><th mat-header-cell *matHeaderCellDef>Email</th><td mat-cell *matCellDef="let u">{{ u.email }}</td></ng-container>
            <ng-container matColumnDef="role"><th mat-header-cell *matHeaderCellDef>Role</th><td mat-cell *matCellDef="let u">{{ roleName(u.role) }}</td></ng-container>
            <ng-container matColumnDef="status"><th mat-header-cell *matHeaderCellDef>Status</th>
              <td mat-cell *matCellDef="let u"><span class="tag" [class.ok]="u.isActive">{{ u.isActive ? 'Active' : 'Deactivated' }}</span></td></ng-container>
            <ng-container matColumnDef="actions"><th mat-header-cell *matHeaderCellDef></th><td mat-cell *matCellDef="let u">
              <button matButton (click)="edit(u)">Edit</button>
              <button matButton (click)="resetPassword(u)">Reset password</button>
              <button matButton (click)="toggle(u)">{{ u.isActive ? 'Deactivate' : 'Activate' }}</button></td></ng-container>
            <tr mat-header-row *matHeaderRowDef="columns"></tr><tr mat-row *matRowDef="let r; columns: columns"></tr>
          </table></div>
          <mat-paginator [length]="data.value().total" [pageIndex]="page() - 1" [pageSize]="25" hidePageSize (page)="page.set($event.pageIndex + 1)" />
        }
      </section>
    </div>`,
})
export class Users {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly errorText = errorText;
  readonly roleName = roleName;
  readonly columns = ['name', 'email', 'role', 'status', 'actions'];
  readonly search = signal('');
  readonly page = signal(1);
  readonly data = resource({
    params: () => ({ search: this.search(), page: this.page() }),
    loader: ({ params }) => this.api.get<Page<User>>('users', params),
  });

  async create(): Promise<void> {
    const saved = await this.ui.form({
      title: 'New user', action: 'Create user',
      form: new FormGroup({
        displayName: control('', Validators.required, Validators.maxLength(120)),
        email: control('', Validators.required, Validators.email),
        role: control('junior_tester'),
        temporaryPassword: control('', Validators.required, Validators.minLength(12)),
      }),
      fields: [
        { name: 'displayName', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' },
        { name: 'role', label: 'Role', type: 'select', options: ROLE_OPTIONS },
        { name: 'temporaryPassword', label: 'Temporary password', type: 'password', hint: PASSWORD_HINT },
      ],
      submit: (v) => this.api.send('POST', 'users', v),
    });
    if (saved) { this.ui.toast('User created'); this.data.reload(); }
  }

  async edit(u: User): Promise<void> {
    const saved = await this.ui.form({
      title: 'Edit user', action: 'Save changes',
      form: new FormGroup({
        displayName: control(u.displayName, Validators.required, Validators.maxLength(120)),
        role: control(u.role),
      }),
      fields: [{ name: 'displayName', label: 'Name' }, { name: 'role', label: 'Role', type: 'select', options: ROLE_OPTIONS }],
      submit: (v) => this.api.send('PATCH', `users/${u.id}`, v),
    });
    if (saved) { this.ui.toast('User saved'); this.data.reload(); }
  }

  async resetPassword(u: User): Promise<void> {
    const saved = await this.ui.form({
      title: `Reset password for ${u.displayName}`, action: 'Reset password',
      form: new FormGroup({ temporaryPassword: control('', Validators.required, Validators.minLength(12)) }),
      fields: [{ name: 'temporaryPassword', label: 'Temporary password', type: 'password', hint: PASSWORD_HINT }],
      submit: (v) => this.api.send('PATCH', `users/${u.id}`, v),
    });
    if (saved) this.ui.toast('Password reset and user signed out');
  }

  async toggle(u: User): Promise<void> {
    if (u.isActive && !await this.ui.confirm('Deactivate this user?', `${u.displayName} is signed out and cannot sign in until activated again.`, 'Deactivate')) return;
    if (await this.ui.run(() => this.api.send('PATCH', `users/${u.id}`, { isActive: !u.isActive }), u.isActive ? 'User deactivated' : 'User activated')) this.data.reload();
  }
}
