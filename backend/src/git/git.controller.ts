import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { encryptSecret } from '../common/secrets.js';
import { CONFIG, type AppConfig } from '../config.js';
import type { Tx } from '../db/db.service.js';
import { Automatic } from '../pipelines/automatic.js';
import { found, paginate, ProjectScope } from '../qa/project-scope.js';
import { GitService, tokenContext } from './git.service.js';
import { type Change, DEFAULT_URL, PATHS, type Provider } from './hosts.js';
import { type Area, impactOf } from './impact.js';
import { HostProblem } from './outbound.js';

const BRANCH = /^[^\s~^:?*[\\\0]{1,200}$/;

export class AreaInput {
  /** For example src/login/** or src/cart */
  @IsString() @Length(1, 200) @Matches(/^(?!(?:[^*]*\*+){6})[^\\\0]*\S[^\\\0]*$/, { message: 'Use a path such as src/login/** with at most five stars.' })
  pattern: string;
  /** Tag of the browser tests that check these files. */
  @IsString() @Length(1, 40) @Matches(/\S/, { message: 'tag must not be blank' })
  tag: string;
}
class RepositorySettings {
  @IsOptional() @IsString() @Matches(BRANCH, { message: 'Enter a branch name such as main.' })
  branch?: string;
  /** Write-only. Missing keeps the stored token, null removes it. */
  @ValidateIf((_, value) => value !== undefined && value !== null) @IsString() @Matches(/^[\x21-\x7e]{1,500}$/, { message: 'The access token must not contain spaces.' })
  token?: string | null;
}
export class ConnectRepository extends RepositorySettings {
  @IsIn(['github', 'gitlab', 'azure'])
  provider: Provider;
  /** Of your own server. Empty for github.com, gitlab.com and dev.azure.com. */
  @IsOptional() @IsString() @MaxLength(300) @Matches(/^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/i, { message: 'Enter an address such as https://git.example.com/api/v4' })
  apiUrl?: string;
  @IsString() @MaxLength(300)
  path: string;
}
export class UpdateRepository extends RepositorySettings {
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => AreaInput)
  areas?: AreaInput[];
}
export class ChangeQuery extends PageQuery {
  @IsOptional() @IsUUID()
  repositoryId?: string;
  @IsOptional() @IsIn(['open', 'merged', 'closed'])
  state?: string;
}
export class RepositoryView {
  id: string; provider: string; apiUrl: string; path: string; branch: string; hasToken: boolean; areas: Area[]; checkedAt: Date | null; checkError: string; connectedBy: string | null;
}
export class CommitView { id: string; repositoryId: string; repository: string; sha: string; message: string; author: string; committedAt: Date; url: string; lastRunId: string | null; lastRunStatus: string | null }
export class PullView {
  id: string; repositoryId: string; repository: string; number: number; title: string; author: string; state: string; source: string; target: string; sha: string; url: string; changedAt: Date; lastRunId: string | null; lastRunStatus: string | null;
}

const REPOSITORY = `SELECT r.id, r.provider, r.api_url AS "apiUrl", r.path, r.branch, r.token_enc IS NOT NULL AS "hasToken", r.areas, r.checked_at AS "checkedAt", r.check_error AS "checkError", u.display_name AS "connectedBy"
  FROM git_repositories r LEFT JOIN users u ON u.id = r.connected_by`;
const LAST_RUN = (sha: string) => `LEFT JOIN LATERAL (SELECT x.id, x.status FROM ci_cd_pipeline_runs x WHERE x.project_id = c.project_id AND x.commit_sha = ${sha} ORDER BY x.number DESC LIMIT 1) run ON true`;
const COMMIT = `SELECT c.id, c.repository_id AS "repositoryId", r.path AS repository, c.sha, c.message, c.author, c.committed_at AS "committedAt", c.url, run.id AS "lastRunId", run.status AS "lastRunStatus"
  FROM git_commits c JOIN git_repositories r ON r.id = c.repository_id ${LAST_RUN('c.sha')}`;
const PULL = `SELECT c.id, c.repository_id AS "repositoryId", r.path AS repository, c.number, c.title, c.author, c.state, c.source_branch AS source, c.target_branch AS target, c.head_sha AS sha, c.url, c.changed_at AS "changedAt",
  run.id AS "lastRunId", run.status AS "lastRunStatus" FROM git_pull_requests c JOIN git_repositories r ON r.id = c.repository_id ${LAST_RUN('c.head_sha')}`;

