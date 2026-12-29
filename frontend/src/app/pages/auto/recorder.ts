import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, linkedSignal, OnDestroy, resource, signal, viewChild } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, label, tone } from '../../core/api';
import { CodeEditor } from '../../core/code-editor';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';
import type { Job } from './jobs';

interface Detail extends Job { recording: { startUrl: string; code: string; actions: { text: string; expected?: string }[]; fileId: string | null } | null; settings: { width: number; height: number } }
type Mode = 'use' | 'visible' | 'text' | 'value';

@Component({
  selector: 'q-recorder', imports: [RouterLink, MatButtonModule, MatButtonToggleModule, MatProgressBarModule, CodeEditor], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <a [routerLink]="['/p', pid(), 'scripts']">All scripts</a>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let j = data.value();
      <div class="head"><h1>{{ j.finishedAt ? 'Recording' : 'Recording a test' }}</h1>
        <div class="actions">
          @if (!j.finishedAt) { <button matButton="outlined" (click)="discard()">Discard</button><button matButton="filled" [disabled]="!steps().length || stopping()" (click)="stop()">{{ stopping() ? 'Finishing' : 'Finish recording' }}</button> }
          @else if (j.status === 'passed') {
            @if (j.recording?.fileId; as file) { <a matButton="filled" [routerLink]="['/p', pid(), 'scripts', file]">Open saved script</a> }
            @else { <button matButton="filled" (click)="save()">Save as script</button> }
          }
        </div></div>
      @if (!j.finishedAt) {
        <section class="panel">
          <header class="bar"><button matButton (click)="send({ type: 'back' })">Back</button><button matButton (click)="send({ type: 'reload' })">Reload</button>
            <input type="url" aria-label="Address" [value]="address()" (keydown.enter)="send({ type: 'navigate', url: $any($event.target).value })">
          </header>
          <div class="tools">
            <mat-button-toggle-group aria-label="What a click does" hideSingleSelectionIndicator [value]="mode()" (change)="mode.set($event.value)">
              <mat-button-toggle value="use">Use the page</mat-button-toggle><mat-button-toggle value="visible">Check visible</mat-button-toggle>
              <mat-button-toggle value="text">Check text</mat-button-toggle><mat-button-toggle value="value">Check value</mat-button-toggle></mat-button-toggle-group>
            <button matButton (click)="send({ type: 'account', field: 'username' })">Type test user name</button><button matButton (click)="send({ type: 'account', field: 'password' })">Type test password</button>
            <button matButton (click)="send({ type: 'undo' })">Remove last step</button>
          </div>
          @if (!ready()) { <mat-progress-bar mode="indeterminate" /><p class="empty">{{ j.status === 'queued' ? 'Waiting for a browser worker' : 'Opening the browser' }}</p> }
          <canvas #screen tabindex="0" role="application" aria-label="Browser under test. Click and type here." [class.check]="mode() !== 'use'" [hidden]="!ready()" [width]="j.settings.width" [height]="j.settings.height"
            (pointerdown)="pointer($event, 'down')" (pointerup)="pointer($event, 'up')" (pointermove)="move($event)" (wheel)="wheel($event)" (keydown)="key($event, 'down')" (keyup)="key($event, 'up')" (paste)="paste($event)" (contextmenu)="$event.preventDefault()"></canvas>
        </section>
        <section class="panel"><header><h2>Steps</h2></header><ol class="body">@for (s of steps(); track $index) { <li>{{ s }}</li> } @empty { <li class="muted">Nothing recorded yet</li> }</ol></section>
        <section class="panel"><header><h2>Script</h2></header><q-code [value]="code()" [readOnly]="true" label="Recorded script" /></section>
      } @else {
        <p><span class="tag" [class]="tone(j.status)">{{ j.status === 'passed' ? 'Ready to save' : label(j.status) }}</span></p>
        @if (j.error) { <p role="alert">{{ j.error }}</p> }
        @if (j.status === 'passed') { <section class="panel"><header><h2>Script</h2><span class="muted">Check and edit it before saving. It is saved as a draft.</span></header><q-code [(value)]="edited" label="Recorded script" /></section> }
      }
    }</div>`,
  styles: `
    .bar { flex-wrap: nowrap !important; justify-content: flex-start !important; } .bar input { flex: 1; min-width: 0; font: inherit; padding: 6px 10px; border: 1px solid var(--q-line); border-radius: 6px; background: var(--q-page); color: inherit; }
    .tools { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; padding: 10px 18px; border-bottom: 1px solid var(--q-line); }
    canvas { display: block; width: 100%; height: auto; background: #fff; touch-action: none; } canvas[hidden] { display: none; } canvas.check { cursor: crosshair; }
    canvas:focus-visible { outline: 3px solid var(--mat-sys-primary); outline-offset: -3px; }
    ol { margin: 0; padding-left: 40px !important; gap: 4px !important; }`,
})
export class Recorder implements OnDestroy {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly screen = viewChild<ElementRef<HTMLCanvasElement>>('screen');
  readonly pid = input.required<string>();
  readonly id = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  private readonly path = computed(() => `projects/${this.pid()}/jobs/${this.id()}`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Detail>(params) });
  readonly ready = signal(false);
  readonly stopping = signal(false);
  readonly address = signal('');
  readonly code = signal('');
  readonly steps = signal<string[]>([]);
  readonly mode = signal<Mode>('use');
  readonly edited = linkedSignal(() => this.data.value()?.recording?.code ?? '');
  private lastMove = 0;
  /** Asks for the picture until it arrives, because the worker's browser may open after this page. */
  private readonly join = setInterval(() => { if (!this.ready() && this.data.value() && !this.data.value()!.finishedAt) this.live.connection().emit('record', this.id()); }, 1000);

  constructor() {
    effect((onCleanup) => {
      const jobId = this.id();
      const rejoin = () => this.live.connection().emit('record', jobId);
      onCleanup(this.live.watch({ jobId }, {
        job: (j: { id: string }) => { if (j.id === jobId) this.data.reload(); },
        recording: (state: { url: string; code: string; steps: string[] }) => { this.address.set(state.url); this.code.set(state.code); this.steps.set(state.steps); },
        frame: (f: { data: ArrayBuffer }) => { void this.draw(f.data); }, connect: rejoin,
      }));
    });
  }
  ngOnDestroy(): void { clearInterval(this.join); }

  private async draw(data: ArrayBuffer): Promise<void> {
    const picture = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
    this.ready.set(true);
    const canvas = this.screen()?.nativeElement;
    canvas?.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
  }
  send(input: object): void { this.live.connection().emit('input', input); }

  private at(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const canvas = this.screen()!.nativeElement;
    const box = canvas.getBoundingClientRect();
    return { x: Math.round((e.clientX - box.left) * canvas.width / box.width), y: Math.round((e.clientY - box.top) * canvas.height / box.height) };
  }
  pointer(e: PointerEvent, action: 'down' | 'up'): void {
    e.preventDefault();
    this.screen()!.nativeElement.focus({ preventScroll: true });
    if (this.mode() !== 'use') {
      if (action === 'up') { this.send({ type: 'assert', kind: this.mode(), ...this.at(e) }); this.mode.set('use'); }
      return;
    }
    this.send({ type: 'mouse', action, ...this.at(e), button: (['left', 'middle', 'right'] as const)[e.button] ?? 'left', clicks: Math.max(1, e.detail) });
  }
  move(e: PointerEvent): void {
    if (Date.now() - this.lastMove < 60) return;
    this.lastMove = Date.now();
    this.send({ type: 'mouse', action: 'move', ...this.at(e) });
  }
  wheel(e: WheelEvent): void { e.preventDefault(); this.send({ type: 'wheel', dx: e.deltaX, dy: e.deltaY }); }
  key(e: KeyboardEvent, action: 'down' | 'up'): void {
    // Pasting goes through the paste event. Escape leaves the browser, so keyboard users are not caught in it.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return;
    if (e.key === 'Escape') { (e.target as HTMLElement).blur(); return; }
    if (e.key === 'Dead' || e.key === 'Unidentified' || e.key === 'Process') return;
    e.preventDefault();
    this.send({ type: 'key', action, key: e.key === ' ' ? 'Space' : e.key });
  }
  paste(e: ClipboardEvent): void { e.preventDefault(); const text = e.clipboardData?.getData('text/plain'); if (text) this.send({ type: 'text', text }); }

  stop(): void { this.stopping.set(true); this.send({ type: 'stop' }); }
  async discard(): Promise<void> {
    if (await this.ui.confirm('Discard this recording?', 'The browser is closed and the recorded steps are lost.', 'Discard')
      && await this.ui.run(() => this.api.send('POST', `${this.path()}/cancel`), 'Recording discarded')) void this.router.navigate(['/p', this.pid(), 'scripts']);
  }
  async save(): Promise<void> {
    let id = '';
    if (await this.ui.form({
      title: 'Save as script', action: 'Save script', form: new FormGroup({ path: control('tests/recorded.spec.ts', Validators.required, Validators.pattern(/^[\w-][\w.-]*(\/[\w-][\w.-]*)*\.spec\.ts$/)), testCaseTitle: control('', Validators.maxLength(300)) }),
      fields: [{ name: 'path', label: 'File', hint: 'Must end in .spec.ts' }, { name: 'testCaseTitle', label: 'Test case title', hint: 'Fill in to also create a test case from the steps' }],
      submit: async (v) => { id = (await this.api.send<{ id: string }>('POST', `${this.path()}/recording/script`, { path: v['path'], content: this.edited(), testCaseTitle: v['testCaseTitle'].trim() || undefined })).id; },
    })) void this.router.navigate(['/p', this.pid(), 'scripts', id]);
  }
}
