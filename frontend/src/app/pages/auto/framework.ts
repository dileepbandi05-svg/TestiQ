import { ChangeDetectionStrategy, Component, inject, input, resource } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText, Session } from '../../core/api';
import { control, Ui } from '../../core/ui';

interface Part { path: string; fileId?: string }
export interface Framework {
  approach: string; bdd: boolean; reports: string[]; outdated: boolean; problems: { path: string; line: number; message: string; fileId: string }[];
  parts: {
    pages: (Part & { name: string; route: string | null; methods: { name: string; parameters: string }[] })[]; locators: (Part & { group: string; name: string; locator: string })[];
    keywords: (Part & { name: string })[]; steps: (Part & { sentence: string })[]; data: (Part & { fields: string[] })[];
  } | null;
}
export const APPROACHES = [
  { value: 'plain', label: 'Playwright without a framework', text: 'Every test is written on its own. Good for a few tests.' },
  { value: 'page_objects', label: 'Page objects', text: 'Pages and locators are written once and used by all tests.' },
  { value: 'data_driven', label: 'Data-driven', text: 'Page objects, and tests that run once for each row of a CSV or JSON file.' },
  { value: 'keyword_driven', label: 'Keyword-driven', text: 'Page objects, and tests written as rows of keywords in a table.' },
  { value: 'hybrid', label: 'Hybrid', text: 'Page objects, data files and keywords together.' },
];

/** Asks for the page and creates its page object. Resolves to the id of the new file. */
export async function createPageObject(api: Api, ui: Ui, pid: string, map?: { pageId: string; name: string; route: string }): Promise<string | undefined> {
  let id: string | undefined;
  await ui.form({
    title: 'New page object', action: 'Create page object', text: map ? `Takes the elements that the Application Explorer found on ${map.route}. Locators that the project already has are used again.` : 'To take over the elements of a page, create it from the Application Explorer instead.',
    fields: [{ name: 'name', label: 'Name of the page', hint: 'For example Login. The class is then called LoginPage.' }, ...(map ? [] : [{ name: 'path', label: 'Path', hint: 'For example /login' }])],
    form: new FormGroup({ name: control(map?.name ?? '', Validators.required, Validators.maxLength(60), Validators.pattern(/^[A-Za-z].*/)), ...(map ? {} : { path: control('/', Validators.required, Validators.pattern(/^\/(?!\/)\S*$/)) }) }),
    submit: async (v) => { id = (await api.send<{ id: string }>('POST', `projects/${pid}/automation/framework/pages`, map ? { name: v['name'], mapPageId: map.pageId } : v)).id; },
  });
  return id;
}