/** Repositories, their recent changes, and the tests those concern. */
@ApiTags('Git') @ApiBearerAuth()
@Controller('projects/:projectId/git')
export class GitController {
  constructor(private readonly scope: ProjectScope, private readonly git: GitService, private readonly automatic: Automatic, @Inject(CONFIG) private readonly config: AppConfig) {}

  @Get('repositories') @RequirePermission('automation.view')
  repositories(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<RepositoryView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<RepositoryView>(`${REPOSITORY} WHERE r.project_id = $1 ORDER BY lower(r.path), r.id`, [projectId])).rows);
  }

  /** Connects only when the repository can really be read. */
  @Post('repositories') @RequirePermission('environment.manage')
  async connect(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: ConnectRepository): Promise<{ id: string }> {
    const path = body.path.trim().replace(/^\/+|\/+$|\.git$/g, '');
    const { pattern, example } = PATHS[body.provider];
    if (!pattern.test(path) || path.split('/').some((p) => /^\.+$/.test(p))) throw new BadRequestException(`Enter the repository as ${example}.`);
    const apiUrl = (body.apiUrl || DEFAULT_URL[body.provider]).replace(/\/+$/, '');
    await this.scope.read(req, projectId, async () => undefined);
    const branch = await answered(async () => {
      const host = this.git.host(body.provider, apiUrl, path, body.token ?? null);
      const branch = body.branch || await host.defaultBranch();
      if (typeof branch !== 'string' || !BRANCH.test(branch)) throw new HostProblem('This repository has no branch yet. Enter one.');
      await host.commits(branch);
      return branch;
    });
    const id = await this.scope.write(req, projectId, async (tx, log) => {
      const id = randomUUID(); // known beforehand, because the encryption is bound to it
      await tx.query('INSERT INTO git_repositories (id, project_id, provider, api_url, path, branch, token_enc, connected_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [id, projectId, body.provider, apiUrl, path, branch, body.token ? encryptSecret(body.token, this.config.encryptionKey, tokenContext(id)) : null, req.actor.id]);
      await log('repository.connected', id, { provider: body.provider, path, apiUrl, branch, token: !!body.token });
      return id;
    });
    await this.automatic.checkRepository(id);
    return { id };
  }

  /** The address cannot change, because the stored token would then go to another server. */
  @Put('repositories/:id') @HttpCode(204) @RequirePermission('environment.manage')
  async update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateRepository): Promise<void> {
    const before = await this.scope.read(req, projectId, (tx) => this.find(tx, projectId, id));
    const branch = body.branch ?? before.branch;
    if (branch !== before.branch || body.token) {
      await answered(() => (body.token === undefined ? this.git.hostOf(before) : this.git.host(before.provider, before.api_url, before.path, body.token)).commits(branch));
    }
    await this.scope.write(req, projectId, async (tx, log) => {
      // On another branch, the next check starts by learning what is there.
      await tx.query(
        `UPDATE git_repositories SET branch = $2, checked_at = CASE WHEN branch = $2 THEN checked_at END, tried_at = NULL, areas = coalesce($3, areas), token_enc = CASE WHEN $4 THEN $5::bytea ELSE token_enc END WHERE id = $1`,
        [id, branch, body.areas ? JSON.stringify(body.areas.map((a) => ({ pattern: a.pattern.trim(), tag: a.tag.trim() }))) : null, body.token !== undefined,
          body.token ? encryptSecret(body.token, this.config.encryptionKey, tokenContext(id)) : null]);
      await log('repository.updated', id, { path: before.path, branch, areas: body.areas?.length, token: body.token === undefined ? 'kept' : body.token ? 'replaced' : 'removed' });
    });
  }

  @Delete('repositories/:id') @HttpCode(204) @RequirePermission('environment.manage')
  disconnect(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { path } = await this.find(tx, projectId, id);
      await tx.query('DELETE FROM git_repositories WHERE id = $1', [id]);
      await log('repository.disconnected', id, { path });
    });
  }

  @Post('repositories/:id/check') @HttpCode(200) @RequirePermission('automation.run')
  async check(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<{ checkError: string }> {
    await this.scope.write(req, projectId, (tx) => this.find(tx, projectId, id));
    await this.automatic.checkRepository(id);
    return this.scope.read(req, projectId, async (tx) => (await tx.query<{ checkError: string }>('SELECT check_error AS "checkError" FROM git_repositories WHERE id = $1', [id])).rows[0] ?? { checkError: '' });
  }

  @Get('commits') @RequirePermission('automation.view')
  commits(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ChangeQuery): Promise<Page<CommitView>> {
    return this.scope.read(req, projectId, (tx) => paginate<CommitView>(tx,
      `${COMMIT} WHERE c.project_id = $1 AND ($2::uuid IS NULL OR c.repository_id = $2) AND ($3::text IS NULL OR c.message ILIKE $3 OR c.author ILIKE $3 OR c.sha ILIKE $3)`,
      [projectId, q.repositoryId ?? null, likePattern(q.search)], '"committedAt" DESC, id', q));
  }
  @Get('pulls') @RequirePermission('automation.view')
  pulls(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ChangeQuery): Promise<Page<PullView>> {
    return this.scope.read(req, projectId, (tx) => paginate<PullView>(tx,
      `${PULL} WHERE c.project_id = $1 AND ($2::uuid IS NULL OR c.repository_id = $2) AND ($3::text IS NULL OR c.title ILIKE $3 OR c.author ILIKE $3) AND ($4::text IS NULL OR c.state = $4)`,
      [projectId, q.repositoryId ?? null, likePattern(q.search), q.state ?? null], '"changedAt" DESC, id', q));
  }

  @Get('commits/:id') @RequirePermission('automation.view')
  commit(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.change<CommitView>(req, projectId, 'commit', id);
  }
  @Get('pulls/:id') @RequirePermission('automation.view')
  pull(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.change<PullView>(req, projectId, 'pull', id);
  }

  /** A change with its files and the tests it concerns. */
  private async change<T extends CommitView | PullView>(req: AppRequest, projectId: string, kind: 'commit' | 'pull', id: string) {
    const { change, stored } = await this.scope.read(req, projectId, async (tx) => ({
      change: found((await tx.query<T>(`${kind === 'commit' ? COMMIT : PULL} WHERE c.project_id = $1 AND c.id = $2`, [projectId, id])).rows[0], kind === 'commit' ? 'Commit' : 'Pull request'),
      stored: (await tx.query<{ files: Change[] | null }>(kind === 'commit' ? 'SELECT files FROM git_commits WHERE id = $1' : 'SELECT CASE WHEN files_sha = head_sha THEN files END AS files FROM git_pull_requests WHERE id = $1', [id])).rows[0]?.files,
    }));
    let files = stored ?? null;
    let filesError = '';
    try { files ??= await this.git.files(kind, id, change.repositoryId); } catch (e) { if (!(e instanceof HostProblem)) throw e; filesError = e.message; }
    return this.scope.read(req, projectId, async (tx) => {
      const areas = (await tx.query<{ areas: Area[] }>('SELECT areas FROM git_repositories WHERE id = $1', [change.repositoryId])).rows[0]?.areas ?? [];
      const text = kind === 'commit' ? (change as CommitView).message : `${(change as PullView).title}\n${(change as PullView).source.replaceAll(/[/_]/g, ' ')}`;
      const { rows: runs } = await tx.query<{ id: string; number: number; name: string; status: string; createdAt: Date }>(
        `SELECT x.id, x.number, l.name, x.status, x.created_at AS "createdAt" FROM ci_cd_pipeline_runs x JOIN ci_cd_pipelines l ON l.id = x.pipeline_id WHERE x.project_id = $1 AND x.commit_sha = $2 ORDER BY x.number DESC LIMIT 20`, [projectId, change.sha]);
      return { ...change, files: files ?? [], filesError, runs, impact: await impactOf(tx, projectId, text, files ?? [], areas) };
    });
  }

  private async find(tx: Tx, projectId: string, id: string) {
    const repository = await this.git.repository(tx, id);
    return found(repository.project_id === projectId ? repository : undefined, 'Repository');
  }
}

/** Problems of the Git host are the person's to solve, so they are told what it said. */
async function answered<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) { throw e instanceof HostProblem ? new BadRequestException(e.message) : e; }
}
