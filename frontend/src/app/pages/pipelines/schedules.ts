import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, errorText, label, Notice, Page, Session, tone } from '../../core/api';
import { Live } from '../../core/live';
import { control, Ui } from '../../core/ui';

interface Schedule {
  id: string; name: string; pipelineId: string; pipeline: string; everyMinutes: number | null; days: number[]; time: string | null; timezone: string; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null;
  lastRunId: string | null; lastRunNumber: number | null; lastStatus: string | null; lastProblem: string; updatedBy: string | null;
}
const DAYS = [['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday'], ['0', 'Sunday']].map(([value, label]) => ({ value: value!, label: label! }));
const OFTEN = [['', 'At a set time'], ['15', 'Every 15 minutes'], ['30', 'Every 30 minutes'], ['60', 'Every hour'], ['120', 'Every 2 hours'], ['240', 'Every 4 hours'], ['720', 'Every 12 hours']].map(([value, label]) => ({ value: value!, label: label! }));

@Component({
  selector: 'q-schedules', imports: [RouterLink, DatePipe, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><div class="head"><h1>Schedules</h1>
      @if (session.can('automation.manage')) { <button matButton="filled" (click)="edit()">New schedule</button> }</div>
    <p class="muted">A schedule starts a <a [routerLink]="['/p', pid(), 'pipelines']">pipeline</a> at set times. TestiQ must be running then, so this computer has to be on and awake.</p>
    <section class="panel">
      @if (data.value()?.length) { <div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Pipeline</th><th>When</th><th>Next</th><th>Last run</th><th></th></tr></thead><tbody>
        @for (s of data.value(); track s.id) {
          <tr><td>{{ s.name }}</td><td><a [routerLink]="['/p', pid(), 'pipelines', s.pipelineId]">{{ s.pipeline }}</a></td><td>{{ when(s) }}</td><td>{{ s.enabled ? (s.nextRunAt | date: 'medium') : 'Paused' }}</td>
            <td>@if (s.lastRunId) { <a [routerLink]="['/p', pid(), 'pipelines', 'runs', s.lastRunId]">RUN-{{ s.lastRunNumber }}</a> <span class="tag" [class]="tone(s.lastStatus!)">{{ label(s.lastStatus!) }}</span> } @else { None yet }
              @if (s.lastProblem) { <br><span class="bad">{{ s.lastProblem }}</span> }</td>
            <td>@if (session.can('automation.manage')) { <button matButton [attr.aria-label]="(s.enabled ? 'Pause ' : 'Resume ') + s.name" (click)="toggle(s)">{{ s.enabled ? 'Pause' : 'Resume' }}</button><button matButton [attr.aria-label]="'Edit ' + s.name" (click)="edit(s)">Edit</button><button matButton [attr.aria-label]="'Delete ' + s.name" (click)="remove(s)">Delete</button> }</td></tr>
        }</tbody></table></div> }
      @else { <p class="empty">{{ data.error() ? errorText(data.error()) : data.isLoading() ? 'Loading' : 'No schedules yet.' }}</p> }</section></div>`,
  styles: '.bad { color: var(--q-bad); }',
})
export class Schedules {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText; readonly label = label; readonly tone = tone;
  private readonly path = computed(() => `projects/${this.pid()}/schedules`);
  readonly data = resource({ params: () => this.path(), loader: ({ params }) => this.api.get<Schedule[]>(params) });

  constructor() {
    const live = inject(Live);
    effect((onCleanup) => onCleanup(live.watch({ projectId: this.pid() }, { job: () => this.data.reload() })));
  }
  when(s: Schedule): string {
    if (s.everyMinutes) return OFTEN.find((o) => o.value === String(s.everyMinutes))?.label ?? `Every ${s.everyMinutes} minutes`;
    const days = s.days.length === 7 ? 'Every day' : DAYS.filter((d) => s.days.includes(Number(d.value))).map((d) => d.label).join(', ');
    return `${days} at ${s.time}, ${s.timezone}`;
  }
  private body(s: Schedule): object {
    return { name: s.name, pipelineId: s.pipelineId, timezone: s.timezone, enabled: s.enabled, ...(s.everyMinutes ? { everyMinutes: s.everyMinutes } : { days: s.days, time: s.time }) };
  }

  async edit(s?: Schedule): Promise<void> {
    const pipelines = await this.api.get<Page<{ id: string; name: string }>>(`projects/${this.pid()}/pipelines`, { pageSize: 100 }).catch((e) => { this.ui.toast(errorText(e)); return null; });
    if (!pipelines) return;
    if (!pipelines.items.length) { this.ui.toast('Create a pipeline first. It says which tests run.'); return; }
    const often = s?.everyMinutes ? String(s.everyMinutes) : '';
    if (await this.ui.form({
      title: s ? 'Edit schedule' : 'New schedule', action: s ? 'Save changes' : 'Create schedule',
      fields: [
        { name: 'name', label: 'Name' }, { name: 'pipelineId', label: 'Pipeline', type: 'select', options: pipelines.items.map((p) => ({ value: p.id, label: p.name })) },
        { name: 'every', label: 'How often', type: 'select', options: OFTEN.some((o) => o.value === often) ? OFTEN : [...OFTEN, { value: often, label: `Every ${often} minutes` }] },
        { name: 'days', label: 'Days', type: 'multi', options: DAYS, hint: 'Only for a set time' }, { name: 'time', label: 'Time', hint: 'Only for a set time, such as 02:30' }, { name: 'timezone', label: 'Time zone', hint: 'Such as Asia/Kolkata' },
      ],
      form: new FormGroup({
        name: control(s?.name ?? '', Validators.required, Validators.maxLength(120)), pipelineId: control(s?.pipelineId ?? pipelines.items[0]!.id), every: control(often),
        days: new FormControl(s && !s.everyMinutes ? s.days.map(String) : ['1', '2', '3', '4', '5'], { nonNullable: true }), time: control(s?.time ?? '02:00', Validators.pattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
        timezone: control(s?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, Validators.required),
      }),
      submit: (v) => {
        if (!v['every'] && (!v['days'].length || !v['time'])) throw new Notice('Choose at least one day and a time.');
        return this.api.send(s ? 'PUT' : 'POST', `${this.path()}${s ? `/${s.id}` : ''}`, {
          name: v['name'], pipelineId: v['pipelineId'], timezone: v['timezone'].trim(), enabled: s?.enabled ?? true, ...(v['every'] ? { everyMinutes: Number(v['every']) } : { days: v['days'].map(Number), time: v['time'] }),
        });
      },
    })) { this.ui.toast('Schedule saved'); this.data.reload(); }
  }
  async toggle(s: Schedule): Promise<void> {
    if (await this.ui.run(() => this.api.send('PUT', `${this.path()}/${s.id}`, { ...this.body(s), enabled: !s.enabled }), s.enabled ? 'Schedule paused' : 'Schedule resumed')) this.data.reload();
  }
  async remove(s: Schedule): Promise<void> {
    if (await this.ui.confirm(`Delete ${s.name}?`, 'The pipeline and its earlier runs are kept.', 'Delete') && await this.ui.run(() => this.api.send('DELETE', `${this.path()}/${s.id}`), 'Schedule deleted')) this.data.reload();
  }
}
