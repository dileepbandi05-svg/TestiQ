import { afterNextRender, ChangeDetectionStrategy, Component, ElementRef, inject, Injectable, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, ValidatorFn } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { errorText } from './api';

/** A text control that is never null. */
export const control = (value: string, ...validators: ValidatorFn[]) => new FormControl(value, { nonNullable: true, validators });

export interface Field {
  name: string; label: string; hint?: string; type?: 'text' | 'password' | 'textarea' | 'select' | 'multi' | 'email' | 'url';
  options?: { value: string; label: string }[];
}
export interface FormDialogData {
  title: string; action: string; text?: string; fields: Field[]; form: FormGroup;
  /** Runs on submit. The dialog stays open and shows the message when this rejects. */
  submit: (value: Record<string, any>) => Promise<unknown>;
}

@Component({
  selector: 'q-form-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <form [formGroup]="data.form" (ngSubmit)="save()">
      <mat-dialog-content class="form">
        @if (data.text) { <p class="muted">{{ data.text }}</p> }
        @for (f of data.fields; track f.name) {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>{{ f.label }}</mat-label>
            @switch (f.type) {
              @case ('select') {
                <mat-select [formControlName]="f.name">
                  @for (o of f.options; track o.value) { <mat-option [value]="o.value">{{ o.label }}</mat-option> }
                </mat-select>
              }
              @case ('multi') {
                <mat-select [formControlName]="f.name" multiple>
                  @for (o of f.options; track o.value) { <mat-option [value]="o.value">{{ o.label }}</mat-option> }
                </mat-select>
              }
              @case ('textarea') { <textarea matInput rows="3" [formControlName]="f.name"></textarea> }
              @default { <input matInput [type]="f.type ?? 'text'" [formControlName]="f.name" autocomplete="off"> }
            }
            @if (f.hint) { <mat-hint>{{ f.hint }}</mat-hint> }
            <mat-error>{{ f.hint ?? 'Enter a valid ' + f.label.toLowerCase() }}</mat-error>
          </mat-form-field>
        }
        @if (error()) { <p role="alert" style="color: var(--q-bad)">{{ error() }}</p> }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="busy()">{{ data.action }}</button>
      </mat-dialog-actions>
    </form>`,
})
export class FormDialog {
  readonly data = inject<FormDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<FormDialog, boolean>);
  readonly busy = signal(false);
  readonly error = signal('');

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => host.querySelector<HTMLElement>('input, textarea, mat-select')?.focus());
  }

  async save(): Promise<void> {
    this.data.form.markAllAsTouched();
    if (this.data.form.invalid || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.data.submit(this.data.form.getRawValue());
      this.ref.close(true);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  selector: 'q-confirm-dialog',
  imports: [MatDialogModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>{{ data.text }}</mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false">Cancel</button>
      <button mat-flat-button [mat-dialog-close]="true">{{ data.action }}</button>
    </mat-dialog-actions>`,
})
export class ConfirmDialog {
  readonly data = inject<{ title: string; text: string; action: string }>(MAT_DIALOG_DATA);
}

@Injectable({ providedIn: 'root' })
export class Ui {
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);

  // Material's default puts the cursor into the first field only after the opening animation, in the middle of fast typing.
  async form(data: FormDialogData): Promise<boolean> {
    return (await firstValueFrom(this.dialog.open(FormDialog, { data, autoFocus: 'dialog' }).afterClosed())) === true;
  }
  async confirm(title: string, text: string, action: string): Promise<boolean> {
    return (await firstValueFrom(this.dialog.open(ConfirmDialog, { data: { title, text, action }, maxWidth: 440 }).afterClosed())) === true;
  }
  toast(text: string): void { this.snack.open(text, undefined, { duration: 3500 }); }

  /** Asks for a file with the browser's own picker. */
  pickFile(accept: string): Promise<File | undefined> {
    return new Promise((resolve) => {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept });
      input.onchange = () => resolve(input.files?.[0]);
      input.oncancel = () => resolve(undefined);
      input.click();
    });
  }

  /** Runs an action and reports either outcome. */
  async run(work: () => Promise<unknown>, done: string): Promise<boolean> {
    try { await work(); this.toast(done); return true; }
    catch (e) { this.snack.open(errorText(e), 'Close'); return false; }
  }
}
