import * as vscode from 'vscode';
import { ApiSetup } from './api-automation/setup';
import { registerCommands, welcome, type Services } from './commands/index';
import { Agent } from './services/agent';
import { Api } from './services/api';
import { Runs } from './services/runs';
import { Session } from './services/session';
import { Sync } from './services/sync';
import { API_POM, CONFIG_FILE, Workspace } from './services/workspace';
import { TestExplorer } from './test-explorer/controller';
import { createViews } from './views/trees';
import { ProjectSetup, registerServerDocuments } from './web-automation/setup';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('TEST IQ');
  const session = new Session(context.secrets);
  const api = new Api(session);
  const agent = new Agent(context);
  const workspace = new Workspace(context.workspaceState, context.subscriptions);
  const runs = new Runs(api, agent, workspace, context.secrets, output);
  const tests = new TestExplorer(context, api, agent, workspace, runs);
  const setup = new ProjectSetup(api, agent, workspace, output);
  const apiSetup = new ApiSetup(api, agent, workspace, setup);
  const sync = new Sync(api, session, workspace, runs, context.globalState, context.subscriptions);
  const services: Services = { context, session, api, agent, workspace, runs, tests, setup, apiSetup, sync, output, refresh: () => {} };
  const views = createViews(context.subscriptions, session, api, agent, workspace, runs, apiSetup, sync, () => services.me, () => services.assistant!.recent());

  const status = vscode.window.createStatusBarItem('qorvex.status', vscode.StatusBarAlignment.Left, 20);
  status.name = 'TEST IQ';
  const show = async () => {
    void vscode.commands.executeCommand('setContext', 'qorvex.connected', session.connected);
    void vscode.commands.executeCommand('setContext', 'qorvex.projectReady', !!workspace.folder && await workspace.exists(CONFIG_FILE));
    void vscode.commands.executeCommand('setContext', 'qorvex.apiReady', !!workspace.folder && await workspace.exists(API_POM));
    status.text = !session.connected ? '$(debug-disconnect) TEST IQ' : runs.current ? '$(sync~spin) TEST IQ: running tests' : `$(beaker) ${workspace.project?.name ?? 'TEST IQ'}${workspace.environment ? `, ${workspace.environment.name}` : ''}`;
    status.tooltip = !session.connected ? 'Connect to TEST IQ' : runs.current ? 'Stop the run' : 'Select project';
    status.command = !session.connected ? 'qorvex.connect' : runs.current ? 'qorvex.stopRun' : 'qorvex.selectProject';
  };
  services.refresh = () => { views.refresh(); void show(); };
  context.subscriptions.push(output, status, agent, registerServerDocuments(), session.onChange(() => void show()), workspace.onChange(() => void show()), runs.onChange(() => { void show(); sync.soon(1000); }));
  registerCommands(services);
  await show();
  status.show();

  // In the background, so that the editor starts without waiting for the server.
  void session.resume().then(async (signedIn) => { if (signedIn) await welcome(services); }).catch((e: Error) => { output.appendLine(e.message); session.announce(); });
  tests.discoverSoon();
}
