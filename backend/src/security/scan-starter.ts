import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { JobStarter, type JobOptions, type NewJob, usableEnvironment } from '../automation/job-starter.js';
import type { AppRequest } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import type { Provider } from '../git/hosts.js';
import { found } from '../qa/project-scope.js';
import { cloneUrl, imageName, isActive, requirePermit, type ScanKind, type ScanOptions, type ScanSettings } from './scan.js';

export interface WantedScan { kind: ScanKind; environmentId?: string; repositoryId?: string; image?: string; options?: ScanOptions; confirmProduction?: boolean }
type Log = (action: string, entityId: string | undefined, details?: Record<string, unknown>) => Promise<void>;
interface ScanRow { id: string; number: number; kind: ScanKind; target: string; environment_id: string | null; settings: ScanSettings }

const TITLE: Record<ScanKind, string> = { web: 'Website scan', web_active: 'Active website scan', api: 'API scan', repository: 'Repository scan', image: 'Image scan' };
/** Host names of images, in the way Docker reads them: a first part with a dot, a colon or "localhost" is a server. */
const IMAGE = /^(?:[a-z0-9.-]+(?::\d{1,5})?\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[0-9a-f]{64})?$/;

/** The one way to start a scan: from the page, from the editor, from a pipeline or as a retest. */
@Injectable()
export class ScanStarter {
  constructor(private readonly jobs: JobStarter) {}

  /** Checks everything that must hold for this target. Called again when a request is approved, because time has passed. */
  private async prepare(tx: Tx, req: AppRequest, projectId: string, wanted: WantedScan): Promise<{ target: string; settings: ScanSettings }> {
    const { kind, options = {} } = wanted;
    if (kind === 'repository') {
      if (!wanted.repositoryId) throw new BadRequestException('Choose the repository to scan.');
      const r = found((await tx.query<{ id: string; provider: Provider; api_url: string; path: string; branch: string }>('SELECT id, provider, api_url, path, branch FROM git_repositories WHERE project_id = $1 AND id = $2', [projectId, wanted.repositoryId])).rows[0], 'Repository');
      return { target: `${r.path}, branch ${r.branch}`, settings: { scan: kind, scope: `repository:${r.id}`, repository: { id: r.id, url: cloneUrl(r.provider, r.api_url, r.path), branch: r.branch } } };
    }
    if (kind === 'image') {
      const image = wanted.image?.trim() ?? '';
      if (!IMAGE.test(image) || image.length > 300) throw new BadRequestException('Enter the image as in "docker pull", for example nginx:1.29 or registry.example.com/shop/web:2.4.');
      return { target: image, settings: { scan: kind, scope: `image:${imageName(image)}`, image } };
    }
    if (!wanted.environmentId) throw new BadRequestException('Choose the environment to scan.');
    const environment = { id: wanted.environmentId, ...await usableEnvironment(tx, req, projectId, { environmentId: wanted.environmentId, confirmProduction: wanted.confirmProduction }) };
    await requirePermit(tx, environment, kind);
    if (options.header && !(await tx.query('SELECT 1 FROM environment_secrets WHERE environment_id = $1 AND name = $2', [environment.id, options.header.secret])).rowCount) {
      throw new BadRequestException(`${environment.name} has no secret named "${options.header.secret}".`);
    }
    return { target: `${environment.name}, ${environment.base_url}`, settings: { scan: kind, scope: `${kind === 'api' ? 'api' : 'web'}:${environment.id}`, ...options } };
  }

  /** Stores the scan. Without the right to approve, a scan that attacks only becomes a request. Dispatch the job after the transaction. */
  async start(tx: Tx, log: Log, req: AppRequest, projectId: string, wanted: WantedScan, more: JobOptions & { confirmActive?: boolean } = {}): Promise<{ id: string; job: NewJob | null }> {
    const { target, settings } = await this.prepare(tx, req, projectId, wanted);
    const active = isActive(wanted.kind);
    const approves = req.actor.permissions.includes('security.approve');
    if (active && more.pipelineRunId) throw new BadRequestException('A pipeline cannot start a scan that attacks, because a person has to approve each one.');
    if (active && approves && !more.confirmActive) throw new BadRequestException('This scan attacks the application and can change its data. Confirm it explicitly.');
    const { rows: [scan] } = await tx.query<ScanRow>(
      `INSERT INTO security_scans (project_id, kind, environment_id, repository_id, target, settings, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, number, kind, target, environment_id, settings`,
      [projectId, wanted.kind, settings.repository || settings.image ? null : wanted.environmentId, settings.repository?.id ?? null, target.slice(0, 500), JSON.stringify(settings), req.actor.id]);
    await log('security_scan.requested', scan!.id, { kind: wanted.kind, target });
    if (active && !approves) return { id: scan!.id, job: null };
    return { id: scan!.id, job: await this.run(tx, log, req, projectId, scan!, '', more, wanted.confirmProduction) };
  }

  async approve(tx: Tx, log: Log, req: AppRequest, projectId: string, id: string, decision: string): Promise<NewJob> {
    if (!req.actor.permissions.includes('security.approve')) throw new ForbiddenException('Only an Admin Tester approves scans.');
    const scan = found((await tx.query<ScanRow & { state: string }>(`SELECT id, number, kind, target, environment_id, settings, state FROM security_scans WHERE project_id = $1 AND id = $2 FOR UPDATE`, [projectId, id])).rows[0], 'Scan');
    if (scan.state !== 'requested') throw new ConflictException('This request has been decided already.');
    if (!scan.environment_id) throw new ConflictException('The environment of this request was deleted.');
    const { target } = await this.prepare(tx, req, projectId, { kind: scan.kind, environmentId: scan.environment_id, options: scan.settings });
    if (target !== scan.target) throw new ConflictException('The environment has changed since this was requested. Ask for a new request.');
    await log('security_scan.approved', id, { kind: scan.kind, target });
    return this.run(tx, log, req, projectId, scan, decision, {});
  }

  private async run(tx: Tx, log: Log, req: AppRequest, projectId: string, scan: ScanRow, decision: string, options: JobOptions, confirmProduction?: boolean): Promise<NewJob> {
    const job = await this.jobs.insert(tx, log, req, projectId, 'security.run', scan.environment_id ? { environmentId: scan.environment_id, confirmProduction } : null, { origin: options.origin, pipelineRunId: options.pipelineRunId, kind: options.kind },
      async () => ({ title: `${TITLE[scan.kind]}: ${scan.target}`.slice(0, 300), settings: scan.settings }));
    await tx.query(`UPDATE security_scans SET state = 'started', job_id = $2, decided_by = $3, decision = $4 WHERE id = $1`, [scan.id, job.id, req.actor.id, decision]);
    return job;
  }
}
