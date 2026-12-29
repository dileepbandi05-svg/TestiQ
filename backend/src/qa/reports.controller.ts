import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsIn, IsOptional } from 'class-validator';
import type { Response } from 'express';
import { RequirePermission } from '../auth/auth.guard.js';
import type { AppRequest } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { ProjectScope, type Project } from './project-scope.js';
import { toPdf } from './pdf.js';
import { MIME, toCsv, toHtml, toXlsx, type Cell, type Report } from './tabular.js';

const RUN_REPORTS: Record<string, string | null> = { execution: null, smoke: 'smoke', sanity: 'sanity', regression: 'regression', functional: 'functional', negative: 'negative', release: 'release', retest: 'retest' };

export class ReportQuery {
  @IsIn(['json', 'html', 'csv', 'xlsx', 'pdf'])
  format: 'json' | 'html' | 'csv' | 'xlsx' | 'pdf';
  /** First day, in the project's time zone. */
  @IsOptional() @IsDateString({ strict: true })
  from?: string;
  /** Last day, included. */
  @IsOptional() @IsDateString({ strict: true })
  to?: string;
}

@ApiTags('Reports') @ApiBearerAuth()
@Controller('projects/:projectId/reports')
export class ReportsController {
  constructor(private readonly scope: ProjectScope) {}

  /** kind: execution, smoke, sanity, regression, functional, release, retest, defects, security or coverage. Contains only records the user can read. */
  @Get(':kind') @RequirePermission('report.view')
  async report(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('kind') kind: string, @Query() q: ReportQuery, @Res() res: Response): Promise<void> {
    if (!(kind in RUN_REPORTS) && !['defects', 'coverage', 'security'].includes(kind)) throw new BadRequestException('Unknown report.');
    const { report, key } = await this.scope.read(req, projectId, async (tx, project) => {
      const { rows } = await tx.query<{ timezone: string; now: string }>(
        `SELECT timezone, to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD HH24:MI') AS now FROM project_settings WHERE project_id = $1`, [projectId]);
      const { timezone, now } = rows[0]!;
      const body = kind === 'coverage' ? await this.coverage(tx, req, project)
        : kind === 'security' ? await this.security(tx, req, project, q, timezone)
        : kind === 'defects' ? await this.defects(tx, project, q, timezone)
        : await this.runs(tx, project, kind, q, timezone);
      const limited = !req.actor.permissions.includes('execution.manage') && kind in RUN_REPORTS ? ' Only tests assigned to you are included.' : '';
      return { key: project.key, report: { ...body, scope: body.scope + limited, project: `${project.name} (${project.key})`, generatedAt: `${now} ${timezone}`, generatedBy: req.actor.displayName } satisfies Report };
    });
    if (q.format === 'json') { res.json(report); return; }
    const table = [report.columns, ...report.rows];
    res.attachment(`${key}-${kind}-report.${q.format}`).type(MIME[q.format])
      .send(q.format === 'pdf' ? await toPdf(report) : q.format === 'html' ? toHtml(report) : q.format === 'csv' ? toCsv(table) : await toXlsx(table, report.title));
  }

  private async runs(tx: Tx, project: Project, kind: string, q: ReportQuery, tz: string) {
    const { rows } = await tx.query<{ number: number; case_no: number | null; title: string; kind: string; status: string; env: string | null; device: string; by: string | null; finished: string | null; minutes: number | null; defects: string | null }>(
      `SELECT e.number, c.number AS case_no, e.title, e.kind, e.status, n.name AS env, e.browser_device AS device, u.display_name AS by,
         to_char(e.finished_at AT TIME ZONE $4, 'YYYY-MM-DD HH24:MI') AS finished, round(extract(epoch FROM e.finished_at - e.started_at) / 60, 1)::float8 AS minutes,
         (SELECT string_agg('DEF-' || d.number, ', ' ORDER BY d.number) FROM defect_links l JOIN defects d ON d.id = l.defect_id WHERE l.execution_id = e.id) AS defects
       FROM test_executions e LEFT JOIN test_cases c ON c.id = e.test_case_id LEFT JOIN environments n ON n.id = e.environment_id LEFT JOIN users u ON u.id = e.executed_by
       WHERE e.project_id = $1 AND ($2::text IS NULL OR e.kind = $2) AND ${period('coalesce(e.finished_at, e.created_at)')} ORDER BY e.number`,
      [project.id, RUN_REPORTS[kind] ?? null, q.from ?? null, tz, q.to ?? null]);
    const count = (status: string) => rows.filter((r) => r.status === status).length;
    const finished = rows.length - count('not_run');
    return {
      title: `${kind[0]!.toUpperCase()}${kind.slice(1)} report`, scope: periodText(q, 'Runs finished, or created if not yet run'),
      summary: [
        { label: 'Test runs', value: rows.length }, { label: 'Passed', value: count('passed') }, { label: 'Failed', value: count('failed') },
        { label: 'Failed, retest required', value: count('retest_required') }, { label: 'Blocked', value: count('blocked') }, { label: 'Skipped', value: count('skipped') },
        { label: 'Not run', value: count('not_run') }, { label: 'Pass rate of finished runs', value: finished ? `${Math.round((count('passed') / finished) * 1000) / 10}%` : 'No finished runs' },
      ],
      columns: ['Run', 'Test case', 'Title', 'Kind', 'Result', 'Environment', 'Browser or device', 'Executed by', 'Finished', 'Minutes', 'Defects'],
      rows: rows.map((r): Cell[] => [`RUN-${r.number}`, r.case_no ? `TC-${r.case_no}` : null, r.title, label(r.kind), label(r.status), r.env, r.device, r.by, r.finished, r.minutes, r.defects]),
    };
  }

