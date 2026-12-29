import { ChangeDetectionStrategy, Component, inject, input, resource } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { Api, Environment, errorText, Member, Page, Project, roleName, Session, User } from '../core/api';
import { CurrentProject } from '../core/project';
import { control, Ui } from '../core/ui';

const URL_PATTERN = Validators.pattern(/^https?:\/\/.+/);
const KINDS = ['development', 'testing', 'staging', 'production'].map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }));

@Component({
  selector: 'q-project',
  imports: [RouterLink, MatTableModule, MatButtonModule, MatProgressBarModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <a routerLink="/projects">All projects</a>
      @if (project.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
      @if (project.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
      @if (project.hasValue()) {
        @let p = project.value();
        <div class="head">
          <div><h1>{{ p.name }} <code class="muted">{{ p.key }}</code></h1>
            <p class="muted">{{ p.applicationUrl ?? 'No application URL set' }}</p></div>
          @if (session.can('project.manage')) {
            <div><button matButton (click)="toggleArchive(p)">{{ p.status === 'active' ? 'Archive' : 'Restore' }}</button>
              <button matButton="outlined" (click)="edit(p)">Edit project</button></div>
          }
        </div>
        @if (p.status === 'archived') { <span class="tag">Archived</span> }
        @if (p.description) { <p>{{ p.description }}</p> }

        <section class="panel">
          <header><h2>Environments</h2>
            @if (session.can('environment.manage')) { <button matButton="tonal" (click)="editEnvironment()">Add environment</button> }</header>
          @if (environments.value()?.length) {
            <div class="scroll"><table mat-table [dataSource]="environments.value()!">
              <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>Name</th><td mat-cell *matCellDef="let e">{{ e.name }}</td></ng-container>
              <ng-container matColumnDef="kind"><th mat-header-cell *matHeaderCellDef>Type</th><td mat-cell *matCellDef="let e"><span class="tag" [class.bad]="e.kind === 'production'">{{ e.kind }}</span></td></ng-container>
              <ng-container matColumnDef="url"><th mat-header-cell *matHeaderCellDef>Base URL</th><td mat-cell *matCellDef="let e">{{ e.baseUrl }}</td></ng-container>
              <ng-container matColumnDef="login"><th mat-header-cell *matHeaderCellDef>Test sign-in</th>
                <td mat-cell *matCellDef="let e">{{ e.authUsername ?? 'None' }}{{ e.hasPassword ? ', password stored' : '' }}</td></ng-container>
              <ng-container matColumnDef="actions"><th mat-header-cell *matHeaderCellDef></th><td mat-cell *matCellDef="let e">
                @if (session.can('environment.manage')) {
                  <button matButton (click)="editEnvironment(e)">Edit</button><button matButton (click)="removeEnvironment(e)">Delete</button>
                }</td></ng-container>
              <tr mat-header-row *matHeaderRowDef="envColumns"></tr><tr mat-row *matRowDef="let r; columns: envColumns"></tr>
            </table></div>
          } @else if (!environments.isLoading()) { <p class="empty">{{ environments.error() ? errorText(environments.error()) : 'No environments yet. Tests need one to know which site to open.' }}</p> }
        </section>

        <section class="panel">
          <header><h2>Members</h2>
            @if (session.can('member.manage')) { <button matButton="tonal" (click)="addMember()">Add member</button> }</header>
          @if (members.value()?.length) {
            <div class="scroll"><table mat-table [dataSource]="members.value()!">
              <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>Name</th><td mat-cell *matCellDef="let m">{{ m.displayName }}</td></ng-container>
              <ng-container matColumnDef="email"><th mat-header-cell *matHeaderCellDef>Email</th><td mat-cell *matCellDef="let m">{{ m.email }}</td></ng-container>
              <ng-container matColumnDef="role"><th mat-header-cell *matHeaderCellDef>Role</th><td mat-cell *matCellDef="let m">{{ roleName(m.role) }}</td></ng-container>
              <ng-container matColumnDef="actions"><th mat-header-cell *matHeaderCellDef></th><td mat-cell *matCellDef="let m">
                @if (session.can('member.manage')) { <button matButton (click)="removeMember(m)">Remove</button> }</td></ng-container>
              <tr mat-header-row *matHeaderRowDef="memberColumns"></tr><tr mat-row *matRowDef="let r; columns: memberColumns"></tr>
            </table></div>
          } @else if (!members.isLoading()) { <p class="empty">{{ members.error() ? errorText(members.error()) : 'No members yet. Admin Testers can always open every project.' }}</p> }
        </section>
      }
    </div>`,
})
export class ProjectPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly current = inject(CurrentProject);
  readonly session = inject(Session);
  readonly id = input.required<string>();
  readonly errorText = errorText;
  readonly roleName = roleName;
  readonly envColumns = ['name', 'kind', 'url', 'login', 'actions'];
  readonly memberColumns = ['name', 'email', 'role', 'actions'];
  readonly project = resource({ params: () => this.id(), loader: ({ params }) => this.api.get<Project>(`projects/${params}`) });
  readonly environments = resource({ params: () => this.id(), loader: ({ params }) => this.api.get<Environment[]>(`projects/${params}/environments`) });
  readonly members = resource({ params: () => this.id(), loader: ({ params }) => this.api.get<Member[]>(`projects/${params}/members`) });

  async edit(p: Project): Promise<void> {
    const zones = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
    if (!zones.includes(p.timezone)) zones.unshift(p.timezone);
    const saved = await this.ui.form({
      title: 'Edit project', action: 'Save changes',
      form: new FormGroup({
        name: control(p.name, Validators.required, Validators.maxLength(120)),
        applicationUrl: control(p.applicationUrl ?? '', URL_PATTERN),
        description: control(p.description, Validators.maxLength(4000)),
        timezone: control(p.timezone),
      }),
      fields: [
        { name: 'name', label: 'Name' },
        { name: 'applicationUrl', label: 'Application URL', type: 'url', hint: 'Starts with http:// or https://' },
        { name: 'description', label: 'Description', type: 'textarea' },
        { name: 'timezone', label: 'Time zone', type: 'select', options: zones.map((z) => ({ value: z, label: z })) },
      ],
      submit: (v) => this.api.send('PATCH', `projects/${p.id}`, { ...v, applicationUrl: v['applicationUrl'] || null }),
    });
    if (saved) { this.ui.toast('Project saved'); this.project.reload(); void this.current.load(); }
  }

  async toggleArchive(p: Project): Promise<void> {
    const archive = p.status === 'active';
    if (archive && !await this.ui.confirm('Archive this project?', `${p.name} leaves the active list. Its data is kept and you can restore it.`, 'Archive')) return;
    if (await this.ui.run(() => this.api.send('PATCH', `projects/${p.id}`, { status: archive ? 'archived' : 'active' }), archive ? 'Project archived' : 'Project restored')) { this.project.reload(); void this.current.load(); }
  }

  async editEnvironment(e?: Environment): Promise<void> {
    const path = `projects/${this.id()}/environments`;
    const saved = await this.ui.form({
      title: e ? 'Edit environment' : 'Add environment', action: e ? 'Save changes' : 'Add environment',
      form: new FormGroup({
        name: control(e?.name ?? '', Validators.required, Validators.maxLength(60)),
        kind: control(e?.kind ?? 'testing', Validators.required),
        baseUrl: control(e?.baseUrl ?? '', Validators.required, URL_PATTERN),
        loginUrl: control(e?.loginUrl ?? '', URL_PATTERN),
        authUsername: control(e?.authUsername ?? ''),
        authPassword: control(''),
      }),
      fields: [
        { name: 'name', label: 'Name' },
        { name: 'kind', label: 'Type', type: 'select', options: KINDS },
        { name: 'baseUrl', label: 'Base URL', type: 'url', hint: 'Starts with http:// or https://' },
        { name: 'loginUrl', label: 'Login URL', type: 'url', hint: 'Optional. Starts with http:// or https://' },
        { name: 'authUsername', label: 'Test account username' },
        { name: 'authPassword', label: 'Test account password', type: 'password', hint: e?.hasPassword ? 'Leave empty to keep the stored password.' : 'Encrypted, and never shown again.' },
      ],
      submit: (v) => {
        const body = { ...v, loginUrl: v['loginUrl'] || null, authUsername: v['authUsername'] || null, authPassword: v['authPassword'] || undefined };
        return e ? this.api.send('PATCH', `${path}/${e.id}`, body) : this.api.send('POST', path, body);
      },
    });
    if (saved) { this.ui.toast('Environment saved'); this.environments.reload(); }
  }

  async removeEnvironment(e: Environment): Promise<void> {
    if (!await this.ui.confirm('Delete this environment?', `${e.name} and its stored test sign-in are removed for good.`, 'Delete')) return;
    if (await this.ui.run(() => this.api.send('DELETE', `projects/${this.id()}/environments/${e.id}`), 'Environment deleted')) this.environments.reload();
  }

  async addMember(): Promise<void> {
    const current = new Set(this.members.value()?.map((m) => m.userId));
    let users: User[];
    try { users = (await this.api.get<Page<User>>('users', { pageSize: 100 })).items.filter((u) => u.isActive && !current.has(u.id)); }
    catch (e) { return this.ui.toast(errorText(e)); }
    if (!users.length) return this.ui.toast('Every active user is already a member');
    const saved = await this.ui.form({
      title: 'Add member', action: 'Add member',
      form: new FormGroup({ userId: control('', Validators.required) }),
      fields: [{ name: 'userId', label: 'User', type: 'select', options: users.map((u) => ({ value: u.id, label: `${u.displayName} (${roleName(u.role)})` })) }],
      submit: (v) => this.api.send('PUT', `projects/${this.id()}/members/${v['userId']}`),
    });
    if (saved) { this.ui.toast('Member added'); this.members.reload(); }
  }

  async removeMember(m: Member): Promise<void> {
    if (!await this.ui.confirm('Remove this member?', `${m.displayName} can no longer open this project.`, 'Remove')) return;
    if (await this.ui.run(() => this.api.send('DELETE', `projects/${this.id()}/members/${m.userId}`), 'Member removed')) this.members.reload();
  }
}