@Component({
  selector: 'q-framework', imports: [RouterLink, MatButtonModule], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="page"><a [routerLink]="['/p', pid(), 'scripts']">All scripts</a>
    <div class="head"><h1>Test framework</h1>
      @if (data.hasValue() && session.can('automation.manage')) { <div class="actions">
        @if (data.value().parts) { <button matButton="outlined" (click)="page()">New page object</button> }
        <button matButton="filled" (click)="choose()">{{ data.value().parts ? 'Change' : 'Choose a framework' }}</button></div> }</div>
    @if (data.error(); as e) { <p role="alert">{{ errorText(e) }}</p> }
    @if (data.hasValue()) {
      @let f = data.value();
      <section class="panel"><div class="body"><dl class="facts">
          <div><dt>Approach</dt><dd>{{ approach(f).label }}</dd></div>
          @if (f.parts) { <div><dt>Feature files (Cucumber)</dt><dd>{{ f.bdd ? 'Used' : 'Not used' }}</dd></div> }
          <div><dt>Reports of every run</dt><dd>{{ reports(f) }}</dd></div></dl>
        <p class="muted">{{ approach(f).text }} Playwright Test runs all tests, whichever approach you choose.</p>
        @if (f.outdated) { <p role="status">TestiQ has newer shared files for this project. @if (session.can('automation.manage')) { <button matButton="tonal" (click)="update(f)">Update shared files</button> }</p> }</div></section>
      @if (f.parts; as p) {
        <section class="panel"><header><h2>Conventions</h2><span class="tag" [class]="f.problems.length ? 'bad' : 'ok'">{{ f.problems.length ? f.problems.length + (f.problems.length === 1 ? ' place' : ' places') + ' to fix' : 'All followed' }}</span></header>
          @if (f.problems.length) { <div class="scroll"><table class="t"><thead><tr><th>File</th><th>Line</th><th>What to change</th></tr></thead><tbody>
            @for (x of f.problems; track $index) { <tr><td><a [routerLink]="['/p', pid(), 'scripts', x.fileId]">{{ x.path }}</a></td><td>{{ x.line }}</td><td>{{ x.message }}</td></tr> }</tbody></table></div> }</section>
        <section class="panel"><header><h2>Page objects and components</h2></header><div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Path</th><th>What a test can do</th></tr></thead><tbody>
            @for (x of p.pages; track $index) { <tr><td><a [routerLink]="['/p', pid(), 'scripts', x.fileId]">{{ x.name }}</a></td><td>{{ x.route }}</td><td class="names">{{ names(x.methods) }}</td></tr> }
            @empty { <tr><td class="empty" colspan="3">No page objects yet.</td></tr> }</tbody></table></div></section>
        <section class="panel"><header><h2>Locators</h2></header><div class="scroll"><table class="t"><thead><tr><th>Name</th><th>Locator</th></tr></thead><tbody>
            @for (x of p.locators; track $index) { <tr><td><a [routerLink]="['/p', pid(), 'scripts', x.fileId]">{{ x.group }}.{{ x.name }}</a></td><td><code>{{ x.locator }}</code></td></tr> }</tbody></table></div></section>
        <section class="panel"><header><h2>Test data</h2></header><div class="scroll"><table class="t"><thead><tr><th>File</th><th>Fields</th></tr></thead><tbody>
            @for (x of p.data; track x.path) { <tr><td><a [routerLink]="['/p', pid(), 'scripts', x.fileId]">{{ x.path }}</a></td><td class="names">{{ x.fields.join(', ') }}</td></tr> }</tbody></table></div></section>
        @if (p.keywords.length || p.steps.length) { <section class="panel"><header><h2>Keywords and steps</h2></header><table class="t"><tbody>
            @for (x of p.keywords; track $index) { <tr><td>Keyword</td><td>{{ x.name }}</td><td class="muted">{{ x.path }}</td></tr> }
            @for (x of p.steps; track $index) { <tr><td>Step</td><td>{{ x.sentence }}</td><td class="muted">{{ x.path }}</td></tr> }</tbody></table></section> }
      }
    }</div>`,
  styles: `.names { overflow-wrap: anywhere; } code { overflow-wrap: anywhere; }`,
})
export class FrameworkPage {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);
  readonly session = inject(Session);
  readonly pid = input.required<string>();
  readonly errorText = errorText;
  readonly data = resource({ params: () => `projects/${this.pid()}/automation/framework`, loader: ({ params }) => this.api.get<Framework>(params) });

  approach(f: Framework) { return APPROACHES.find((a) => a.value === f.approach)!; }
  reports(f: Framework): string { return f.reports.map((r) => r === 'html' ? 'HTML' : 'Allure').join(', ') || 'None'; }
  names(methods: { name: string }[]): string { return ['open', ...methods.map((m) => m.name)].join(', '); }

  async choose(): Promise<void> {
    const f = this.data.value()!;
    if (await this.ui.form({
      title: 'Test framework', action: 'Save', text: 'Adds the files that are missing. Your own files are never changed or removed. New example tests wait for approval.',
      fields: [
        { name: 'approach', label: 'Approach', type: 'select', options: APPROACHES },
        { name: 'bdd', label: 'Cucumber feature files', type: 'select', options: [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes, also write tests as feature files' }] },
        { name: 'reports', label: 'Reports of every run', type: 'multi', options: [{ value: 'html', label: 'HTML' }, { value: 'allure', label: 'Allure' }] },
      ],
      form: new FormGroup({ approach: control(f.parts ? f.approach : 'hybrid'), bdd: control(f.bdd ? 'yes' : 'no'), reports: new FormControl(f.parts ? f.reports : ['html', 'allure'], { nonNullable: true }) }),
      submit: (v) => this.save({ approach: v['approach'], bdd: v['bdd'] === 'yes', reports: v['reports'] as unknown as string[] }),
    })) this.data.reload();
  }
  private save(f: { approach: string; bdd: boolean; reports: string[] }): Promise<unknown> { return this.api.send('PUT', `projects/${this.pid()}/automation/framework`, f); }
  async update(f: Framework): Promise<void> { if (await this.ui.run(() => this.save({ approach: f.approach, bdd: f.bdd, reports: f.reports }), 'Shared files updated')) this.data.reload(); }
  async page(): Promise<void> {
    const id = await createPageObject(this.api, this.ui, this.pid());
    if (id) void this.router.navigate(['/p', this.pid(), 'scripts', id]);
  }
}

/** What a new file of a framework project starts with, by its folder. */
export function starter(path: string): string {
  const name = path.split('/').at(-1)!.split('.')[0]!;
  const words = name.match(/[A-Za-z0-9]+/g) ?? ['new'];
  const pascal = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
  const camel = pascal[0]!.toLowerCase() + pascal.slice(1);
  const up = '../'.repeat(path.split('/').length - 1) || './';
  if (path.endsWith('.spec.ts')) return `import { test } from '${up}fixtures/test';\nimport { HomePage } from '${up}pages/home.page';\n\ntest('describe what is checked', async ({ on }) => {\n  const home = await on(HomePage).open();\n  await home.showsContent();\n});\n`;
  if (path.endsWith('.feature')) return `Feature: ${words.join(' ')}\n\n  Scenario: Describe what is checked\n    When a visitor opens the home page\n    Then the page shows its content\n`;
  if (path.endsWith('.csv')) return path.startsWith('keywords/') ? 'test,keyword,target,value\n' : 'name,value\n';
  if (path.endsWith('.json')) return '[]\n';
  if (path.startsWith('locators/')) return `import { locators } from '${up}framework/locators';\n\nexport const ${camel}Locators = locators({\n\n});\n`;
  if (path.startsWith('pages/')) return `import { BasePage } from '${up}framework/base-page';\n\nexport class ${pascal}Page extends BasePage {\n  readonly path = '/${name}';\n}\n`;
  if (path.startsWith('components/')) return `import { BaseComponent } from '${up}framework/base-page';\n\nexport class ${pascal} extends BaseComponent {\n\n}\n`;
  if (path.startsWith('steps/')) return `import { steps } from '${up}framework/bdd';\n\nexport const ${camel}Steps = steps({\n\n});\n`;
  return '';
}
