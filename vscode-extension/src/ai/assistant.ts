import * as vscode from 'vscode';
import { Redactor } from '../../../backend/src/ai/redact';
import { ServerError, type Api, type Job, type JobDetail, type Page, type StoredResult } from '../services/api';
import type { Workspace } from '../services/workspace';
import { answerText, failureText, isFailed, type Analysis, type AssistantOutput, type CommandOutput } from './answers';

const SCHEME = 'qorvex-ai';
const MAX_CODE = 16_000;

/**
 * Asks the AI of the TEST IQ server, which is a model on your own hardware. The editor never talks to a model itself.
 * Nothing the AI writes reaches a file or runs before the user has seen it and agreed.
 */
export class Assistant implements vscode.Disposable {
  private readonly texts = new Map<string, string>();
  private readonly provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: (uri) => this.texts.get(uri.path) ?? '' });
  private readonly finished = new vscode.EventEmitter<void>();
  /** A request ended or a suggestion was decided. */
  readonly onChange = this.finished.event;

  constructor(private readonly api: Api, private readonly workspace: Workspace, private readonly askPath: (title: string, value: string) => Thenable<string | undefined>) {}
  dispose(): void { this.provider.dispose(); this.finished.dispose(); }

  private get base(): string {
    if (!this.workspace.project) throw new Error('Select a project first, with "TEST IQ: Select Project".');
    return `projects/${this.workspace.project.id}`;
  }
  async recent(): Promise<Analysis[]> { return (await this.api.get<Page<Analysis>>(`${this.base}/ai/analyses?pageSize=15`)).items; }

  /** Sends a request and waits for its answer. Cancel stops the model too. */
  private async ask(title: string, body: object): Promise<Analysis> {
    const base = `${this.base}/ai/analyses`;
    const { id } = await this.api.send<{ id: string }>('POST', base, { ...body, origin: 'editor' });
    try {
      return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, cancel) => {
        const stopped = cancel.onCancellationRequested(() => void this.api.send('POST', `${base}/${id}/cancel`).catch(() => {}));
        try {
          for (let misses = 0; ;) {
            await new Promise((r) => { setTimeout(r, 1000); });
            let now: Analysis;
            try { now = await this.api.get<Analysis>(`${base}/${id}`); misses = 0; } catch (e) { if (++misses > 10) throw e; continue; }
            if (now.status === 'completed') return now;
            if (now.status === 'cancelled') throw new vscode.CancellationError();
            if (now.finishedAt) throw new Error(now.error || 'The AI did not answer.');
            progress.report({ message: now.status === 'queued' ? 'Waiting for its turn' : now.progress });
          }
        } finally { stopped.dispose(); }
      });
    } finally { this.finished.fire(); }
  }

  private async show(name: string, text: string): Promise<void> {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${name}` });
    this.texts.set(uri.path, text);
    await vscode.commands.executeCommand('markdown.showPreviewToSide', uri);
  }

  // --- Generate a test --------------------------------------------------------------------------------------------------

  async generateTest(goal?: string): Promise<void> {
    let body: object | undefined = goal ? { text: goal } : undefined;
    if (!body) {
      const from = await vscode.window.showQuickPick([{ label: '$(edit) Describe the test', id: 'words' }, { label: '$(checklist) From a test case', id: 'case' }], { title: 'Generate test using AI', ignoreFocusOut: true });
      if (from?.id === 'words') {
        const text = await vscode.window.showInputBox({ title: 'Generate test using AI', prompt: 'What should the test do and check?', placeHolder: 'Sign in with a wrong password and check the error message', ignoreFocusOut: true, validateInput: (v) => (v.length > 4000 ? 'Use at most 4000 characters.' : undefined) });
        body = text?.trim() ? { text: text.trim() } : undefined;
      } else if (from) {
        const { items } = await this.api.get<Page<{ id: string; number: number; title: string; status: string }>>(`${this.base}/test-cases?pageSize=100`);
        const usable = items.filter((c) => c.status !== 'archived');
        if (!usable.length) throw new Error('This project has no test cases yet.');
        const pick = await vscode.window.showQuickPick(usable.map((c) => ({ label: `TC-${c.number} ${c.title}`, description: c.status, c })), { title: 'Which test case?', ignoreFocusOut: true });
        body = pick && { testCaseId: pick.c.id };
      }
    }
    if (body) await this.reviewScript(await this.ask('TEST IQ is writing a test', { task: 'script_generation', ...body }));
  }

  /** Asks for API scenarios of a requirement. They are reviewed in the dashboard, where they become a file. */
  async apiScenarios(): Promise<string | undefined> {
    const { items } = await this.api.get<Page<{ id: string; number: number; title: string }>>(`${this.base}/requirements?pageSize=100`);
    const own = 'Describe what the API must do...';
    const pick = await vscode.window.showQuickPick([{ label: own, id: '' }, ...items.map((r) => ({ label: `REQ-${r.number} ${r.title}`, id: r.id }))], { title: 'Generate API scenarios using AI', ignoreFocusOut: true });
    if (!pick) return undefined;
    const text = pick.id ? undefined : (await vscode.window.showInputBox({ title: 'Generate API scenarios using AI', prompt: 'What must the API do?', ignoreFocusOut: true, validateInput: (v) => (v.trim().length < 10 || v.length > 4000 ? 'Use 10 to 4000 characters.' : undefined) }))?.trim();
    if (!pick.id && !text) return undefined;
    return (await this.ask('TEST IQ is writing API scenarios', { task: 'api_scenarios', requirementId: pick.id || undefined, text, count: 6 })).id;
  }

  /** Shows a suggested script in an editor. What stands there when the user saves it becomes the draft. */
  private async reviewScript(a: Analysis): Promise<void> {
    const s = a.suggestions.find((x) => x.status === 'proposed');
    if (!s) return;
    const document = await vscode.workspace.openTextDocument({ language: 'typescript', content: s.content.code ?? '' });
    await vscode.window.showTextDocument(document, { preview: false });
    const problems = (a.output?.['problems'] ?? []) as string[];
    const url = `${this.base}/ai/suggestions/${s.id}`;
    let path = s.content.path ?? 'tests/generated.spec.ts';
    for (let message = `Review this test, and change it here if needed. Nothing is saved yet.${problems.length ? ` To check: ${problems.join('. ')}` : ''}`; ;) {
      const answer = await vscode.window.showInformationMessage(message, 'Save as Draft', 'Discard');
      if (answer === 'Discard') { await this.api.send('POST', `${url}/decision`, { decision: 'rejected' }); await this.close(document); this.finished.fire(); return; }
      if (!answer) return; // still open, it can be reviewed later from the AI Assistant view
      const chosen = await this.askPath('Save the generated test', path);
      if (!chosen) return;
      path = chosen;
      const code = document.getText();
      try {
        await this.api.send('PATCH', url, { content: { path, code } });
        const { fileId } = await this.api.send<{ fileId: string }>('POST', `${url}/decision`, { decision: 'accepted' });
        await this.workspace.write(path, code);
        await this.workspace.markSynced(path, { id: fileId, version: 1 }, code);
      } catch (e) {
        if (!(e instanceof ServerError) || ![400, 409].includes(e.status)) throw e;
        message = `The test was not saved. ${e.message}`;
        continue;
      }
      this.finished.fire();
      await this.close(document);
      await vscode.window.showTextDocument(this.workspace.uri(path), { preview: false });
      void vscode.window.showInformationMessage(`${path} is saved here and as a draft on the server.`, 'Run Current Test').then((run) => { if (run) void vscode.commands.executeCommand('qorvex.runCurrentTest', this.workspace.uri(path)); });
      return;
    }
  }

  /** Closes the unsaved text without the question whether to save it. */
  private async close(document: vscode.TextDocument): Promise<void> {
    if (document.isClosed) return;
    await vscode.window.showTextDocument(document, { preview: false });
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  }

  // --- Explain a failure ------------------------------------------------------------------------------------------------

  async analyzeFailure(result: StoredResult | undefined, job: () => Promise<Job>): Promise<void> {
    let chosen = result;
    if (!chosen) {
      const last = await job();
      const failed = (await this.api.get<JobDetail>(`${this.base}/jobs/${last.id}`)).results.filter(isFailed);
      if (!failed.length) throw new Error(`No test failed in the last run, JOB-${last.number}.`);
      chosen = failed.length === 1 ? failed[0] : (await vscode.window.showQuickPick(failed.map((r) => ({ label: r.title, description: `${r.filePath}, ${r.browser}`, r })), { title: `Failed tests of JOB-${last.number}`, ignoreFocusOut: true }))?.r;
    }
    if (chosen) await this.open(await this.ask('TEST IQ is reading the failure', { task: 'failure_analysis', resultId: chosen.id }));
  }

  // --- Questions and changes to code ------------------------------------------------------------------------------------

  async askAboutCode(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const path = editor && this.workspace.relative(editor.document.uri);
    if (!editor || !path) throw new Error('Open a file of this test project first.');
    const { document, selection } = editor;
    const whole = new vscode.Range(0, 0, document.lineCount, 0);
    const range = selection.isEmpty ? document.validateRange(whole) : new vscode.Range(selection.start, selection.end);
    const code = document.getText(range);
    if (!code.trim()) throw new Error('This file is empty. Use "TEST IQ: Generate Test Using AI".');
    const [explain, simplify, checks, own] = ['Explain this code', 'Make this code simpler, without changing what it tests', 'Add missing checks', 'Ask something else...'];
    let text = await vscode.window.showQuickPick([explain!, simplify!, checks!, own!], { title: `Ask AI about ${selection.isEmpty ? path : 'the selected lines'}`, ignoreFocusOut: true });
    if (text === own) text = await vscode.window.showInputBox({ title: 'Ask AI about this code', prompt: 'A question, or a change you want', ignoreFocusOut: true });
    if (!text?.trim()) return;
    // Secrets are taken out here, before anything is sent, and put back into the answer.
    const redactor = new Redactor();
    const hidden = redactor.hide(code);
    if (hidden.length > MAX_CODE) throw new Error('This file is too long for the local model. Select the part you ask about.');
    const version = document.version;
    const a = await this.ask('TEST IQ is reading your code', { task: 'assistant', text: redactor.hide(text.trim()), code: hidden, path });
    const output = a.output as unknown as AssistantOutput;
    const next = output.code && redactor.restore(output.code).replace(/\n*$/, code.endsWith('\n') ? '\n' : '');
    // In words only, or for a question: the answer itself.
    if (!next || next === code || text === explain) { await this.show(`answer-${a.number}.md`, answerText(a, redactor.restore(output.answer))); return; }

    const [start, end] = [document.offsetAt(range.start), document.offsetAt(range.end)];
    const now = document.getText();
    const proposal = vscode.Uri.from({ scheme: SCHEME, path: `/${a.number}/${path}` });
    this.texts.set(proposal.path, now.slice(0, start) + next + now.slice(end));
    await vscode.commands.executeCommand('vscode.diff', document.uri, proposal, `${path}: now and AI suggestion`, { preview: false });
    const words = redactor.restore(output.answer).replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim();
    const answer = await vscode.window.showInformationMessage(`${words.slice(0, 400) || 'Compare the suggestion on the right.'}${output.problems.length ? ` To check: ${output.problems.join('. ')}` : ''}`, 'Apply', 'Discard');
    if (answer === 'Apply') {
      if (document.isClosed || document.version !== version) throw new Error('The file was changed in the meantime, so nothing was applied. Ask again.');
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, range, next);
      await vscode.workspace.applyEdit(edit);
      await vscode.window.showTextDocument(document, { preview: false });
    }
  }

  // --- Plain words ------------------------------------------------------------------------------------------------------

  /** Finds out which tests a sentence means. The user decides which of them run, and where. */
  async inWords(failure: () => Promise<unknown>): Promise<{ tests: { id: string; path: string }[]; kind?: string; how: 'local' | 'server' } | undefined> {
    const text = await vscode.window.showInputBox({ title: 'Run tests in plain words', prompt: 'You confirm the list before anything runs', placeHolder: 'Run smoke testing for login and member management', ignoreFocusOut: true });
    if (!text?.trim()) return undefined;
    const c = (await this.ask('TEST IQ is reading your request', { task: 'command', text: text.trim() })).output as unknown as CommandOutput;
    if (c.action === 'write_script') { await this.generateTest(text.trim()); return undefined; }
    if (c.action === 'analyse_failure') { await failure(); return undefined; }
    if (c.action !== 'run_tests' || !c.proposal) throw new Error('This is not a request to run tests. Test cases are generated from a requirement in the dashboard.');
    if (c.platform === 'android' || c.platform === 'api') throw new Error(`${c.platform === 'api' ? 'API' : 'Android'} tests are started in the dashboard. Commands in words run browser tests.`);
    const { tests, withoutTests } = c.proposal;
    if (!tests.length) throw new Error(`No approved test fits${withoutTests.length ? ` ${withoutTests.join(', ')}` : ''}.`);
    const picks = await vscode.window.showQuickPick(tests.map((t) => ({ label: t.path, description: t.reason, picked: true, t })), {
      title: `Run these tests in ${this.workspace.environment?.name ?? 'the environment'}?`, canPickMany: true, ignoreFocusOut: true, placeHolder: withoutTests.length ? `No approved test for: ${withoutTests.join(', ')}` : 'Uncheck what should not run',
    });
    if (!picks?.length) return undefined;
    const here = (await Promise.all(picks.map((x) => this.workspace.exists(x.label)))).every(Boolean);
    const how = here ? (await vscode.window.showQuickPick([{ label: 'On this computer', how: 'local' as const }, { label: 'On the TEST IQ server', how: 'server' as const }], { title: 'Where?', ignoreFocusOut: true }))?.how : 'server';
    return how && { tests: picks.map((x) => x.t), kind: c.kind === 'any' ? undefined : c.kind, how };
  }

  /** Opens an earlier request. Returns false when the dashboard shows it better. */
  async open(listed: Pick<Analysis, 'id'>): Promise<boolean> {
    const a = await this.api.get<Analysis>(`${this.base}/ai/analyses/${listed.id}`);
    if (a.status !== 'completed') return false;
    if (a.task === 'script_generation' && a.suggestions.some((s) => s.status === 'proposed')) { await this.reviewScript(a); return true; }
    if (a.task === 'failure_analysis') { await this.show(`failure-${a.number}.md`, failureText(a)); return true; }
    if (a.task === 'assistant') { await this.show(`answer-${a.number}.md`, answerText(a, (a.output as unknown as AssistantOutput).answer)); return true; }
    return false;
  }
}
