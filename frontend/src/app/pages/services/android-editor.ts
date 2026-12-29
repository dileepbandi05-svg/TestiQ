import { ChangeDetectionStrategy, Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Api, errorText } from '../../core/api';
import { control, Ui } from '../../core/ui';
import type { ServiceTest } from './test-editor';

const pick = (all: Record<string, string>) => Object.entries(all).map(([value, label]) => ({ value, label }));
const ACTIONS = pick({ tap: 'Tap', long_press: 'Hold', swipe: 'Swipe', type: 'Type', clear: 'Clear a field', scroll_to: 'Scroll to', back: 'Go back', restart: 'Close and open the app', picture: 'Take a picture', see: 'Should see', not_see: 'Should not see', equals: 'Text should be', contains: 'Text should contain' });
const WAYS = pick({ text: 'Text', part: 'Part of its text', id: 'Id', description: 'Description', xpath: 'XPath' });
const DIRECTIONS = pick({ up: 'Up', down: 'Down', left: 'Left', right: 'Right' });
const ALONE = ['back', 'restart', 'picture'], WITH_VALUE = ['type', 'equals', 'contains'], CHECKS = ['see', 'not_see', 'equals', 'contains'];
export interface AndroidStep { action: string; by?: string; target?: string; value?: string }
const stepGroup = (s: AndroidStep) => new FormGroup({ action: control(s.action), by: control(s.by ?? 'text'), target: control(s.target ?? '', Validators.maxLength(1000)), value: control(s.action === 'swipe' ? '' : s.value ?? '', Validators.maxLength(5000)), direction: control(s.action === 'swipe' ? s.value ?? 'up' : 'up') });

