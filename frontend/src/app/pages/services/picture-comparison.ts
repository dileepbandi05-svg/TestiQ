import { ChangeDetectionStrategy, Component, inject, input, OnDestroy, output, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api, errorText, Session } from '../../core/api';
import { Ui } from '../../core/ui';

const KINDS = [{ suffix: '-baseline.png', label: 'Approved picture' }, { suffix: '-actual.png', label: 'This run' }, { suffix: '-difference.png', label: 'Differences in red' }];

/** The pictures of a page test side by side. A person decides whether the new one is right. */
@Component({
  selector: 'q-picture-comparison', imports: [MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (pictures.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (pictures.value()?.length) {
      <div class="pictures">@for (p of pictures.value(); track p.label) { <figure><figcaption>{{ p.label }}</figcaption><a [href]="p.url" target="_blank" [attr.aria-label]="'Open full size: ' + p.label"><img [src]="p.url" [alt]="p.label + ' of ' + result().title"></a></figure> }</div>
      @if (result().isBaseline) { <p class="muted">The picture of this run is the approved one for this environment. Later runs are compared with it.</p> }
      @else if (session.can('automation.manage')) { <div class="actions"><button matButton="filled" [attr.aria-label]="'Approve the new picture of ' + result().title" (click)="approve()">Approve new picture</button></div> }
    }`,
  styles: `:host { display: grid; gap: 12px; min-width: 0; } .pictures { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 16px; } figure { margin: 0; min-width: 0; } figcaption { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
    img { display: block; max-width: 100%; max-height: 420px; border: 1px solid var(--q-line); border-radius: 6px; }`,
})
export class PictureComparison implements OnDestroy {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly jobId = input.required<string>();
  readonly result = input.required<{ id: string; title: string; isBaseline: boolean }>();
  readonly approved = output<void>();
  readonly errorText = errorText;
  private urls: string[] = [];
  readonly pictures = resource({
    params: () => ({ path: `projects/${this.pid()}/evidence`, jobId: this.jobId(), resultId: this.result().id }),
    loader: async ({ params: { path, ...query } }) => {
      const files = await this.api.get<{ id: string; fileName: string }[]>(path, query);
      const found = KINDS.flatMap((k) => files.filter((f) => f.fileName.endsWith(k.suffix)).map((f) => ({ id: f.id, label: k.label })));
      const pictures = await Promise.all(found.map(async (f) => ({ label: f.label, url: URL.createObjectURL(await this.api.blob(`${path}/${f.id}/content`)) })));
      this.release();
      this.urls = pictures.map((p) => p.url);
      return pictures;
    },
  });
  ngOnDestroy(): void { this.release(); }
  private release(): void { for (const url of this.urls) URL.revokeObjectURL(url); }

  async approve(): Promise<void> {
    if (await this.ui.confirm('Approve this picture?', 'From now on, runs in this environment pass only if the page looks like this.', 'Approve')
      && await this.ui.run(() => this.api.send('PUT', `projects/${this.pid()}/services/results/${this.result().id}/baseline`), 'Picture approved. Run the test again to compare with it.')) this.approved.emit();
  }
}