  private async defects(tx: Tx, project: Project, q: ReportQuery, tz: string) {
    const { rows } = await tx.query<{ number: number; title: string; severity: string; priority: string; status: string; env: string | null; reporter: string | null; assignee: string | null; created: string; resolution: string }>(
      `SELECT d.number, d.title, d.severity, d.priority, d.status, n.name AS env, r.display_name AS reporter, a.display_name AS assignee, to_char(d.created_at AT TIME ZONE $3, 'YYYY-MM-DD HH24:MI') AS created, d.resolution
       FROM defects d LEFT JOIN environments n ON n.id = d.environment_id LEFT JOIN users r ON r.id = d.reported_by LEFT JOIN users a ON a.id = d.assigned_to
       WHERE d.project_id = $1 AND ${period('d.created_at', 2, 3, 4)} ORDER BY d.number`, [project.id, q.from ?? null, tz, q.to ?? null]);
    const open = rows.filter((d) => !['closed', 'rejected'].includes(d.status));
    return {
      title: 'Defect report', scope: periodText(q, 'Defects reported'),
      summary: [{ label: 'Defects', value: rows.length }, { label: 'Open', value: open.length }, { label: 'Open and critical', value: open.filter((d) => d.severity === 'critical').length },
        { label: 'Closed', value: rows.filter((d) => d.status === 'closed').length }, { label: 'Rejected', value: rows.filter((d) => d.status === 'rejected').length }],
      columns: ['Defect', 'Title', 'Severity', 'Priority', 'Status', 'Environment', 'Reported by', 'Assigned to', 'Reported', 'Resolution'],
      rows: rows.map((d): Cell[] => [`DEF-${d.number}`, d.title, d.severity, d.priority, label(d.status), d.env, d.reporter, d.assignee, d.created, d.resolution]),
    };
  }

