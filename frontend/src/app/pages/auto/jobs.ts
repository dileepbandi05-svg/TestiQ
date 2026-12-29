import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Api, Environment, errorText, Notice, options } from '../../core/api';
import { control, Ui } from '../../core/ui';

export type Kind = 'api' | 'database' | 'performance' | 'visual' | 'android';
/** The area of a run that belongs to a collection. */
export const kindOf = (type: string): Kind | undefined => /^(api|database|performance|visual|android)\.run$/.exec(type)?.[1] as Kind | undefined;
const LIVE_WARNING: Record<Kind, string> = {
  api: 'The requests go to the live application and can change its real data.', database: 'The queries read real data from the live database.',
  performance: 'A load test can slow down or stop the live application for its real users.', visual: 'The pages of the live application are opened, and pictures of them are stored.',
  android: 'The app works with the live application, so what the test does there is real.',
};

export interface Job {
  id: string; number: number; type: 'browser.run' | 'browser.record' | 'browser.explore' | 'java.run' | 'security.run' | `${Kind}.run`; title: string; kind: string; status: string; runner: string; origin: string; environmentName: string | null;
  workerId: string | null; error: string; cancelRequested: boolean; createdBy: string | null; createdById: string; createdAt: string; startedAt: string | null; finishedAt: string | null;
  passed: number; failed: number; skipped: number; total: number;
}
export interface Configuration {
  id: string; name: string; browsers: string[]; width: number; height: number; timeoutMs: number; retries: number; workers: number; screenshot: string; video: string; trace: string; device: string | null; fullyParallel: boolean;
}
export const KINDS = options(['smoke', 'sanity', 'regression', 'functional', 'negative', 'release', 'retest']);

/** The page of a job, in the section of the menu it belongs to. */
export const jobLink = (pid: string, job: Pick<Job, 'id' | 'type'>): string[] => job.type === 'browser.record' ? ['/p', pid, 'recordings', job.id]
  : job.type === 'java.run' ? ['/p', pid, 'api-automation', 'runs', job.id]
  : job.type === 'security.run' ? ['/p', pid, 'security-tests', 'runs', job.id]
  : kindOf(job.type) ? ['/p', pid, `${kindOf(job.type)}-tests`, 'runs', job.id] : ['/p', pid, 'browser-runs', job.id];

export async function environments(api: Api, ui: Ui, pid: string): Promise<Environment[] | undefined> {
  try {
    const all = await api.get<Environment[]>(`projects/${pid}/environments`);
    if (all.length) return all;
    ui.toast('Add an environment to this project first. It holds the address of the application.');
  } catch (e) { ui.toast(errorText(e)); }
  return undefined;
}
export const choices = (all: Environment[]) => all.map((e) => ({ value: e.id, label: `${e.name} (${e.kind})` }));

/** Asks once more before anything touches production. Resolves to the extra field for the request, or undefined to stop. */
async function production(ui: Ui, all: Environment[], id: string, warning = 'The browser will act on the live application and its real data.'): Promise<object | undefined> {
  if (all.find((e) => e.id === id)?.kind !== 'production') return {};
  return (await ui.confirm('Use the production environment?', warning, 'Use production')) ? { confirmProduction: true } : undefined;
}

