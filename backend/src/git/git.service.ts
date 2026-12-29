import { Inject, Injectable, Logger } from '@nestjs/common';
import { decryptSecret } from '../common/secrets.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Db, type Tx } from '../db/db.service.js';
import { found } from '../qa/project-scope.js';
import { type Change, gitHost, type GitHost, type Provider, type Report } from './hosts.js';
import type { Area } from './impact.js';
import { HostProblem, send } from './outbound.js';

export interface Repository { id: string; project_id: string; provider: Provider; api_url: string; path: string; branch: string; token_enc: Buffer | null; areas: Area[]; checked_at: Date | null }
/** What is new since the last check. */
export interface News { repositoryId: string; projectId: string; userId: string; branch: string; commit?: string; pulls: { number: number; sha: string; branch: string }[] }

const SHA = /^[0-9a-f]{40,64}$/;
const clean = (value: unknown, longest: number): string => String(value ?? '').replaceAll('\0', '').slice(0, longest);
/** Only web addresses become links. */
const link = (value: unknown): string => /^https?:\/\//i.test(String(value)) ? clean(value, 1000) : '';
export const tokenContext = (repositoryId: string): string => `git_repositories:${repositoryId}`;

@Injectable()
export class GitService {
  private readonly logger = new Logger('Git');
  private readonly own: string[];
  private readonly checking = new Set<string>();

  constructor(@Inject(CONFIG) private readonly config: AppConfig, private readonly db: Db) {
    this.own = [...[config.databaseUrl, config.keycloakUrl, config.queueUrl, ...(config.ai ? [config.ai.url] : [])].map((url) => new URL(url).hostname), 'web'];
  }

  host(provider: Provider, apiUrl: string, path: string, token: string | null): GitHost {
    return gitHost(provider, apiUrl, path, token, (method, url, headers, body) => send(new URL(url), { method, headers, body, own: this.own }));
  }
  hostOf(r: Repository): GitHost {
    return this.host(r.provider, r.api_url, r.path, r.token_enc && decryptSecret(r.token_enc, this.config.encryptionKey, tokenContext(r.id)));
  }
  async repository(tx: Tx, id: string): Promise<Repository> {
    return found((await tx.query<Repository>('SELECT id, project_id, provider, api_url, path, branch, token_enc, areas, checked_at FROM git_repositories WHERE id = $1', [id])).rows[0], 'Repository');
  }

  /** Reads new commits and pull requests. The first check only learns what is there, so it reports no news. */
  async check(target: { id: string; project_id: string; user_id: string | null }): Promise<News | undefined> {
    const { id, user_id: userId } = target;
    if (!userId || this.checking.has(id)) return undefined;
    this.checking.add(id);
    try {
      const repository = await this.db.as(userId, (tx) => this.repository(tx, id));
      const host = this.hostOf(repository);
      const [commits, pulls] = await Promise.all([host.commits(repository.branch), host.pulls()]);
      return await this.db.as(userId, async (tx) => {
        const good = commits.filter((c) => SHA.test(c.sha));
        const { rows: added } = await tx.query<{ sha: string }>(
          `INSERT INTO git_commits (repository_id, project_id, sha, message, author, committed_at, url)
           SELECT $1, $2, sha, message, author, at, url FROM jsonb_to_recordset($3::jsonb) AS c(sha text, message text, author text, at timestamptz, url text)
           ON CONFLICT (repository_id, sha) DO NOTHING RETURNING sha`,
          [id, repository.project_id, JSON.stringify(good.map((c) => ({ sha: c.sha, message: clean(c.message, 10_000), author: clean(c.author, 200), at: c.at, url: link(c.url) })))]);
        const { rows: known } = await tx.query<{ number: number; head_sha: string }>('SELECT number, head_sha FROM git_pull_requests WHERE repository_id = $1', [id]);
        await tx.query(
          `INSERT INTO git_pull_requests (repository_id, project_id, number, title, author, state, source_branch, target_branch, head_sha, url, changed_at)
           SELECT $1, $2, number, title, author, state, source, target, sha, url, at
           FROM jsonb_to_recordset($3::jsonb) AS p(number int, title text, author text, state text, source text, target text, sha text, url text, at timestamptz)
           ON CONFLICT (repository_id, number) DO UPDATE SET title = excluded.title, state = excluded.state, source_branch = excluded.source_branch,
             target_branch = excluded.target_branch, head_sha = excluded.head_sha, url = excluded.url, changed_at = excluded.changed_at`,
          [id, repository.project_id, JSON.stringify(pulls.map((p) => ({ ...p, title: clean(p.title, 1000), author: clean(p.author, 200), source: clean(p.source, 300), target: clean(p.target, 300), sha: clean(p.sha, 64), url: link(p.url) })))]);
        await tx.query(`UPDATE git_repositories SET checked_at = now(), tried_at = now(), check_error = '' WHERE id = $1`, [id]);

        const first = !repository.checked_at;
        const head = good[0]?.sha;
        return {
          repositoryId: id, projectId: repository.project_id, userId, branch: repository.branch,
          ...(!first && head && added.some((c) => c.sha === head) && { commit: head }),
          pulls: first ? [] : pulls.filter((p) => p.state === 'open' && SHA.test(p.sha) && known.find((k) => k.number === p.number)?.head_sha !== p.sha).map((p) => ({ number: p.number, sha: p.sha, branch: clean(p.source, 300) })),
        };
      });
    } catch (e) {
      if (!(e instanceof HostProblem)) this.logger.error(`Check of ${id}`, e instanceof Error ? e.stack : String(e));
      const message = e instanceof HostProblem ? e.message : 'The answer of the Git host could not be read.';
      await this.db.as(userId, (tx) => tx.query('UPDATE git_repositories SET tried_at = now(), check_error = $2 WHERE id = $1', [id, message])).catch(() => {});
      return undefined;
    } finally {
      this.checking.delete(id);
    }
  }

  /** The changed files of a commit or pull request, read from the host once and then kept. */
  async files(kind: 'commit' | 'pull', id: string, repositoryId: string): Promise<Change[]> {
    const [target] = await this.db.repositoriesToCheck(repositoryId);
    if (!target?.user_id) throw new HostProblem('No Admin Tester can read this repository any more.');
    const table = kind === 'commit' ? 'git_commits' : 'git_pull_requests';
    const { repository, change } = await this.db.as(target.user_id, async (tx) => ({
      repository: await this.repository(tx, target.id),
      change: (await tx.query<{ sha: string; number?: number }>(kind === 'commit' ? 'SELECT sha FROM git_commits WHERE id = $1' : 'SELECT head_sha AS sha, number FROM git_pull_requests WHERE id = $1', [id])).rows[0]!,
    }));
    const host = this.hostOf(repository);
    const files = (kind === 'commit' ? await host.commitFiles(change.sha) : await host.pullFiles(change.number!)).slice(0, 2000).map((f) => ({ path: clean(f.path, 1000), status: f.status }));
    await this.db.as(target.user_id, (tx) => tx.query(`UPDATE ${table} SET files = $2${kind === 'pull' ? ', files_sha = $3' : ''} WHERE id = $1`, [id, JSON.stringify(files), ...(kind === 'pull' ? [change.sha] : [])]));
    return files;
  }
  async report(userId: string, repositoryId: string, report: Report): Promise<void> {
    const repository = await this.db.as(userId, (tx) => this.repository(tx, repositoryId));
    await this.hostOf(repository).report(report);
  }
}
