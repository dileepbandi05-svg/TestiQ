import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, input, resource, signal } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, errorText, Session } from '../../core/api';
import { control, Ui } from '../../core/ui';

export interface AndroidApp { name: string; package: string | null; fileName: string | null; sizeBytes: number | null; uploadedBy: string | null; createdAt: string; builds: number }
interface Worker { kind: string; capabilities: { ready?: boolean } }

/** Whether a device is ready, and the apps that tests can use. */
@Component({
  selector: 'q-android-apps', imports: [DatePipe, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<section class="panel"><header><h2>Android device</h2><button matButton (click)="workers.reload()">Check again</button></header>
      <div class="body"><p>@if (workers.hasValue()) { @if (ready()) { <span class="tag ok">Ready</span> Tests can run. } @else { <span class="tag bad">Not started</span>
        Open <code>start-android.cmd</code> in the folder of TestiQ, on the computer that runs it, and wait until it says "Ready". It can take 20 seconds until this page shows it. } }</p></div></section>
    <section class="panel"><header><h2>Apps</h2>
        @if (session.can('automation.manage')) { <div class="actions"><button matButton="tonal" [disabled]="busy()" (click)="choose(file)">{{ busy() ? 'Uploading' : 'Upload APK' }}</button><button matButton (click)="installed()">Use an installed app</button></div> }</header>
      <input #file type="file" accept=".apk" hidden aria-label="APK file" (change)="picked(file)">
      @if (apps.value()?.length) { <div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Newest build</th><th>Added</th><th></th></tr></thead><tbody>
        @for (a of apps.value(); track a.name) {
          <tr><td>{{ a.name }}</td><td>{{ a.package ?? a.fileName }}@if (a.sizeBytes) {, {{ size(a.sizeBytes) }}}</td><td>{{ a.createdAt | date: 'medium' }}@if (a.uploadedBy) {, {{ a.uploadedBy }}}</td>
            <td>@if (session.can('automation.manage')) { @if (!a.package) { <button matButton [disabled]="busy()" (click)="choose(file, a.name)">New build</button> }<button matButton (click)="remove(a)">Delete</button> }</td></tr>
        }</tbody></table></div> }
      @else { <p class="empty">{{ apps.error() ? errorText(apps.error()) : apps.isLoading() ? 'Loading' : 'No apps yet. Upload the APK file of your app, at most 100 MB. Tests always use the newest build.' }}</p> }</section>`,
  // The two panels then get the same distance as the others on the page.
  styles: `:host { display: contents; } p { margin: 0; }`,
})
export class AndroidApps {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText;
  readonly busy = signal(false);
  private name = '';
  readonly apps = resource({ params: () => `projects/${this.pid()}/android-apps`, loader: ({ params }) => this.api.get<AndroidApp[]>(params) });
  readonly workers = resource({ params: () => `projects/${this.pid()}/jobs/workers`, loader: ({ params }) => this.api.get<Worker[]>(params) });
  readonly ready = (): boolean => !!this.workers.value()?.some((w) => w.kind === 'android' && w.capabilities.ready);

  constructor() {
    effect((onCleanup) => { const timer = setInterval(() => this.workers.reload(), 15_000); onCleanup(() => clearInterval(timer)); });
  }
  size(bytes: number): string { return bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`; }

  choose(file: HTMLInputElement, name = ''): void { this.name = name; file.value = ''; file.click(); }
  async picked(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    if (this.name) {
      this.busy.set(true);
      if (await this.ui.run(() => this.upload(file, this.name), 'New build added')) this.apps.reload();
      this.busy.set(false);
      return;
    }
    if (await this.ui.form({
      title: 'Add app', action: 'Upload', text: file.name, fields: [{ name: 'name', label: 'Name of the app', hint: 'Later builds with the same name replace this one.' }],
      form: new FormGroup({ name: control(file.name.replace(/\.apk$/i, '').slice(0, 60), Validators.required, Validators.maxLength(60)) }), submit: (v) => this.upload(file, v['name']),
    })) { this.ui.toast('App added'); this.apps.reload(); }
  }
  private upload(file: File, name: string): Promise<unknown> { return this.api.upload(`projects/${this.pid()}/android-apps`, file, {}, { name }); }

  async installed(): Promise<void> {
    if (await this.ui.form({
      title: 'Use an installed app', action: 'Add app', text: 'For an app that is already on the device, for example one that comes with Android.',
      fields: [{ name: 'name', label: 'Name of the app' }, { name: 'package', label: 'Package', hint: 'For example com.android.settings' }],
      form: new FormGroup({ name: control('', Validators.required, Validators.maxLength(60)), package: control('', Validators.required, Validators.pattern(/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/)) }),
      submit: (v) => this.api.send('POST', `projects/${this.pid()}/android-apps`, v),
    })) { this.ui.toast('App added'); this.apps.reload(); }
  }
  async remove(a: AndroidApp): Promise<void> {
    if (await this.ui.confirm(`Delete ${a.name}?`, a.package ? 'The app stays on the device.' : `Its ${a.builds === 1 ? 'file is' : `${a.builds} builds are`} removed for good.`, 'Delete')
      && await this.ui.run(() => this.api.send('DELETE', `projects/${this.pid()}/android-apps/${encodeURIComponent(a.name)}`), 'App deleted')) this.apps.reload();
  }
}