/** Starts a run and resolves to its id. Without scripts, the person chooses which approved tests run. */
export async function startRun(api: Api, ui: Ui, pid: string, scriptIds?: string[]): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  const configurations = await api.get<Configuration[]>(`projects/${pid}/automation/configurations`).catch(() => []);
  let id: string | undefined;
  const which = [{ value: '', label: 'All approved tests' }, { value: 'smoke', label: 'Approved tests tagged smoke' }, { value: 'sanity', label: 'Approved tests tagged sanity' }, { value: 'regression', label: 'Approved tests tagged regression' }];
  await ui.form({
    title: scriptIds ? `Run ${scriptIds.length === 1 ? 'this test' : `${scriptIds.length} tests`}` : 'Run tests', action: 'Start run',
    fields: [
      ...(scriptIds ? [] : [{ name: 'tag', label: 'Tests', type: 'select' as const, options: which }]),
      { name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) },
      { name: 'configurationId', label: 'Browsers', type: 'select', options: [{ value: '', label: 'Chromium, default settings' }, ...configurations.map((c) => ({ value: c.id, label: `${c.name} (${c.browsers.join(', ')})` }))] },
      ...(scriptIds ? [{ name: 'kind', label: 'Kind of test', type: 'select' as const, options: KINDS }] : []),
    ],
    form: new FormGroup({ ...(scriptIds ? { kind: control('functional') } : { tag: control('') }), environmentId: control(all[0]!.id), configurationId: control(configurations[0]?.id ?? '') }),
    submit: async (v) => {
      const extra = await production(ui, all, v['environmentId']);
      if (!extra) throw new Notice('Not started.');
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/jobs/runs`, {
        environmentId: v['environmentId'], configurationId: v['configurationId'] || undefined, ...(scriptIds ? { scriptIds, kind: v['kind'] } : { tag: v['tag'] || undefined }), ...extra,
      })).id;
    },
  });
  return id;
}

/** Runs a collection, or some of its tests. Resolves to the id of the run. */
export async function startServiceRun(api: Api, ui: Ui, pid: string, kind: Kind, collection: { id: string; name: string }, testIds?: string[]): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  let id: string | undefined;
  await ui.form({
    title: testIds ? 'Run this test' : `Run ${collection.name}`, action: 'Start run',
    fields: [{ name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) }, { name: 'kind', label: 'Kind of test', type: 'select', options: KINDS }],
    form: new FormGroup({ environmentId: control(all[0]!.id), kind: control('functional') }),
    submit: async (v) => {
      const extra = await production(ui, all, v['environmentId'], LIVE_WARNING[kind]);
      if (!extra) throw new Notice('Not started.');
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/jobs/service-runs`, { ...v, collectionId: collection.id, testIds, ...extra })).id;
    },
  });
  return id;
}

