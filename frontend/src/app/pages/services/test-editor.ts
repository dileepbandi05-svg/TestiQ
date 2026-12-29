import { ChangeDetectionStrategy, Component, computed, inject, input, OnInit, output, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Api, errorText } from '../../core/api';
import { control, Ui } from '../../core/ui';
import type { Kind } from '../auto/jobs';

export interface Check { type: string; operator: string; target?: string; value?: string }
export interface Extract { name: string; from: string; path: string }
export interface Definition {
  checks: Check[]; extract: Extract[]; timeoutMs: number;
  method?: string; path?: string; headers?: { name: string; value: string }[]; auth?: string; bodyType?: string; body?: string; followRedirects?: boolean; verifyCertificate?: boolean;
  sql?: string;
  users?: number; durationSeconds?: number; rampUpSeconds?: number; pauseMs?: number;
  signIn?: boolean; width?: number; height?: number; fullPage?: boolean; waitFor?: string; hide?: string[]; compare?: boolean; tolerance?: number; accessibility?: string;
  fresh?: boolean; record?: string; steps?: { action: string; by?: string; target?: string; value?: string }[];
}
export interface ServiceTest { id: string; name: string; definition: Definition; testCaseId: string | null; testCaseNumber: number | null; testCaseTitle: string | null; lastStatus: string | null }

const pick = (all: Record<string, string>) => Object.entries(all).map(([value, label]) => ({ value, label }));
const TYPES: Record<Kind, { value: string; label: string }[]> = {
  api: pick({ status: 'Status', json: 'JSON field', header: 'Header', body: 'Body', time: 'Time in ms' }),
  database: pick({ rows: 'Number of rows', value: 'Column, first row', every: 'Column, every row', time: 'Time in ms' }),
  performance: pick({ p95: '95% of answers, ms', p99: '99% of answers, ms', median: 'Median, ms', average: 'Average, ms', max: 'Slowest answer, ms', errors: 'Failed requests, %', throughput: 'Requests per second' }),
  visual: [], android: [],
};
const OPERATORS = pick({
  equals: 'equals', not_equals: 'does not equal', contains: 'contains', not_contains: 'does not contain', greater: 'is greater than', less: 'is less than', matches: 'matches expression', exists: 'has a value', not_exists: 'has no value',
});
const TARGETS: Record<string, string> = { json: 'Field, e.g. items[0].name', header: 'Header name', value: 'Column', every: 'Column' };

const checkGroup = (c: Check) => new FormGroup({ type: control(c.type), target: control(c.target ?? ''), operator: control(c.operator), value: control(c.value ?? '') });
const pairGroup = (name = '', value = '') => new FormGroup({ name: control(name, Validators.required), value: control(value) });
const extractGroup = (from: string, name = '', path = '') => new FormGroup({ name: control(name, Validators.required, Validators.pattern(/^[A-Za-z_]\w{0,59}$/)), from: control(from), path: control(path, Validators.required) });

const whole = (value: number, min: number, max: number) => control(String(value), Validators.required, Validators.pattern(/^\d+$/), Validators.min(min), Validators.max(max));

