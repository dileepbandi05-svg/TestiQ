import { ChangeDetectionStrategy, Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Api, errorText } from '../../core/api';
import { control, Ui } from '../../core/ui';
import type { ServiceTest } from './test-editor';

const whole = (value: number, min: number, max: number) => control(String(value), Validators.required, Validators.pattern(/^\d+$/), Validators.min(min), Validators.max(max));
const yes = (value: boolean) => new FormControl(value, { nonNullable: true });
const SIZES = [{ label: 'Desktop, 1280 × 720', width: 1280, height: 720 }, { label: 'Large desktop, 1920 × 1080', width: 1920, height: 1080 }, { label: 'Tablet, 820 × 1180', width: 820, height: 1180 }, { label: 'Phone, 390 × 844', width: 390, height: 844 }];

/** Edits a page test: which page, its picture and its accessibility. */
@Component({
  selector: 'q-page-editor', imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="body" [formGroup]="form" (ngSubmit)="save()">
    <div class="fields">
      <mat-form-field appearance="outline" class="wide"><mat-label>Test name</mat-label><input matInput formControlName="name" autocomplete="off"><mat-error>Enter a name</mat-error></mat-form-field>
      <mat-form-field appearance="outline" class="wide"><mat-label>Path</mat-label><input matInput formControlName="path" autocomplete="off"><mat-hint>Added to the address of the environment, for example /members</mat-hint><mat-error>Begin with one slash, without spaces</mat-error></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Sign in</mat-label><mat-select formControlName="signIn"><mat-option [value]="false">No</mat-option><mat-option [value]="true">With the test account</mat-option></mat-select></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Window size</mat-label><mat-select [value]="size()" (selectionChange)="resize($event.value)">@for (s of sizes; track s.label) { <mat-option [value]="s.label">{{ s.label }}</mat-option> }<mat-option value="">Other</mat-option></mat-select></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Width</mat-label><input matInput formControlName="width" inputmode="numeric" autocomplete="off"><mat-error>320 to 3840</mat-error></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Height</mat-label><input matInput formControlName="height" inputmode="numeric" autocomplete="off"><mat-error>320 to 2160</mat-error></mat-form-field>
    </div>

    <h3>Picture</h3>
    <div class="fields">
      <mat-form-field appearance="outline"><mat-label>Compare pictures</mat-label><mat-select formControlName="compare"><mat-option [value]="true">Yes</mat-option><mat-option [value]="false">No</mat-option></mat-select></mat-form-field>
      @if (form.controls.compare.value) {
        <mat-form-field appearance="outline"><mat-label>Part of the page</mat-label><mat-select formControlName="fullPage"><mat-option [value]="true">Whole page</mat-option><mat-option [value]="false">What fits into the window</mat-option></mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Allowed difference in %</mat-label><input matInput formControlName="tolerance" inputmode="decimal" autocomplete="off"><mat-error>0 to 100, two decimals</mat-error></mat-form-field>
        <mat-form-field appearance="outline" class="wide"><mat-label>Parts to cover</mat-label><textarea matInput formControlName="hide" rows="3" class="code" spellcheck="false"></textarea>
          <mat-hint>One CSS selector in each line, for parts that always differ, for example .today</mat-hint></mat-form-field>
      }
    </div>

    <h3>Accessibility</h3>
    <div class="fields"><mat-form-field appearance="outline"><mat-label>Fail for problems that are</mat-label><mat-select formControlName="accessibility">@for (l of levels; track l.value) { <mat-option [value]="l.value">{{ l.label }}</mat-option> }</mat-select></mat-form-field></div>

    <h3>Options</h3>
    <div class="fields">
      <mat-form-field appearance="outline"><mat-label>Wait for</mat-label><input matInput formControlName="waitFor" autocomplete="off"><mat-hint>CSS selector that appears when the page is ready. Optional.</mat-hint></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Time limit in seconds</mat-label><input matInput formControlName="timeout" autocomplete="off"><mat-error>1 to 120</mat-error></mat-form-field>
      <mat-form-field appearance="outline" class="wide"><mat-label>Test case</mat-label><mat-select formControlName="testCaseId"><mat-option value="">Not linked</mat-option>@for (c of cases(); track c.value) { <mat-option [value]="c.value">{{ c.label }}</mat-option> }</mat-select>
        <mat-hint>Every run is then recorded in the history of the test case.</mat-hint></mat-form-field>
    </div>
    @if (error()) { <p role="alert" class="error">{{ error() }}</p> }
    <div class="actions"><button matButton="filled" type="submit" [disabled]="busy()">Save test</button><button matButton type="button" (click)="closed.emit(false)">Cancel</button></div>
  </form>`,
  styles: `h3 { margin: 4px 0 0; font-size: 14px; } .code { font: 12.5px/1.5 ui-monospace, 'Cascadia Code', Consolas, monospace; } .error { color: var(--q-bad); }`,
})
export class PageEditor implements OnInit {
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
  readonly sizes = SIZES;
  readonly levels = [
    { value: 'off', label: 'Do not check' }, { value: 'critical', label: 'critical' }, { value: 'serious', label: 'serious or worse' }, { value: 'moderate', label: 'moderate or worse' }, { value: 'minor', label: 'of any kind' },
  ];
  readonly form = new FormGroup({
    name: control('', Validators.required, Validators.maxLength(200)), testCaseId: control(''), path: control('/', Validators.required, Validators.pattern(/^\/(?!\/)\S*$/)), signIn: yes(false),
    width: whole(1280, 320, 3840), height: whole(720, 320, 2160), compare: yes(true), fullPage: yes(true),
    tolerance: control('0.1', Validators.required, Validators.pattern(/^\d+(\.\d{1,2})?$/), Validators.max(100)), hide: control(''), accessibility: control('serious'),
    waitFor: control('', Validators.maxLength(500)), timeout: control('30', Validators.required, Validators.pattern(/^\d+(\.\d+)?$/), Validators.min(1), Validators.max(120)),
  });

  ngOnInit(): void {
    const t = this.test();
    if (!t) return;
    const { signIn, fullPage, compare, accessibility, path, waitFor = '', width, height, tolerance, hide = [], timeoutMs } = t.definition;
    this.form.patchValue({ name: t.name, testCaseId: t.testCaseId ?? '', signIn, fullPage, compare, accessibility, path, waitFor, width: String(width), height: String(height), tolerance: String(tolerance), hide: hide.join('\n'), timeout: String(timeoutMs / 1000) });
  }
  size(): string { const v = this.form.getRawValue(); return SIZES.find((s) => String(s.width) === v.width && String(s.height) === v.height)?.label ?? ''; }
  resize(label: string): void { const s = SIZES.find((x) => x.label === label); if (s) this.form.patchValue({ width: String(s.width), height: String(s.height) }); }

  async save(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(this.form.invalid ? 'Some fields need your attention.' : '');
    if (this.form.invalid || this.busy()) return;
    const { name, testCaseId, timeout, hide, waitFor, ...v } = this.form.getRawValue();
    const visual = {
      ...v, width: Number(v.width), height: Number(v.height), tolerance: Number(v.tolerance), timeoutMs: Math.round(Number(timeout) * 1000),
      hide: hide.split('\n').map((l) => l.trim()).filter(Boolean), ...(waitFor.trim() && { waitFor: waitFor.trim() }),
    };
    this.busy.set(true);
    try {
      const id = this.test()?.id;
      await this.api.send(id ? 'PUT' : 'POST', `${this.collection()}/tests${id ? `/${id}` : ''}`, { name, testCaseId: testCaseId || null, visual });
      this.ui.toast('Test saved');
      this.closed.emit(true);
    } catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}