  private async security(tx: Tx, req: AppRequest, project: Project, q: ReportQuery, tz: string) {
    if (!req.actor.permissions.includes('security.view')) throw new BadRequestException('Your role cannot read security findings.');
    const { rows } = await tx.query<{ number: number; title: string; severity: string; category: string; status: string; location: string; target: string; tool: string; assignee: string | null; first: string; last: string; until: string | null; note: string | null }>(
      `SELECT v.number, v.title, v.severity, v.category, v.status, v.location, v.target, v.tool || ' ' || v.rule AS tool, a.display_name AS assignee, to_char(v.first_seen_at AT TIME ZONE $3, 'YYYY-MM-DD') AS first, to_char(v.last_seen_at AT TIME ZONE $3, 'YYYY-MM-DD') AS last,
         v.accepted_until::text AS until, (SELECT e.note FROM vulnerability_events e WHERE e.vulnerability_id = v.id AND e.actor_id IS NOT NULL AND e.note <> '' ORDER BY e.id DESC LIMIT 1) AS note
       FROM vulnerabilities v LEFT JOIN users a ON a.id = v.assigned_to WHERE v.project_id = $1 AND ${period('v.first_seen_at', 2, 3, 4)}
       ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], v.severity::text), v.number`, [project.id, q.from ?? null, tz, q.to ?? null]);
    const { rows: [scans] } = await tx.query<{ n: number; last: string | null }>(`SELECT count(*)::int AS n, to_char(max(j.finished_at) AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS last FROM security_scans s JOIN automation_jobs j ON j.id = s.job_id WHERE s.project_id = $1 AND s.summary IS NOT NULL`, [project.id, tz]);
    const open = rows.filter((v) => ['open', 'confirmed', 'in_progress', 'reopened'].includes(v.status));
    const count = (status: string) => rows.filter((v) => v.status === status).length;
    return {
      title: 'Security report', scope: `${periodText(q, 'Findings first seen')} Found by scanners, not by AI. No finding does not prove that a system is safe.`,
      summary: [{ label: 'Completed scans', value: scans!.n }, { label: 'Latest scan', value: scans!.last ?? 'None' }, { label: 'Findings to deal with', value: open.length }, ...['critical', 'high', 'medium', 'low', 'info'].map((s) => ({ label: `To deal with, ${s}`, value: open.filter((v) => v.severity === s).length })),
        { label: 'Resolved, not verified', value: count('resolved') }, { label: 'Verified as gone', value: count('verified') }, { label: 'Risk accepted', value: count('accepted') }, { label: 'False positives', value: count('false_positive') }],
      columns: ['Finding', 'Title', 'Severity', 'Kind', 'Status', 'Where', 'Target', 'Found by', 'Assigned to', 'First seen', 'Last seen', 'Accepted until', 'Latest note'],
      rows: rows.map((v): Cell[] => [`VUL-${v.number}`, v.title, label(v.severity), label(v.category), label(v.status), v.location, v.target, v.tool, v.assignee, v.first, v.last, v.until, v.note]),
    };
  }

  private async coverage(tx: Tx, req: AppRequest, project: Project) {
    if (!req.actor.permissions.includes('requirement.view')) throw new BadRequestException('Your role cannot read requirements.');
    const { rows } = await tx.query<{ number: number; title: string; priority: string; status: string; cases: number; passed: number; failed: number; not_run: number }>(
      `SELECT r.number, r.title, r.priority, r.status, count(l.last)::int AS cases, count(*) FILTER (WHERE l.last = 'passed')::int AS passed,
         count(*) FILTER (WHERE l.last IN ('failed', 'retest_required'))::int AS failed, count(*) FILTER (WHERE l.last = 'not_run')::int AS not_run
       FROM requirements r LEFT JOIN LATERAL (
         SELECT coalesce((SELECT e.status::text FROM test_executions e WHERE e.test_case_id = c.id AND e.finished_at IS NOT NULL ORDER BY e.finished_at DESC LIMIT 1), 'not_run') AS last
         FROM requirement_test_cases x JOIN test_cases c ON c.id = x.test_case_id AND c.status = 'approved' WHERE x.requirement_id = r.id) l ON true
       WHERE r.project_id = $1 AND r.status <> 'obsolete' GROUP BY r.id ORDER BY r.number`, [project.id]);
    const covered = rows.filter((r) => r.cases > 0).length;
    const verified = rows.filter((r) => r.cases > 0 && r.passed === r.cases).length;
    return {
      title: 'Requirement coverage report', scope: 'Requirements that are not obsolete, with their approved test cases and the latest finished result of each.',
      summary: [{ label: 'Requirements', value: rows.length }, { label: 'With approved test cases', value: covered }, { label: 'Without test cases', value: rows.length - covered },
        { label: 'All test cases passed', value: verified }, { label: 'Coverage', value: rows.length ? `${Math.round((covered / rows.length) * 1000) / 10}%` : 'No requirements' }],
      columns: ['Requirement', 'Title', 'Priority', 'Status', 'Test cases', 'Passed', 'Failed', 'Not run'],
      rows: rows.map((r): Cell[] => [`REQ-${r.number}`, r.title, r.priority, r.status, r.cases, r.passed, r.failed, r.not_run]),
    };
  }
}

const label = (status: string) => status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** Whole days in the project's time zone. */
const period = (column: string, from = 3, tz = 4, to = 5) =>
  `($${from}::date IS NULL OR ${column} >= $${from}::date::timestamp AT TIME ZONE $${tz}) AND ($${to}::date IS NULL OR ${column} < ($${to}::date + 1)::timestamp AT TIME ZONE $${tz})`;
const periodText = (q: ReportQuery, what: string) =>
  q.from || q.to ? `${what}${q.from ? ` from ${q.from}` : ''}${q.to ? ` until ${q.to}` : ''}.` : `${what}, all dates.`;
