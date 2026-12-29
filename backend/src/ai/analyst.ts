import { HttpException, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { filesOf, javaProblems, type DraftScenario } from '../api-framework/ai.js';
import { Live } from '../automation/live.js';
import { problemsOfChange, type SourceFile } from '../framework/conventions.js';
import { frameworkOf, projectFiles } from '../framework/framework.controller.js';
import { Db, type JobOwner, type Tx } from '../db/db.service.js';
import { AiEngine, type EngineEvent, type ModelCall } from './engine.js';
import { Knowledge } from './knowledge.js';
import { hideSecrets } from './redact.js';
import { syntaxErrors } from './script-check.js';
import { TaskInput, type Analysis } from './tasks.js';

const LOST_AFTER = '60 seconds';
const TIME_LIMIT = 30 * 60_000;
class Stopped extends Error {}

/** Works through the requests to the AI one at a time, because a local model has one processor to run on. */
@Injectable()
export class Analyst implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Analyst');
  private readonly input: TaskInput;
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly closing = new AbortController();

  constructor(private readonly db: Db, private readonly engine: AiEngine, knowledge: Knowledge, private readonly live: Live) {
    this.input = new TaskInput(db, knowledge);
  }

  onApplicationBootstrap(): void {
    if (this.engine.enabled) this.timer = setInterval(() => this.wake(), 10_000);
  }
  onApplicationShutdown(): void {
    clearInterval(this.timer);
    this.closing.abort(new Error('closing'));
  }

  /** Call after a request is committed. */
  wake(): void {
    if (this.busy || this.closing.signal.aborted) return;
    this.busy = true;
    void this.work().catch((e: Error) => this.logger.error('The queue stopped for a moment', e.stack)).finally(() => { this.busy = false; });
  }

  private async work(): Promise<void> {
    for (let next: JobOwner | undefined; !this.closing.signal.aborted && (next = await this.db.nextAnalysis(LOST_AFTER));) {
      const owner = next;
      try { await this.one(owner); } catch (e) {
        if (this.closing.signal.aborted) return; // The next start marks it as failed.
        const stopped = e instanceof Stopped;
        if (!stopped && !(e instanceof HttpException)) this.logger.error(`Analysis ${owner.id} failed`, (e as Error).stack);
        const error = stopped ? '' : e instanceof HttpException ? e.message : 'The analysis failed. The server log has the details.';
        await this.finish(owner, stopped ? 'cancelled' : 'failed', { error }).catch((x: Error) => this.logger.error(`Analysis ${owner.id} could not be closed`, x.stack));
      }
    }
  }

  private async one(owner: JobOwner): Promise<void> {
    const analysis = await this.db.as(owner.created_by, async (tx) => (await tx.query<Analysis>('SELECT * FROM ai_analysis WHERE id = $1', [owner.id])).rows[0]);
    if (!analysis) throw new Error('The person who asked can no longer open this project.');
    const stop = new AbortController();
    let progress = 'Collecting project data';
    let shown = '';
    const beat = async (): Promise<void> => {
      const cancel = await this.db.as(owner.created_by, async (tx) => (await tx.query<{ cancel: boolean }>(
        `UPDATE ai_analysis SET heartbeat_at = now(), progress = $2 WHERE id = $1 AND status = 'running' RETURNING cancel_requested_at IS NOT NULL AS cancel`, [owner.id, progress])).rows[0]?.cancel ?? true);
      if (cancel) stop.abort(new Stopped());
      if (progress !== shown) this.tell(owner, 'running', shown = progress);
    };
    await beat();
    const beats = setInterval(() => { beat().catch((e: Error) => this.logger.warn(e.message)); }, 2000);
    const signal = AbortSignal.any([stop.signal, this.closing.signal, AbortSignal.timeout(TIME_LIMIT)]);
    try {
      const input = hideSecrets(await this.input.build(analysis));
      signal.throwIfAborted();
      let step = '';
      let end: Extract<EngineEvent, { event: 'result' | 'error' }> | undefined;
      for await (const event of this.engine.run(analysis.task, analysis.model, input, signal)) {
        if (event.event === 'step') progress = step = event.step;
        else if (event.event === 'tokens') progress = `${step}, ${event.count} words so far`;
        else if (event.event === 'call') await this.record(owner, event);
        else end = event;
      }
      signal.throwIfAborted();
      if (!end) return await this.finish(owner, 'failed', { error: 'The AI engine stopped before it was done. Ask again.' });
      if (end.event === 'error') return await this.finish(owner, 'failed', { error: end.message });
      const output = await this.complete(analysis, end.output);
      await this.finish(owner, 'completed', { output, promptVersion: end.promptVersion, suggestions: suggestionsOf(analysis, output) });
    } catch (e) {
      if (stop.signal.aborted) throw stop.signal.reason;
      if ((e as Error).name === 'TimeoutError') return await this.finish(owner, 'failed', { error: 'The model needed more than 30 minutes. Use a smaller model or ask for less.' });
      throw e;
    } finally {
      clearInterval(beats);
    }
  }

  /** Adds what only the server can know. */
  private async complete(a: Analysis, output: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (a.task === 'defect_triage') {
      const candidates = await this.input.candidates(a);
      return { ...output, comparisons: (output['comparisons'] as { candidate: number; reason: string; same_problem: boolean }[]).flatMap((c) => {
        const match = candidates[c.candidate - 1];
        return match ? [{ defectId: match.id, label: match.label, title: match.title, similarity: match.similarity, reason: c.reason, sameProblem: c.same_problem }] : [];
      }) };
    }
    if (a.task === 'command') return output['action'] === 'run_tests' ? { ...output, proposal: await this.input.proposal(a, output as unknown as { kind: string; topics: string[] }) } : output;
    if (a.task === 'api_scenarios') {
      const taken = await this.db.as(a.created_by, async (tx) => new Set((await tx.query<{ path: string }>('SELECT lower(path) AS path FROM automation_files WHERE project_id = $1', [a.project_id])).rows.map((r) => r.path)));
      const files = filesOf(a.title, output['scenarios'] as DraftScenario[], await this.input.apiEndpoints(a), taken);
      const found = await this.db.as(a.created_by, (tx) => javaProblems(tx, a.project_id, [{ path: files.path, content: files.code }, ...files.files.map((f) => ({ path: f.path, content: f.code }))]));
      return { ...output, ...files, problems: [...output['problems'] as string[], ...found] };
    }
    const code = output['code'] as string | null | undefined;
    if (!code) return output;
    const problems = [...(output['problems'] as string[]), ...syntaxErrors(code)];
    const path = (output['path'] ?? a.request.path) as string | undefined;
    if (path) problems.push(...await this.db.as(a.created_by, (tx) => conventionErrors(tx, a.project_id, [{ path, content: code }, ...((output['files'] ?? []) as Draft[]).map((f) => ({ path: f.path, content: f.code }))])));
    if (path) return { ...output, problems: [...new Set(problems)] };
    return { ...output, problems };
  }

  private record(owner: JobOwner, c: ModelCall): Promise<unknown> {
    const text = (value: string) => value.replaceAll('\u0000', '');
    return this.db.as(owner.created_by, (tx) => tx.query(
      `INSERT INTO ai_execution_logs (analysis_id, project_id, step, model, prompt, response, prompt_sha256, prompt_tokens, response_tokens, duration_ms, outcome) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [owner.id, owner.project_id, c.step, c.model, text(`${c.system}\n\n${c.prompt}`), text(c.response), c.promptSha256, c.promptTokens, c.responseTokens, c.durationMs, c.outcome]));
  }

  private async finish(owner: JobOwner, status: string, end: { error?: string; output?: object; promptVersion?: string; suggestions?: { kind: string; content: object }[] }): Promise<void> {
    await this.db.as(owner.created_by, async (tx) => {
      for (const [i, s] of (end.suggestions ?? []).entries()) {
        await tx.query('INSERT INTO ai_recommendations (analysis_id, project_id, position, kind, original, content) VALUES ($1, $2, $3, $4, $5, $5)', [owner.id, owner.project_id, i + 1, s.kind, JSON.stringify(s.content)]);
      }
      await tx.query(`UPDATE ai_analysis SET status = $2, error = $3, output = $4, prompt_version = $5, progress = '', finished_at = now() WHERE id = $1 AND status = 'running'`,
        [owner.id, status, end.error ?? '', end.output ? JSON.stringify(end.output) : null, end.promptVersion ?? '']);
    });
    this.tell(owner, status);
  }
  private tell(owner: JobOwner, status: string, progress = ''): void {
    this.live.analysis({ id: owner.id, projectId: owner.project_id, status, progress });
  }
}

interface Draft { path: string; code: string }
/** Where new files leave the conventions of the project's framework. Nothing for a project without one. */
export async function conventionErrors(tx: Tx, projectId: string, files: SourceFile[]): Promise<string[]> {
  if ((await frameworkOf(tx, projectId)).approach === 'plain') return [];
  const project = await projectFiles(tx, projectId);
  return [...files.slice(1).filter((f) => f.path.endsWith('.ts')).flatMap((f) => syntaxErrors(f.content).map((e) => `${f.path}: ${e}`)), ...problemsOfChange(files, project).map((p) => `${p.path}, line ${p.line}: ${p.message}`)];
}

interface DraftCase { title: string; technique: string; preconditions: string; test_data: string; priority: string; steps: { action: string; expected: string }[]; criteria: number[] }

/** What a person can accept. Test cases take the form in which they are stored. */
function suggestionsOf(a: Analysis, output: Record<string, unknown>): { kind: string; content: object }[] {
  if (a.task === 'test_generation') {
    return (output['cases'] as DraftCase[]).map((c) => ({ kind: 'test_case', content: {
      title: c.title, technique: c.technique, preconditions: c.preconditions, testData: c.test_data, priority: c.priority, criteria: c.criteria,
      steps: c.steps.map((s) => ({ action: s.action, expectedResult: s.expected })),
    } }));
  }
  if (a.task === 'api_scenarios') return [{ kind: 'script', content: { path: output['path'], code: output['code'], files: output['files'] } }];
  if (a.task === 'script_generation') {
    const name = a.title.replace(/^Script(?: for TC-(\d+))?:? /, (_, n?: string) => n ? `tc-${n}-` : '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50).replace(/-$/, '');
    return [{ kind: 'script', content: { path: output['path'] ?? `tests/${name || 'generated'}.spec.ts`, code: output['code'], ...((output['files'] as Draft[] | undefined)?.length && { files: output['files'] }) } }];
  }
  return [];
}