export async function startRecording(api: Api, ui: Ui, pid: string): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  let id: string | undefined;
  await ui.form({
    title: 'Record a test', action: 'Open browser', text: 'A browser opens on the server and appears here. What you do in it becomes a Playwright script.',
    fields: [{ name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) }, { name: 'startPath', label: 'Start page', hint: 'Path such as /login. Empty opens the environment address.' }],
    form: new FormGroup({ environmentId: control(all[0]!.id), startPath: control('', Validators.pattern(/^\/(?!\/).*/)) }),
    submit: async (v) => {
      const extra = await production(ui, all, v['environmentId']);
      if (!extra) throw new Notice('Not started.');
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/jobs/recordings`, { environmentId: v['environmentId'], startPath: v['startPath'] || undefined, ...extra })).id;
    },
  });
  return id;
}

export async function startExploration(api: Api, ui: Ui, pid: string): Promise<string | undefined> {
  const all = await environments(api, ui, pid);
  if (!all) return undefined;
  let id: string | undefined;
  await ui.form({
    title: 'Explore the application', action: 'Start exploring', text: 'Opens the pages it can reach through links and records what they offer. It submits no form except the login form, and presses no button.',
    fields: [
      { name: 'environmentId', label: 'Environment', type: 'select', options: choices(all) },
      { name: 'signIn', label: 'Sign in', type: 'select', options: [{ value: 'yes', label: 'With the test account of the environment' }, { value: 'no', label: 'No, public pages only' }] },
      { name: 'label', label: 'Application version', hint: 'For comparing releases, e.g. 2.4.0' }, { name: 'maxPages', label: 'Most pages to open', hint: '1 to 300' },
    ],
    form: new FormGroup({
      environmentId: control(all[0]!.id), signIn: control(all[0]!.hasPassword && all[0]!.loginUrl ? 'yes' : 'no'), label: control('', Validators.maxLength(80)),
      maxPages: control('50', Validators.required, Validators.pattern(/^([1-9]\d?|[12]\d\d|300)$/)),
    }),
    submit: async (v) => {
      const extra = await production(ui, all, v['environmentId']);
      if (!extra) throw new Notice('Not started.');
      id = (await api.send<{ id: string }>('POST', `projects/${pid}/jobs/explorations`, {
        environmentId: v['environmentId'], signIn: v['signIn'] === 'yes', label: v['label'], maxPages: Number(v['maxPages']), maxDepth: 6, ...extra,
      })).id;
    },
  });
  return id;
}

/** The phones and tablets that the server accepts. */
const DEVICES = ['iPhone 15', 'iPhone 15 Pro Max', 'iPhone SE (3rd gen)', 'iPad Pro 11', 'iPad Mini', 'Pixel 7', 'Galaxy S24', 'Galaxy Tab S9'];

export async function configurationForm(api: Api, ui: Ui, pid: string, c?: Configuration): Promise<boolean> {
  const whole = (value: number, min: number, max: number) => control(String(value), Validators.required, Validators.pattern(/^\d+$/), Validators.min(min), Validators.max(max));
  const keep = [{ value: 'on', label: 'Always' }, { value: 'retain-on-failure', label: 'Only when a test fails' }, { value: 'off', label: 'Never' }];
  return ui.form({
    title: c ? 'Edit browser configuration' : 'New browser configuration', action: c ? 'Save changes' : 'Create configuration',
    fields: [
      { name: 'name', label: 'Name' }, { name: 'browsers', label: 'Browsers', type: 'multi', options: [{ value: 'chromium', label: 'Chromium' }, { value: 'firefox', label: 'Firefox' }, { value: 'webkit', label: 'WebKit (Safari)' }] },
      { name: 'device', label: 'Device', type: 'select', hint: 'Not with Firefox', options: [{ value: '', label: 'Computer, with the window size below' }, ...DEVICES.map((d) => ({ value: d, label: d }))] },
      { name: 'width', label: 'Window width', hint: '320 to 3840 pixels' }, { name: 'height', label: 'Window height', hint: '320 to 2160 pixels' },
      { name: 'timeout', label: 'Time limit per test, in seconds', hint: '1 to 600' }, { name: 'retries', label: 'Retries after a failure', hint: '0 to 5' }, { name: 'workers', label: 'Tests at the same time', hint: '1 to 8' }, { name: 'parallel', label: 'At the same time', type: 'select', options: [{ value: 'files', label: 'Different files only' }, { value: 'all', label: 'Also tests of one file' }] },
      { name: 'screenshot', label: 'Screenshots', type: 'select', options: [{ value: 'on', label: 'Always' }, { value: 'only-on-failure', label: 'Only when a test fails' }, { value: 'off', label: 'Never' }] },
      { name: 'video', label: 'Videos', type: 'select', options: keep }, { name: 'trace', label: 'Traces', type: 'select', options: keep },
    ],
    form: new FormGroup({
      name: control(c?.name ?? '', Validators.required, Validators.maxLength(80)), browsers: new FormControl(c?.browsers ?? ['chromium'], { nonNullable: true, validators: Validators.required }),
      device: control(c?.device ?? ''), parallel: control(c?.fullyParallel ? 'all' : 'files'), width: whole(c?.width ?? 1280, 320, 3840), height: whole(c?.height ?? 720, 320, 2160), timeout: whole((c?.timeoutMs ?? 30_000) / 1000, 1, 600), retries: whole(c?.retries ?? 0, 0, 5), workers: whole(c?.workers ?? 1, 1, 8),
      screenshot: control(c?.screenshot ?? 'on'), video: control(c?.video ?? 'retain-on-failure'), trace: control(c?.trace ?? 'retain-on-failure'),
    }),
    submit: ({ timeout, width, height, retries, workers, device, parallel, ...v }) => api.send(c ? 'PUT' : 'POST', `projects/${pid}/automation/configurations${c ? `/${c.id}` : ''}`,
      { ...v, device: device || null, fullyParallel: parallel === 'all', width: Number(width), height: Number(height), timeoutMs: Number(timeout) * 1000, retries: Number(retries), workers: Number(workers) }),
  });
}