/** Edits one API request, load test or database query with its checks. */
@Component({
  selector: 'q-test-editor', imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="body" [formGroup]="form" (ngSubmit)="save()">
    <div class="fields">
      <mat-form-field appearance="outline" class="wide"><mat-label>Test name</mat-label><input matInput formControlName="name" autocomplete="off"><mat-error>Enter a name</mat-error></mat-form-field>
      @if (kind() !== 'database') {
        <div class="wide line">
          <mat-form-field appearance="outline" class="short"><mat-label>Method</mat-label><mat-select formControlName="method">@for (m of methods; track m) { <mat-option [value]="m">{{ m }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field appearance="outline" class="grow"><mat-label>Path</mat-label><input matInput formControlName="path" autocomplete="off"><mat-hint>Added to the address of the environment, for example /users?active=true</mat-hint><mat-error>Begin with one slash, without spaces</mat-error></mat-form-field>
        </div>
        <mat-form-field appearance="outline"><mat-label>Sign-in</mat-label><mat-select formControlName="auth"><mat-option value="none">None</mat-option><mat-option value="basic">Test account (Basic)</mat-option></mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Body type</mat-label><mat-select formControlName="bodyType"><mat-option value="none">No body</mat-option><mat-option value="json">JSON</mat-option><mat-option value="form">Form</mat-option><mat-option value="text">Text</mat-option></mat-select></mat-form-field>
        @if (form.controls.bodyType.value !== 'none') {
          <mat-form-field appearance="outline" class="wide"><mat-label>Request body</mat-label><textarea matInput formControlName="body" rows="7" class="code" spellcheck="false"></textarea></mat-form-field>
        }
      } @else {
        <mat-form-field appearance="outline" class="wide"><mat-label>Query</mat-label><textarea matInput formControlName="sql" rows="7" class="code" spellcheck="false"></textarea>
          <mat-hint>One statement that only reads. At most 1000 rows are looked at.</mat-hint><mat-error>Write a query</mat-error></mat-form-field>
      }
    </div>

    @if (kind() !== 'database') {
      <h3>Headers</h3>
      @for (h of form.controls.headers.controls; track h; let i = $index) {
        <div class="line" [formGroup]="h">
          <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Header name</mat-label><input matInput formControlName="name" autocomplete="off"></mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>Header value</mat-label><input matInput formControlName="value" autocomplete="off"></mat-form-field>
          <button matButton type="button" [attr.aria-label]="'Remove header ' + (i + 1)" (click)="form.controls.headers.removeAt(i)">Remove</button></div>
      }
      <div><button matButton type="button" (click)="form.controls.headers.push(pair())">Add header</button></div>
    }

    @if (kind() === 'performance') {
      <h3>Load</h3>
      <div class="fields">
        <mat-form-field appearance="outline"><mat-label>Users at the same time</mat-label><input matInput formControlName="users" inputmode="numeric" autocomplete="off"><mat-hint>Each waits for its answer before it sends again</mat-hint><mat-error>1 to 200</mat-error></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Duration in seconds</mat-label><input matInput formControlName="durationSeconds" inputmode="numeric" autocomplete="off"><mat-error>1 to 600</mat-error></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Start users over, seconds</mat-label><input matInput formControlName="rampUpSeconds" inputmode="numeric" autocomplete="off"><mat-error>0 to 600, less than the duration</mat-error></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Pause between requests, ms</mat-label><input matInput formControlName="pauseMs" inputmode="numeric" autocomplete="off"><mat-error>0 to 60000</mat-error></mat-form-field>
      </div>
    }

    <h3>Checks</h3>
    @for (c of form.controls.checks.controls; track c; let i = $index) {
      <div class="line" [formGroup]="c" role="group" [attr.aria-label]="'Check ' + (i + 1)">
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Look at</mat-label><mat-select formControlName="type">@for (t of types(); track t.value) { <mat-option [value]="t.value">{{ t.label }}</mat-option> }</mat-select></mat-form-field>
        @if (targets[c.controls.type.value]; as target) { <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>{{ target }}</mat-label><input matInput formControlName="target" autocomplete="off"></mat-form-field> }
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Comparison</mat-label><mat-select formControlName="operator">@for (o of operators(); track o.value) { <mat-option [value]="o.value">{{ o.label }}</mat-option> }</mat-select></mat-form-field>
        @if (needsValue(c.controls.operator.value)) { <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>Expected value</mat-label><input matInput formControlName="value" autocomplete="off"></mat-form-field> }
        <button matButton type="button" [attr.aria-label]="'Remove check ' + (i + 1)" (click)="form.controls.checks.removeAt(i)">Remove</button></div>
    }
    <div><button matButton type="button" (click)="addCheck()">Add check</button></div>

    @if (kind() !== 'performance') {
    <h3>Values for later tests</h3>
    <p class="muted">Keeps a value from the answer, for example a token. Tests further down use it as {{ '{' + '{name}' + '}' }}.</p>
    @for (e of form.controls.extract.controls; track e; let i = $index) {
      <div class="line" [formGroup]="e">
        <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Variable name</mat-label><input matInput formControlName="name" autocomplete="off"></mat-form-field>
        @if (kind() === 'api') { <mat-form-field appearance="outline" subscriptSizing="dynamic"><mat-label>Take from</mat-label><mat-select formControlName="from"><mat-option value="json">JSON field</mat-option><mat-option value="header">Header</mat-option></mat-select></mat-form-field> }
        <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow"><mat-label>{{ kind() === 'api' ? 'Field or header' : 'Column, first row' }}</mat-label><input matInput formControlName="path" autocomplete="off"></mat-form-field>
        <button matButton type="button" [attr.aria-label]="'Remove value ' + (i + 1)" (click)="form.controls.extract.removeAt(i)">Remove</button></div>
    }
    <div><button matButton type="button" (click)="form.controls.extract.push(extracted())">Keep a value</button></div>
    }

    <h3>Options</h3>
    <div class="fields">
      <mat-form-field appearance="outline"><mat-label>{{ kind() === 'performance' ? 'Time limit per request, s' : 'Time limit in seconds' }}</mat-label><input matInput formControlName="timeout" autocomplete="off"><mat-error>0.1 to 120</mat-error></mat-form-field>
      @if (kind() !== 'database') {
        <mat-form-field appearance="outline"><mat-label>Redirects</mat-label><mat-select formControlName="followRedirects"><mat-option [value]="true">Follow</mat-option><mat-option [value]="false">Do not follow</mat-option></mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Certificate</mat-label><mat-select formControlName="verifyCertificate"><mat-option [value]="true">Must be valid</mat-option><mat-option [value]="false">Accept any</mat-option></mat-select></mat-form-field>
      }
      <mat-form-field appearance="outline" class="wide"><mat-label>Test case</mat-label><mat-select formControlName="testCaseId"><mat-option value="">Not linked</mat-option>@for (c of cases(); track c.value) { <mat-option [value]="c.value">{{ c.label }}</mat-option> }</mat-select>
        <mat-hint>Every run is then recorded in the history of the test case.</mat-hint></mat-form-field>
    </div>
    @if (error()) { <p role="alert" class="error">{{ error() }}</p> }
    <div class="actions"><button matButton="filled" type="submit" [disabled]="busy()">Save test</button><button matButton type="button" (click)="closed.emit(false)">Cancel</button></div>
  </form>`,
  styles: `h3 { margin: 4px 0 0; font-size: 14px; } .line { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; } .line mat-form-field { width: 190px; } .line .short { width: 120px; } .line .grow { flex: 1 1 200px; }
    .code { font: 12.5px/1.5 ui-monospace, 'Cascadia Code', Consolas, monospace; } .error { color: var(--q-bad); }`,
})
export class TestEditor implements OnInit {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly kind = input.required<Kind>();
  /** Path of the collection in the API. */
  readonly collection = input.required<string>();
  readonly test = input<ServiceTest | null>(null);
  readonly cases = input<{ value: string; label: string }[]>([]);
  /** True when something was saved. */
  readonly closed = output<boolean>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  readonly operators = computed(() => this.kind() === 'performance' ? OPERATORS.filter((o) => ['less', 'greater'].includes(o.value)) : OPERATORS); readonly targets = TARGETS; readonly pair = pairGroup;
  readonly types = computed(() => TYPES[this.kind()]);
  readonly needsValue = (operator: string) => !['exists', 'not_exists'].includes(operator);
  readonly form = new FormGroup({
    name: control('', Validators.required, Validators.maxLength(200)), testCaseId: control(''), timeout: control('30', Validators.required, Validators.pattern(/^\d+(\.\d+)?$/), Validators.min(0.1), Validators.max(120)),
    method: control('GET'), path: control('/', Validators.pattern(/^\/(?!\/)[^\s#]*$/), Validators.required), auth: control('none'), bodyType: control('none'), body: control(''),
    followRedirects: new FormControl(true, { nonNullable: true }), verifyCertificate: new FormControl(true, { nonNullable: true }), sql: control('', Validators.required),
    users: whole(10, 1, 200), durationSeconds: whole(30, 1, 600), rampUpSeconds: whole(5, 0, 600), pauseMs: whole(1000, 0, 60_000),
    headers: new FormArray<ReturnType<typeof pairGroup>>([]), checks: new FormArray<ReturnType<typeof checkGroup>>([]), extract: new FormArray<ReturnType<typeof extractGroup>>([]),
  });

  ngOnInit(): void {
    const request = this.kind() !== 'database';
    if (this.kind() !== 'performance') for (const name of ['users', 'durationSeconds', 'rampUpSeconds', 'pauseMs'] as const) this.form.controls[name].disable();
    if (request) this.form.controls.sql.disable(); else this.form.controls.path.disable();
    const t = this.test();
    if (!t) { this.addCheck(); if (this.kind() === 'performance') this.form.controls.checks.push(checkGroup({ type: 'errors', operator: 'less', value: '1' })); return; }
    const { checks, extract = [], headers = [], timeoutMs, users = 1, durationSeconds = 1, rampUpSeconds = 0, pauseMs = 0, ...d } = t.definition;
    this.form.patchValue({ ...d, users: String(users), durationSeconds: String(durationSeconds), rampUpSeconds: String(rampUpSeconds), pauseMs: String(pauseMs), name: t.name, testCaseId: t.testCaseId ?? '', timeout: String(timeoutMs / 1000) });
    for (const h of headers) this.form.controls.headers.push(pairGroup(h.name, h.value));
    for (const c of checks) this.form.controls.checks.push(checkGroup(c));
    for (const e of extract) this.form.controls.extract.push(extractGroup(e.from, e.name, e.path));
  }
  addCheck(): void { this.form.controls.checks.push(checkGroup(this.kind() === 'performance' ? { type: 'p95', operator: 'less', value: '1000' } : this.kind() === 'api' ? { type: 'status', operator: 'equals', value: '200' } : { type: 'rows', operator: 'equals', value: '1' })); }
  extracted() { return extractGroup(this.kind() === 'api' ? 'json' : 'column'); }

  async save(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(this.form.invalid ? 'Some fields need your attention.' : '');
    if (this.form.invalid || this.busy()) return;
    const v = this.form.getRawValue();
    const common = {
      timeoutMs: Math.round(Number(v.timeout) * 1000), ...(this.kind() !== 'performance' && { extract: v.extract }),
      checks: v.checks.map((c) => ({ type: c.type, operator: c.operator, ...(TARGETS[c.type] && { target: c.target }), ...(this.needsValue(c.operator) && { value: c.value }) })),
    };
    const request = { ...common, method: v.method, path: v.path, headers: v.headers, auth: v.auth, bodyType: v.bodyType, body: v.bodyType === 'none' ? '' : v.body, followRedirects: v.followRedirects, verifyCertificate: v.verifyCertificate };
    const definition = this.kind() === 'api' ? { api: request }
      : this.kind() === 'performance' ? { performance: { ...request, users: Number(v.users), durationSeconds: Number(v.durationSeconds), rampUpSeconds: Number(v.rampUpSeconds), pauseMs: Number(v.pauseMs) } }
      : { database: { ...common, sql: v.sql } };
    this.busy.set(true);
    try {
      const id = this.test()?.id;
      await this.api.send(id ? 'PUT' : 'POST', `${this.collection()}/tests${id ? `/${id}` : ''}`, { name: v.name, testCaseId: v.testCaseId || null, ...definition });
      this.ui.toast('Test saved');
      this.closed.emit(true);
    } catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}
