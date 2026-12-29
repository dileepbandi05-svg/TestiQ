import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, OnDestroy, resource, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api, errorText } from './api';
import { Ui } from './ui';

interface Evidence { id: string; stepPosition: number | null; fileName: string; contentType: string; sizeBytes: number; uploadedBy: string; createdAt: string }

/** Lists, adds, previews and downloads the evidence of a run or a defect. */
@Component({
  selector: 'q-evidence',
  imports: [DatePipe, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <header><h2>Evidence</h2>
        @if (!jobId()) { <button matButton="tonal" [disabled]="busy()" (click)="add()">{{ busy() ? 'Uploading' : 'Add file' }}</button> }</header>
      @if (files.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
      @for (f of files.value(); track f.id) {
        <div class="file">
          <div><b class="pre">{{ f.fileName }}</b>
            <div class="muted">{{ size(f.sizeBytes) }}, {{ f.uploadedBy }}, {{ f.createdAt | date: 'medium' }}{{ f.stepPosition ? ', step ' + f.stepPosition : '' }}</div></div>
          <div class="actions">
            @if (previewable(f)) { <button matButton (click)="toggle(f)">{{ shown()?.id === f.id ? 'Hide' : 'View' }}</button> }
            <button matButton (click)="download(f)">Download</button>
          </div>
          @if (shown(); as s) { @if (s.id === f.id) {
            @if (f.contentType.startsWith('image/')) { <img [src]="s.url" [alt]="f.fileName"> }
            @else if (f.contentType.startsWith('video/')) { <video [src]="s.url" controls></video> }
            @else { <pre>{{ s.text }}</pre> }
          } }
        </div>
      } @empty { @if (!files.isLoading() && !files.error()) { <p class="empty">{{ jobId() ? 'No files. They are stored when all tests have ended.' : 'No files yet. Screenshots, videos, logs, PDF and ZIP files up to 100 MB are accepted.' }}</p> } }
    </section>`,
  styles: `
    .file { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 16px; padding: 12px 18px; }
    .file + .file { border-top: 1px solid var(--q-line); }
    img, video, pre { width: 100%; max-height: 70vh; object-fit: contain; margin: 6px 0 0; background: var(--q-page); border-radius: 6px; }
    pre { overflow: auto; padding: 12px; box-sizing: border-box; font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }`,
})
export class EvidencePanel implements OnDestroy {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly projectId = input.required<string>();
  readonly executionId = input<string>();
  readonly defectId = input<string>();
  /** Evidence of an automated run, which only its worker adds. */
  readonly jobId = input<string>();
  readonly errorText = errorText;
  readonly busy = signal(false);
  readonly shown = signal<{ id: string; url: string; text: string } | null>(null);
  private readonly path = computed(() => `projects/${this.projectId()}/evidence`);
  readonly files = resource({
    params: () => ({ path: this.path(), query: { executionId: this.executionId(), defectId: this.defectId(), jobId: this.jobId() } }),
    loader: ({ params }) => this.api.get<Evidence[]>(params.path, params.query),
  });

  previewable(f: Evidence): boolean { return /^(image|video|text)\/|json/.test(f.contentType) && (f.sizeBytes < 2_000_000 || /^(image|video)/.test(f.contentType)); }
  size(bytes: number): string { return bytes < 1e3 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`; }

  async add(stepPosition?: number): Promise<void> {
    const file = await this.ui.pickFile('.png,.jpg,.jpeg,.webp,.mp4,.webm,.pdf,.zip,.txt,.log,.json,.har');
    if (!file) return;
    this.busy.set(true);
    const target: Record<string, string | number> = this.executionId() ? { executionId: this.executionId()! } : { defectId: this.defectId()! };
    if (stepPosition) target['stepPosition'] = stepPosition;
    if (await this.ui.run(() => this.api.upload(this.path(), file, target), 'File added')) this.files.reload();
    this.busy.set(false);
  }
  async toggle(f: Evidence): Promise<void> {
    const wasOpen = this.shown()?.id === f.id;
    this.close();
    if (wasOpen) return;
    try {
      const blob = await this.api.blob(`${this.path()}/${f.id}/content`);
      this.shown.set({ id: f.id, url: URL.createObjectURL(blob), text: /^text|json/.test(f.contentType) ? await blob.text() : '' });
    } catch (e) { this.ui.toast(errorText(e)); }
  }
  async download(f: Evidence): Promise<void> {
    try { await this.api.save(`${this.path()}/${f.id}/content`, f.fileName); } catch (e) { this.ui.toast(errorText(e)); }
  }
  private close(): void {
    const open = this.shown();
    if (open) URL.revokeObjectURL(open.url);
    this.shown.set(null);
  }
  ngOnDestroy(): void { this.close(); }
}
