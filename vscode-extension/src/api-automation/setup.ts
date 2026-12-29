import * as vscode from 'vscode';
import type { Tools } from '../../../local-agent/src/protocol';
import type { Agent } from '../services/agent';
import type { Api } from '../services/api';
import { API_POM, type Workspace } from '../services/workspace';
import type { ProjectSetup } from '../web-automation/setup';

export const SUITES = ['smoke', 'sanity', 'functional', 'negative', 'regression'];
export interface ApiOverview {
  framework: { cucumber: boolean; threads: number } | null; coverage: { endpoints: number; called: number; statuses: number; seenStatuses: number };
  endpoints: { method: string; path: string; calls: number; averageMs: number | null; lastStatus: number | null }[]; problems: { path: string; line: number; message: string; kind: string }[];
}
const ALLURE = '3.34.1';

/** Everything that API tests in Java need on this computer. */
export class ApiSetup {
  constructor(private readonly api: Api, private readonly agent: Agent, private readonly workspace: Workspace, private readonly setup: ProjectSetup) {}

  overview(): Promise<ApiOverview> { return this.api.get(`projects/${this.workspace.project!.id}/api-automation`); }

  async run(mayManage: boolean): Promise<boolean> {
    if (!this.workspace.project) throw new Error('Select a project first, with "TEST IQ: Select Project".');
    if (!(await this.overview()).framework) {
      if (!mayManage) throw new Error('This project has no API framework yet. Ask a Senior or Admin Tester to set it up.');
      const answer = await vscode.window.showQuickPick([{ label: 'Java tests', description: 'Rest Assured, TestNG, Maven', cucumber: false }, { label: 'Java tests and Cucumber feature files', description: 'The same, with scenarios in plain words', cucumber: true }], { title: `Set up the API framework of ${this.workspace.project.name}`, ignoreFocusOut: true });
      if (!answer) return false;
      await this.api.send('PUT', `projects/${this.workspace.project.id}/api-automation`, { cucumber: answer.cucumber, threads: 4 });
    }
    if (!await this.workspace.exists(API_POM) && !await this.setup.chooseFolder('Folder for the API tests', false)) return false;
    await this.setup.ignore();
    await this.setup.download();
    const tools = await this.setup.check();
    requireTools(tools);
    const yes = 'Download';
    if (await vscode.window.showInformationMessage('Download the Java libraries of the API tests?', { modal: true, detail: 'Maven fetches Rest Assured, TestNG and Allure from Maven Central into its own folder and compiles the tests. Later runs fetch only what is missing.' }, yes) === yes) {
      await this.setup.progress('Downloading Java libraries', () => this.agent.call(this.workspace.requireFolder().fsPath, 'java.prepare', {}));
    }
    if (!vscode.extensions.getExtension('redhat.java')) {
      void vscode.window.showInformationMessage('For code completion and debugging of Java files, install the Extension Pack for Java.', 'Show It').then((a) => { if (a) void vscode.commands.executeCommand('workbench.extensions.search', 'vscjava.vscode-java-pack'); });
    }
    return true;
  }

  /** The Allure report of the last run here. Its generator is an npm package, installed only after a question. */
  async report(): Promise<unknown> {
    const folder = this.workspace.requireFolder().fsPath;
    const own = await this.workspace.read('package.json');
    const pkg = (own ? JSON.parse(own) : { name: 'qa-tests', private: true }) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> };
    if (!pkg.devDependencies?.['allure'] && !pkg.dependencies?.['allure'] || !await this.workspace.exists('node_modules/allure/cli.js')) {
      const yes = 'Install';
      if (await vscode.window.showInformationMessage('Install the report generator Allure in this project?', { modal: true, detail: `Adds allure to package.json and runs "npm install" in\n${folder}` }, yes) !== yes) return undefined;
      if (!pkg.devDependencies?.['allure'] && !pkg.dependencies?.['allure']) await this.workspace.write('package.json', `${JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, allure: ALLURE } }, null, 2)}\n`);
      await this.setup.progress('Installing Allure', () => this.agent.call(folder, 'project.install', {}));
    }
    return this.agent.call(folder, 'report.show', { kind: 'api-allure' });
  }
}

export function requireTools(tools: Tools): void {
  if (!tools.java || Number.parseInt(tools.java, 10) < 17) throw new Error(`${tools.java ? `Java ${tools.java} is too old.` : 'Java was not found.'} Install a JDK, version 17 or newer, and restart the editor.`);
  if (!tools.maven) throw new Error('Maven was not found. Install Apache Maven 3.9 or newer, add its bin folder to PATH and restart the editor.');
}

export const starter = (name: string): string => `package tests;

import static org.hamcrest.Matchers.notNullValue;

import framework.ApiTest;
import framework.Call;
import framework.Endpoint;
import org.testng.annotations.Test;

public class ${name} extends ApiTest {
  @Test(description = "Describe what is checked", groups = {"functional", "regression"})
  public void answers() {
    Call.to(Endpoint.get("/api/items")).send().status(200).field("id", notNullValue());
  }
}
`;
