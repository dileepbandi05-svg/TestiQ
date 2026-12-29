import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Db } from '../db/db.service.js';
import { GitService } from '../git/git.service.js';
import type { State } from '../git/hosts.js';
import { HostProblem } from '../git/outbound.js';
import { PipelineService } from './pipelines.service.js';

const EVERY = 5_000;
/** After this long, a missed clock time is left out rather than made up for in the middle of the day. */
const TOO_LATE = 60 * 60_000;
const TRIES = 3;

/** What happens without a person: schedules, checks of repositories, and results for the Git host. */
@Injectable()
export class Automatic implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Automatic');
  private readonly busy = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Db, private readonly git: GitService, private readonly pipelines: PipelineService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.once('schedules', () => this.schedules());
      void this.once('reports', () => this.reports());
      void this.once('repositories', async () => { for (const r of await this.db.repositoriesToCheck()) await this.checkRepository(r.id); });
    }, EVERY);
  }
  onApplicationShutdown(): void { clearInterval(this.timer); }

  /** A slow round is finished before the next one of its kind begins. */
  private async once(name: string, work: () => Promise<void>): Promise<void> {
    if (this.busy.has(name)) return;
    this.busy.add(name);
    try { await work(); } catch (e) { this.logger.error(name, e instanceof Error ? e.stack : String(e)); } finally { this.busy.delete(name); }
  }

  private async schedules(): Promise<void> {
    for (const s of await this.db.dueSchedules()) {
      const going = s.last_run_id && await this.db.as(s.user_id, async (tx) => !!(await tx.query(`SELECT 1 FROM ci_cd_pipeline_runs WHERE id = $1 AND status = 'running'`, [s.last_run_id])).rowCount);
      if (Date.now() - s.due.getTime() > TOO_LATE) await this.db.scheduleDone(s.id, null, `Left out: TestiQ was not running at the planned time.`);
      else if (going) await this.db.scheduleDone(s.id, null, 'Left out: the run before had not finished.');
      else {
        const { runId, problem } = await this.pipelines.startUnattended(s.user_id, s.project_id, s.pipeline_id, { trigger: 'schedule' });
        await this.db.scheduleDone(s.id, runId, problem);
      }
    }
  }

  async checkRepository(id: string): Promise<void> {
    const [target] = await this.db.repositoriesToCheck(id);
    const news = target && await this.git.check(target);
    if (!news || (!news.commit && !news.pulls.length)) return;
    const { rows } = await this.db.as(news.userId, (tx) => tx.query<{ id: string; updated_by: string; on_commit: boolean; on_pull_request: boolean }>(
      'SELECT id, updated_by, on_commit, on_pull_request FROM ci_cd_pipelines WHERE repository_id = $1 AND archived_at IS NULL AND (on_commit OR on_pull_request) ORDER BY created_at', [news.repositoryId]));
    for (const p of rows) {
      if (p.on_commit && news.commit) await this.pipelines.startUnattended(p.updated_by, news.projectId, p.id, { trigger: 'commit', commit: news.commit, branch: news.branch });
      if (p.on_pull_request) for (const pull of news.pulls) await this.pipelines.startUnattended(p.updated_by, news.projectId, p.id, { trigger: 'pull_request', commit: pull.sha, branch: pull.branch, pull: pull.number });
    }
  }

  private async reports(): Promise<void> {
    for (const due of await this.db.reportsDue()) {
      if (!due.user_id) continue;
      const user = due.user_id;
      const run = (await this.db.as(user, (tx) => tx.query<{ status: State; commit_sha: string; error: string; report_tries: number; name: string; passed: number; done: number }>(
        `SELECT x.status, x.commit_sha, x.error, x.report_tries, l.name, count(r.id) FILTER (WHERE r.status = 'passed')::int AS passed, count(r.id) FILTER (WHERE r.status <> 'skipped')::int AS done
         FROM ci_cd_pipeline_runs x JOIN ci_cd_pipelines l ON l.id = x.pipeline_id LEFT JOIN automation_jobs j ON j.pipeline_run_id = x.id LEFT JOIN automation_results r ON r.job_id = j.id
         WHERE x.id = $1 GROUP BY x.id, l.name`, [due.id]))).rows[0];
      if (!run) continue;
      const text = run.status === 'running' ? 'Tests are running' : run.status === 'error' ? run.error : `${run.passed} of ${run.done} tests passed`;
      let state = 'sent', problem = '';
      try {
        await this.git.report(user, due.repository_id, { sha: run.commit_sha, state: run.status, name: `TestiQ / ${run.name}`, text, url: this.pipelines.linkTo(due.project_id, due.id) });
      } catch (e) {
        if (!(e instanceof HostProblem)) this.logger.error(`Report of ${due.id}`, e instanceof Error ? e.stack : String(e));
        problem = e instanceof HostProblem ? e.message : 'The result could not be sent.';
        state = run.report_tries + 1 < TRIES ? 'due' : 'failed';
      }
      // Only when the run has not ended in the meantime, which makes another report due.
      await this.db.as(user, (tx) => tx.query('UPDATE ci_cd_pipeline_runs SET report = $2, report_error = $3, report_tries = report_tries + 1 WHERE id = $1 AND status = $4', [due.id, state, problem, run.status]));
    }
  }
}