/** Edits an Android test: what to do in the app, and what should then be seen. */
@Component({
  selector: 'q-android-editor', imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="body" [formGroup]="form" (ngSubmit)="save()">
    <div class="fields">
      <mat-form-field appearance="outline" class="wide"><mat-label>Test name</mat-label><input matInput formControlName="name" autocomplete="off"><mat-error>Enter a name</mat-error></mat-form-field>
    </div>
    <h3>Steps</h3>
    <p class="muted">The app is opened first. Write {{ '{' + '{username}' + '}' }} and {{ '{' + '{password}' + '}' }} for the test account of the environment, or the name of a secret.</p>
    <div formArrayName="steps">
      @for (s of steps.controls; track s; let i = $index) {
        <div class="step" [formGroupName]="i" role="group" [attr.aria-label]="'Step ' + (i + 1)"><span class="muted">{{ i + 1 }}</span>
          <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Action</mat-label><mat-select formControlName="action">@for (a of actions; track a.value) { <mat-option [value]="a.value">{{ a.label }}</mat-option> }</mat-select></mat-form-field>
          @if (s.value.action === 'swipe') { <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Finger moves</mat-label><mat-select formControlName="direction">@for (d of directions; track d.value) { <mat-option [value]="d.value">{{ d.label }}</mat-option> }</mat-select></mat-form-field> }
          @if (!alone(s.value.action!)) {
            <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Find by</mat-label><mat-select formControlName="by">@for (w of ways; track w.value) { <mat-option [value]="w.value">{{ w.label }}</mat-option> }</mat-select></mat-form-field>
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>{{ s.value.action === 'swipe' ? 'Element, or empty for the screen' : 'Element' }}</mat-label><input matInput formControlName="target" autocomplete="off"></mat-form-field>
          }
          @if (withValue(s.value.action!)) { <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>Text</mat-label><input matInput formControlName="value" autocomplete="off"></mat-form-field> }
          <span class="tools">
            <button matIconButton type="button" [disabled]="i === 0" [attr.aria-label]="'Move step ' + (i + 1) + ' up'" (click)="move(i)"><mat-icon>arrow_upward</mat-icon></button>
            <button matIconButton type="button" [attr.aria-label]="'Add a step after step ' + (i + 1)" (click)="add(i + 1)"><mat-icon>add</mat-icon></button>
            <button matIconButton type="button" [disabled]="steps.length === 1" [attr.aria-label]="'Remove step ' + (i + 1)" (click)="steps.removeAt(i)"><mat-icon>close</mat-icon></button></span></div>
      }
    </div>
    <div><button matButton="tonal" type="button" (click)="add(steps.length)">Add step</button></div>

    <h3>Options</h3>
    <div class="fields">
      <mat-form-field appearance="outline"><mat-label>Start with</mat-label><mat-select formControlName="fresh"><mat-option [value]="true">An empty app, as after installing</mat-option><mat-option [value]="false">What earlier tests left</mat-option></mat-select>
        <mat-hint>Empty deletes the data of the app.</mat-hint></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Video of the screen</mat-label><mat-select formControlName="record"><mat-option value="failed">Keep if the test fails</mat-option><mat-option value="always">Always keep</mat-option><mat-option value="off">No video</mat-option></mat-select></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Seconds to wait for an element</mat-label><input matInput formControlName="timeout" autocomplete="off"><mat-error>1 to 120</mat-error></mat-form-field>
      <mat-form-field appearance="outline" class="wide"><mat-label>Test case</mat-label><mat-select formControlName="testCaseId"><mat-option value="">Not linked</mat-option>@for (c of cases(); track c.value) { <mat-option [value]="c.value">{{ c.label }}</mat-option> }</mat-select>
        <mat-hint>Every run is then recorded in the history of the test case.</mat-hint></mat-form-field>
    </div>
    @if (error()) { <p role="alert" class="error">{{ error() }}</p> }
    <div class="actions"><button matButton="filled" type="submit" [disabled]="busy()">Save test</button><button matButton type="button" (click)="closed.emit(false)">Cancel</button></div>
  </form>`,
  styles: `h3 { margin: 4px 0 0; font-size: 14px; } p { margin: 4px 0; } .error { color: var(--q-bad); } .step { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 0; }
    .step mat-form-field { flex: 0 1 180px; } .step .grow { flex: 1 1 200px; } .tools { margin-left: auto; white-space: nowrap; }`,
})
export class AndroidEditor implements OnInit {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  /** Path of the collection in the API. */
  readonly collection = input.required<string>();
  readonly test = input<ServiceTest | null>(null);
  readonly cases = input<{ value: string; label: string }[]>([]);
  /** True when something was saved. */
  readonly closed = output<boolean>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly actions = ACTIONS; readonly ways = WAYS; readonly directions = DIRECTIONS;
  readonly alone = (action: string): boolean => ALONE.includes(action);
  readonly withValue = (action: string): boolean => WITH_VALUE.includes(action);
  readonly steps = new FormArray([stepGroup({ action: 'tap' }), stepGroup({ action: 'see' })]);
  readonly form = new FormGroup({
    name: control('', Validators.required, Validators.maxLength(200)), testCaseId: control(''), fresh: new FormControl(true, { nonNullable: true }), record: control('failed'), steps: this.steps,
    timeout: control('15', Validators.required, Validators.pattern(/^\d+(\.\d+)?$/), Validators.min(1), Validators.max(120)),
  });

  ngOnInit(): void {
    const t = this.test();
    if (!t) return;
    this.steps.clear();
    for (const s of t.definition.steps ?? []) this.steps.push(stepGroup(s));
    this.form.patchValue({ name: t.name, testCaseId: t.testCaseId ?? '', fresh: t.definition.fresh, record: t.definition.record ?? 'failed', timeout: String(t.definition.timeoutMs / 1000) });
  }
  add(at: number): void { this.steps.insert(at, stepGroup({ action: 'tap' })); }
  move(i: number): void { const s = this.steps.at(i); this.steps.removeAt(i); this.steps.insert(i - 1, s); }

  async save(): Promise<void> {
    this.form.markAllAsTouched();
    const v = this.form.getRawValue();
    const steps = v.steps.map((s) => ({ action: s.action, ...(!ALONE.includes(s.action) && (s.action !== 'swipe' || s.target.trim()) && { by: s.by, target: s.target.trim() }), ...(s.action === 'swipe' && { value: s.direction }), ...(WITH_VALUE.includes(s.action) && { value: s.value }) }));
    const without = steps.findIndex((s) => 'by' in s && !s.target);
    this.error.set(this.form.invalid ? 'Some fields need your attention.' : without >= 0 ? `Step ${without + 1}: say which element.`
      : !steps.some((s) => CHECKS.includes(s.action)) ? 'Add a step that checks something, such as "Should see".' : '');
    if (this.error() || this.busy()) return;
    this.busy.set(true);
    try {
      const id = this.test()?.id;
      await this.api.send(id ? 'PUT' : 'POST', `${this.collection()}/tests${id ? `/${id}` : ''}`,
        { name: v.name, testCaseId: v.testCaseId || null, android: { fresh: v.fresh, record: v.record, steps, timeoutMs: Math.round(Number(v.timeout) * 1000) } });
      this.ui.toast('Test saved');
      this.closed.emit(true);
    } catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}
