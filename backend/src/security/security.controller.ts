import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { JobStarter } from '../automation/job-starter.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { found, paginate, ProjectScope, requireAssignee } from '../qa/project-scope.js';
import { OPEN, SCAN_KINDS, SEVERITIES, type ScanKind, type ScanSettings } from './scan.js';
import { ScanStarter } from './scan-starter.js';

const STATUSES = ['open', 'confirmed', 'in_progress', 'resolved', 'verified', 'reopened', 'accepted', 'false_positive'];
/** What a person can do. Only a scan that looks again sets "verified". */
export const NEXT: Record<string, string[]> = {
  open: ['confirmed', 'in_progress', 'resolved', 'accepted', 'false_positive'], confirmed: ['in_progress', 'resolved', 'accepted', 'false_positive'], in_progress: ['confirmed', 'resolved', 'accepted', 'false_positive'],
  resolved: ['reopened'], verified: ['reopened'], reopened: ['confirmed', 'in_progress', 'resolved', 'accepted', 'false_positive'], accepted: ['reopened'], false_positive: ['reopened'],
};

export class HeaderInput {
  @Matches(/^[A-Za-z][A-Za-z0-9-]{0,60}$/, { message: 'Enter the name of a header, such as Authorization' })
  name: string;
  /** Text before the secret, such as "Bearer ". */
  @IsString() @MaxLength(40) @Matches(/^[\x20-\x7e]*$/, { message: 'prefix must be plain text' })
  prefix: string = '';
  @IsString() @Length(1, 60)
  secret: string;
}
export class ScanInput {
  @IsIn(SCAN_KINDS)
  kind: ScanKind;
  @IsOptional() @IsUUID()
  environmentId?: string;
  @IsOptional() @IsUUID()
  repositoryId?: string;
  @IsOptional() @IsString() @MaxLength(300)
  image?: string;
  /** Paths that the scan must not open. */
  @IsOptional() @IsArray() @ArrayMaxSize(30) @Matches(/^\/[^\s"'\\]{0,300}$/, { each: true, message: 'Paths to leave out start with /' })
  exclude?: string[];
  @IsOptional() @IsInt() @Min(1) @Max(45)
  minutes?: number;
  @ValidateIf((s: ScanInput) => s.kind === 'api') @Matches(/^\/[^\s"'\\]{0,300}$/, { message: 'Enter where the OpenAPI document is, such as /openapi.json' })
  openApiPath?: string;
  @IsOptional() @ValidateNested() @Type(() => HeaderInput)
  header?: HeaderInput;
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
  /** An Admin Tester confirms that this scan attacks. For others it becomes a request. */
  @IsOptional() @IsBoolean()
  confirmActive?: boolean;
  @IsOptional() @IsIn(['dashboard', 'editor'])
  origin?: string;
}
export class Decision {
  @IsBoolean()
  approve: boolean;
  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
export class Retest {
  @IsOptional() @IsBoolean()
  confirmProduction?: boolean;
  @IsOptional() @IsBoolean()
  confirmActive?: boolean;
}
export class ScanQuery extends PageQuery {
  @IsOptional() @IsIn(SCAN_KINDS)
  kind?: string;
  @IsOptional() @IsIn(['requested', 'rejected', 'started'])
  state?: string;
}
export class FindingQuery extends PageQuery {
  @IsOptional() @IsIn(SEVERITIES)
  severity?: string;
  /** One status, or "to_do" for all that somebody still has to deal with. */
  @IsOptional() @IsIn(['to_do', ...STATUSES])
  status?: string;
  @IsOptional() @IsIn(['web', 'dependency', 'configuration', 'secret'])
  category?: string;
  @IsOptional() @IsUUID()
  scanId?: string;
}
export class FindingChange {
  @IsOptional() @IsIn(STATUSES)
  status?: string;
  @IsOptional() @IsString() @MaxLength(4000)
  note?: string;
  @IsOptional() @ValidateIf((c: FindingChange) => c.assignedTo !== null) @IsUUID()
  assignedTo?: string | null;
  @IsOptional() @IsDateString({ strict: true })
  acceptedUntil?: string;
}
export class PermitInput {
  @IsBoolean()
  active: boolean;
  @IsString() @Length(5, 500) @Matches(/\S/, { message: 'Say who allowed these scans' })
  reason: string;
  @IsDateString({ strict: true })
  validUntil: string;
}
export class PolicyInput {
  @IsIn(['low', 'medium', 'high', 'critical'])
  failOn: string;
}

const SCAN = `SELECT s.id, s.number, s.kind, s.active, s.target, s.state, s.decision, s.summary, s.created_at AS "createdAt", s.job_id AS "jobId", j.number AS "jobNumber", j.status, j.error, j.finished_at AS "finishedAt",
  r.display_name AS "requestedBy", d.display_name AS "decidedBy" FROM security_scans s LEFT JOIN automation_jobs j ON j.id = s.job_id LEFT JOIN users r ON r.id = s.requested_by LEFT JOIN users d ON d.id = s.decided_by`;
const FINDING = `SELECT v.id, v.number, v.tool, v.category, v.rule, v.title, v.severity, v.confidence, v.location, v.target, v.status, v.accepted_until::text AS "acceptedUntil", v.assigned_to AS "assignedTo", u.display_name AS "assignee",
  v.first_seen_at AS "firstSeenAt", v.last_seen_at AS "lastSeenAt", v.last_scan_id AS "lastScanId",
  EXISTS (SELECT 1 FROM security_scans n JOIN security_scans l ON l.id = v.last_scan_id WHERE n.project_id = v.project_id AND n.number > l.number AND n.kind = l.kind AND n.summary IS NOT NULL AND n.settings->>'scope' = v.scope) AS "missing"
  FROM vulnerabilities v LEFT JOIN users u ON u.id = v.assigned_to`;
export interface ScanView {
  id: string; number: number; kind: string; active: boolean; target: string; state: string; decision: string; summary: Record<string, unknown> | null; createdAt: Date; jobId: string | null; jobNumber: number | null; status: string | null; error: string | null;
  finishedAt: Date | null; requestedBy: string | null; decidedBy: string | null;
}
export interface FindingView {
  id: string; number: number; tool: string; category: string; rule: string; title: string; severity: string; confidence: string; location: string; target: string; status: string; acceptedUntil: string | null; assignedTo: string | null; assignee: string | null;
  firstSeenAt: Date; lastSeenAt: Date; lastScanId: string; missing: boolean;
}

/** Security scans of permitted targets, what they found, and the software in repositories and images. */
@ApiTags('Security') @ApiBearerAuth()
@Controller('projects/:projectId/security')
export class SecurityController {
  constructor(private readonly scope: ProjectScope, private readonly scans: ScanStarter, private readonly jobs: JobStarter) {}

  @Get('overview') @RequirePermission('security.view')
  overview(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => ({
      open: (await tx.query<{ severity: string; n: number }>(`SELECT severity, count(*)::int AS n FROM vulnerabilities WHERE project_id = $1 AND status IN ${OPEN} GROUP BY severity`, [projectId])).rows,
      toVerify: (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM vulnerabilities WHERE project_id = $1 AND status = 'resolved'`, [projectId])).rows[0]!.n,
      requested: (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM security_scans WHERE project_id = $1 AND state = 'requested'`, [projectId])).rows[0]!.n,
      scanned: (await tx.query<{ yes: boolean }>('SELECT EXISTS (SELECT 1 FROM security_scans WHERE project_id = $1 AND summary IS NOT NULL) AS yes', [projectId])).rows[0]!.yes,
      failOn: (await tx.query<{ f: string }>(`SELECT coalesce((SELECT fail_on FROM security_policies WHERE project_id = $1), 'high') AS f`, [projectId])).rows[0]!.f,
      permits: (await tx.query<{ environmentId: string; name: string; kind: string; baseUrl: string; active: boolean | null; reason: string | null; validUntil: string | null; valid: boolean; permittedBy: string | null }>(
        `SELECT e.id AS "environmentId", e.name, e.kind, e.base_url AS "baseUrl", p.active, p.reason, p.valid_until::text AS "validUntil", coalesce(p.valid_until >= current_date AND p.base_url = e.base_url, false) AS valid, u.display_name AS "permittedBy"
         FROM environments e LEFT JOIN security_permits p ON p.environment_id = e.id LEFT JOIN users u ON u.id = p.permitted_by WHERE e.project_id = $1 ORDER BY lower(e.name)`, [projectId])).rows,
      worker: (await tx.query('SELECT capabilities FROM automation_workers WHERE kind = $1 AND last_seen_at > now() - interval \'1 minute\' LIMIT 1', ['security'])).rows[0]?.capabilities as Record<string, unknown> | undefined ?? null,
    }));
  }

  @Put('policy') @HttpCode(204) @RequirePermission('security.approve')
  policy(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: PolicyInput): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      await tx.query('INSERT INTO security_policies (project_id, fail_on, updated_by) VALUES ($1, $2, $3) ON CONFLICT (project_id) DO UPDATE SET fail_on = excluded.fail_on, updated_by = excluded.updated_by', [projectId, body.failOn, req.actor.id]);
      await log('security_policy.updated', projectId, { failOn: body.failOn });
    });
  }

