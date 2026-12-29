import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api, errorText } from '../core/api';
import { Ui } from '../core/ui';

interface Editor {
  id: string; userName: string; editor: string; editorVersion: string; deviceName: string; platform: string; lastSeenAt: string; revokedAt: string | null; agentVersion: string | null;
}

@Component({
  selector: 'q-editors', imports: [DatePipe, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page">
    <div class="head"><h1>Connected editors</h1></div>
    <section class="panel">
      @if (data.error(); as e) { <p class="empty" role="alert">{{ errorText(e) }}</p> }
      @if (data.hasValue()) {
        <div class="scroll"><table class="t"><thead><tr><th>Computer</th><th>Editor</th><th>User</th><th>Local agent</th><th>Last active</th><th></th></tr></thead><tbody>
          @for (e of data.value(); track e.id) {
            <tr><td>{{ e.deviceName }} <span class="muted">{{ e.platform }}</span></td><td>{{ e.editor }} {{ e.editorVersion }}</td><td>{{ e.userName }}</td>
              <td>{{ e.agentVersion ?? 'Not paired' }}</td><td>{{ e.lastSeenAt | date: 'medium' }}</td>
              <td>@if (e.revokedAt) { <span class="tag">Disconnected</span> } @else { <button matButton (click)="disconnect(e)">Disconnect</button> }</td></tr>
          } @empty { <tr><td colspan="6" class="empty">No editor is connected. In VS Code, run the command <b>TestiQ: Connect to Server</b>.</td></tr> }
        </tbody></table></div>
      }
    </section></div>`,
})
export class Editors {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly errorText = errorText;
  readonly data = resource({ loader: () => this.api.get<Editor[]>('editors') });

  async disconnect(e: Editor): Promise<void> {
    if (!await this.ui.confirm('Disconnect this editor?', `${e.editor} on ${e.deviceName} is signed out at once. Connecting again needs a new sign-in.`, 'Disconnect')) return;
    if (await this.ui.run(() => this.api.send('DELETE', `editors/${e.id}`), 'Editor disconnected')) this.data.reload();
  }
}