  @Put('permits/:environmentId') @HttpCode(204) @RequirePermission('security.approve')
  permit(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('environmentId', ParseUUIDPipe) environmentId: string, @Body() body: PermitInput): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const e = found((await tx.query<{ name: string; kind: string; base_url: string }>('SELECT name, kind, base_url FROM environments WHERE project_id = $1 AND id = $2', [projectId, environmentId])).rows[0], 'Environment');
      if (body.active && e.kind === 'production') throw new BadRequestException('Scans that attack are never run against production. Permit only scans that look at pages.');
      const { rows: [ok] } = await tx.query<{ ok: boolean }>(`SELECT $1::date BETWEEN current_date AND current_date + 366 AS ok`, [body.validUntil]);
      if (!ok!.ok) throw new BadRequestException('The permit must end between today and one year from now.');
      await tx.query(
        `INSERT INTO security_permits (environment_id, project_id, base_url, active, reason, valid_until, permitted_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (environment_id) DO UPDATE SET base_url = excluded.base_url, active = excluded.active, reason = excluded.reason, valid_until = excluded.valid_until, permitted_by = excluded.permitted_by, permitted_at = now()`,
        [environmentId, projectId, e.base_url, body.active, body.reason.trim(), body.validUntil, req.actor.id]);
      await log('security_permit.given', environmentId, { environment: e.name, baseUrl: e.base_url, active: body.active, validUntil: body.validUntil, reason: body.reason });
    });
  }
  @Delete('permits/:environmentId') @HttpCode(204) @RequirePermission('security.approve')
  withdraw(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('environmentId', ParseUUIDPipe) environmentId: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      found((await tx.query('DELETE FROM security_permits WHERE project_id = $1 AND environment_id = $2 RETURNING 1', [projectId, environmentId])).rows[0], 'Permit');
      await log('security_permit.withdrawn', environmentId);
    });
  }

  @Get('scans') @RequirePermission('security.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: ScanQuery): Promise<Page<ScanView>> {
    return this.scope.read(req, projectId, (tx) => paginate<ScanView>(tx, `${SCAN} WHERE s.project_id = $1 AND ($2::text IS NULL OR s.kind = $2) AND ($3::text IS NULL OR s.state = $3) AND ($4::text IS NULL OR s.target ILIKE $4)`,
      [projectId, q.kind ?? null, q.state ?? null, likePattern(q.search)], 'number DESC', q));
  }

  /** Starts a scan. `jobId` is null when it waits for the approval of an Admin Tester. */
  @Post('scans') @RequirePermission('security.scan')
  async start(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: ScanInput): Promise<{ id: string; jobId: string | null }> {
    const { exclude, minutes, openApiPath, header } = body;
    const { id, job } = await this.scope.write(req, projectId, (tx, log) => this.scans.start(tx, log, req, projectId,
      { ...body, options: { ...(exclude?.length && { exclude }), ...(minutes && { minutes }), ...(openApiPath && body.kind === 'api' && { openApiPath }), ...(header && { header: { ...header } }) } }, { confirmActive: body.confirmActive, origin: body.origin }));
    if (job) await this.jobs.dispatch(job);
    return { id, jobId: job?.id ?? null };
  }

  @Get('scans/:id') @RequirePermission('security.view')
  scan(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const scan = found((await tx.query<ScanView>(`${SCAN} WHERE s.project_id = $1 AND s.id = $2`, [projectId, id])).rows[0], 'Scan');
      const { settings } = (await tx.query<{ settings: ScanSettings }>('SELECT settings FROM security_scans WHERE id = $1', [id])).rows[0]!;
      return { ...scan, settings };
    });
  }

  @Post('scans/:id/decision') @HttpCode(200) @RequirePermission('security.approve')
  async decide(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: Decision): Promise<{ jobId: string | null }> {
    const job = await this.scope.write(req, projectId, async (tx, log) => {
      if (body.approve) return this.scans.approve(tx, log, req, projectId, id, body.note?.trim() ?? '');
      if (!body.note?.trim()) throw new BadRequestException('Say why the scan is rejected.');
      const { rowCount } = await tx.query(`UPDATE security_scans SET state = 'rejected', decided_by = $3, decision = $4 WHERE project_id = $1 AND id = $2 AND state = 'requested'`, [projectId, id, req.actor.id, body.note.trim()]);
      if (!rowCount) throw new ConflictException('This request has been decided already.');
      await log('security_scan.rejected', id, { note: body.note });
      return null;
    });
    if (job) await this.jobs.dispatch(job);
    return { jobId: job?.id ?? null };
  }

  @Get('findings') @RequirePermission('security.view')
  findings(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: FindingQuery): Promise<Page<FindingView>> {
    return this.scope.read(req, projectId, (tx) => paginate<FindingView>(tx,
      `${FINDING} WHERE v.project_id = $1 AND ($2::text IS NULL OR v.severity = $2) AND ($3::text IS NULL OR CASE WHEN $3 = 'to_do' THEN v.status IN ${OPEN} ELSE v.status = $3 END) AND ($4::text IS NULL OR v.category = $4)
         AND ($5::uuid IS NULL OR v.last_scan_id = $5) AND ($6::text IS NULL OR v.title ILIKE $6 OR v.location ILIKE $6 OR v.rule ILIKE $6 OR 'VUL-' || v.number ILIKE $6)`,
      [projectId, q.severity ?? null, q.status ?? null, q.category ?? null, q.scanId ?? null, likePattern(q.search)], `array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], severity), number DESC`, q));
  }

  @Get('findings/:id') @RequirePermission('security.view')
  finding(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const view = found((await tx.query<FindingView>(`${FINDING} WHERE v.project_id = $1 AND v.id = $2`, [projectId, id])).rows[0], 'Finding');
      const { rows: [more] } = await tx.query<{ description: string; solution: string; details: Record<string, unknown>; lastScan: number; lastScanKind: string }>(
        'SELECT v.description, v.solution, v.details, s.number AS "lastScan", s.kind AS "lastScanKind" FROM vulnerabilities v JOIN security_scans s ON s.id = v.last_scan_id WHERE v.id = $1', [id]);
      const { rows: events } = await tx.query<{ at: Date; by: string | null; scan: number | null; scanId: string | null; status: string; note: string }>(
        `SELECT e.at, u.display_name AS by, s.number AS scan, s.id AS "scanId", e.status, e.note FROM vulnerability_events e LEFT JOIN users u ON u.id = e.actor_id LEFT JOIN security_scans s ON s.id = e.scan_id WHERE e.vulnerability_id = $1 ORDER BY e.id`, [id]);
      return { ...view, ...more!, events, next: NEXT[view.status]!.filter((s) => s !== 'accepted' || req.actor.permissions.includes('security.approve')) };
    });
  }

  @Patch('findings/:id') @HttpCode(204) @RequirePermission('security.scan')
  change(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: FindingChange): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const v = found((await tx.query<{ status: string; assigned_to: string | null }>('SELECT status, assigned_to FROM vulnerabilities WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Finding');
      const note = body.note?.trim() ?? '';
      const status = body.status ?? v.status;
      if (status !== v.status) {
        if (!NEXT[v.status]!.includes(status)) throw new BadRequestException(status === 'verified' ? 'Only a new scan can verify that a finding is gone.' : `A finding cannot change from ${v.status.replace('_', ' ')} to ${status.replace('_', ' ')}.`);
        if (['accepted', 'false_positive', 'resolved'].includes(status) && !note) throw new BadRequestException(status === 'resolved' ? 'Say what was done.' : 'Say why.');
        if (status === 'accepted') {
          if (!req.actor.permissions.includes('security.approve')) throw new ForbiddenException('Only an Admin Tester accepts a risk.');
          const { rows: [ok] } = await tx.query<{ ok: boolean }>('SELECT $1::date BETWEEN current_date AND current_date + 366 AS ok', [body.acceptedUntil ?? null]);
          if (!ok!.ok) throw new BadRequestException('A risk is accepted until a day within one year. After that it is open again.');
        }
      } else if (body.assignedTo === undefined && !note) throw new BadRequestException('Nothing to change.');
      if (body.assignedTo !== undefined) await requireAssignee(tx, projectId, body.assignedTo);
      await tx.query(
        `UPDATE vulnerabilities SET status = $2, accepted_until = CASE WHEN $2 <> 'accepted' THEN NULL WHEN $2 = status THEN accepted_until ELSE $3::date END, verified_by = CASE WHEN $2 = 'verified' THEN verified_by END, assigned_to = CASE WHEN $4 THEN $5::uuid ELSE assigned_to END WHERE id = $1`,
        [id, status, body.acceptedUntil ?? null, body.assignedTo !== undefined, body.assignedTo ?? null]);
      if (status !== v.status || note) await tx.query('INSERT INTO vulnerability_events (vulnerability_id, project_id, actor_id, status, note) VALUES ($1, $2, $3, $4, $5)', [id, projectId, req.actor.id, status, note]);
      await log('vulnerability.updated', id, { from: v.status, to: status, ...(body.assignedTo !== undefined && { assignedTo: body.assignedTo }), ...(body.acceptedUntil && { acceptedUntil: body.acceptedUntil }) });
    });
  }

  /** Scans the same target in the same way again. That is what verifies a repair. */
  @Post('findings/:id/retest') @RequirePermission('security.scan')
  async retest(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: Retest): Promise<{ id: string; jobId: string | null }> {
    const { id: scanId, job } = await this.scope.write(req, projectId, async (tx, log) => {
      const last = found((await tx.query<{ kind: ScanKind; environment_id: string | null; repository_id: string | null; settings: ScanSettings }>(
        'SELECT s.kind, s.environment_id, s.repository_id, s.settings FROM vulnerabilities v JOIN security_scans s ON s.id = v.last_scan_id WHERE v.project_id = $1 AND v.id = $2', [projectId, id])).rows[0], 'Finding');
      if (last.kind !== 'image' && !last.environment_id && !last.repository_id) throw new ConflictException('The environment or repository of this finding does not exist any more.');
      const { exclude, minutes, openApiPath, header, image } = last.settings;
      return this.scans.start(tx, log, req, projectId, { kind: last.kind, environmentId: last.environment_id ?? undefined, repositoryId: last.repository_id ?? undefined, image, confirmProduction: body.confirmProduction,
        options: { ...(exclude && { exclude }), ...(minutes && { minutes }), ...(openApiPath && { openApiPath }), ...(header && { header }) } }, { confirmActive: body.confirmActive, kind: 'retest' });
    });
    if (job) await this.jobs.dispatch(job);
    return { id: scanId, jobId: job?.id ?? null };
  }

  /** The software in the newest scan of each repository and image, those with open weaknesses first. */
  @Get('components') @RequirePermission('security.view')
  components(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: PageQuery): Promise<Page<{ id: number; name: string; version: string; kind: string; licences: string[]; target: string; weaknesses: number; worst: string | null }>> {
    return this.scope.read(req, projectId, (tx) => paginate(tx,
      `SELECT c.id::float8 AS id, c.name, c.version, c.kind, c.licences, s.target, coalesce(w.n, 0) AS weaknesses, w.worst FROM security_components c JOIN security_scans s ON s.id = c.scan_id
       LEFT JOIN LATERAL (SELECT count(*)::int AS n, (array_agg(v.severity ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], v.severity)))[1] AS worst FROM vulnerabilities v
         WHERE v.project_id = c.project_id AND v.scope = c.scope AND v.status IN ${OPEN} AND v.details->>'purl' = c.purl) w ON true
       WHERE c.project_id = $1 AND ($2::text IS NULL OR c.name ILIKE $2 OR array_to_string(c.licences, ' ') ILIKE $2)`, [projectId, likePattern(q.search)],
      `array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], worst) NULLS LAST, weaknesses DESC, lower(name), id`, q));
  }
}
