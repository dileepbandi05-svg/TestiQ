import { Controller, Get, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../auth/auth.guard.js';
import type { AppRequest } from '../common/http.js';
import { Db } from '../db/db.service.js';
import { ProjectScope } from '../qa/project-scope.js';

/** The page of a job, as in app.job_page. */
const LINK = `app.job_page(j.project_id, j.type, j.id)`;
const TO_DO = `('open', 'confirmed', 'in_progress', 'reopened')`;
const OPEN = `status NOT IN ('closed', 'rejected')`;

@ApiTags('Command center') @ApiBearerAuth()
@Controller()
export class CommandCenterController {
  constructor(private readonly scope: ProjectScope, private readonly db: Db) {}

  /** One line for each project the person can open. */
  @Get('overview') @RequirePermission('project.view')
  overview(@Req() req: AppRequest) {
    return this.db.as(req.actor.id, async (tx) => (await tx.query<{ projectId: string; running: number; failedRuns: number; blockedPipelines: number; criticalDefects: number; criticalFindings: number }>(
      `SELECT p.id AS "projectId",
         (SELECT count(*)::int FROM automation_jobs j WHERE j.project_id = p.id AND j.finished_at IS NULL) AS running,
         (SELECT count(*)::int FROM automation_jobs j WHERE j.project_id = p.id AND j.status IN ('failed', 'error') AND j.finished_at > now() - interval '24 hours') AS "failedRuns",
         (SELECT count(*)::int FROM ci_cd_pipelines l WHERE l.project_id = p.id AND l.archived_at IS NULL
            AND (SELECT x.status FROM ci_cd_pipeline_runs x WHERE x.pipeline_id = l.id AND x.status IN ('passed', 'failed', 'error') ORDER BY x.number DESC LIMIT 1) IN ('failed', 'error')) AS "blockedPipelines",
         (SELECT count(*)::int FROM defects d WHERE d.project_id = p.id AND d.severity = 'critical' AND d.${OPEN}) AS "criticalDefects",
         (SELECT count(*)::int FROM vulnerabilities v WHERE v.project_id = p.id AND v.severity = 'critical' AND v.status IN ${TO_DO}) AS "criticalFindings"
       FROM projects p WHERE p.status = 'active'`)).rows);
  }

  /** What is going on in a project now. Row-level security leaves out what the person may not read. */
  @Get('projects/:projectId/command-center') @RequirePermission('project.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    const automation = req.actor.permissions.includes('automation.view');
    return this.scope.read(req, projectId, async (tx) => {
      const rows = async <T extends object>(sql: string, ...more: unknown[]): Promise<T[]> => (await tx.query<T>(sql, [projectId, ...more])).rows;
      const mine = {
        tests: await rows<{ id: string; number: number; title: string; kind: string }>('SELECT id, number, title, kind FROM test_executions WHERE project_id = $1 AND assigned_to = $2 AND finished_at IS NULL ORDER BY number LIMIT 6', req.actor.id),
        testsTotal: (await rows<{ n: number }>('SELECT count(*)::int AS n FROM test_executions WHERE project_id = $1 AND assigned_to = $2 AND finished_at IS NULL', req.actor.id))[0]!.n,
        defects: await rows<{ id: string; number: number; title: string; severity: string; status: string }>(
          `SELECT id, number, title, severity, status FROM defects WHERE project_id = $1 AND assigned_to = $2 AND ${OPEN} ORDER BY array_position(ARRAY['critical','high','medium','low'], severity::text), number LIMIT 6`, req.actor.id),
      };
      const defects = await rows<{ severity: string; open: number }>(`SELECT severity, count(*)::int AS open FROM defects WHERE project_id = $1 AND ${OPEN} GROUP BY severity`);
      if (!automation) return { automation: null, mine, defects };
      const { timezone } = (await rows<{ timezone: string }>('SELECT timezone FROM project_settings WHERE project_id = $1'))[0]!;
      // Automated results and manual runs of the last 14 days. A test in three browsers counts three times, as on the run page.
      const days = await rows<{ day: string; passed: number; failed: number }>(
        `WITH d AS (SELECT generate_series((now() AT TIME ZONE $2)::date - 13, (now() AT TIME ZONE $2)::date, interval '1 day')::date AS day),
           done AS (
             SELECT (j.finished_at AT TIME ZONE $2)::date AS day, r.status = 'passed' AS ok FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id
               WHERE j.project_id = $1 AND j.finished_at > now() - interval '15 days' AND j.status IN ('passed', 'failed') AND j.type <> 'security.run' AND r.status IN ('passed', 'failed', 'timed_out')
             UNION ALL SELECT (e.finished_at AT TIME ZONE $2)::date, e.status = 'passed' FROM test_executions e
               WHERE e.project_id = $1 AND e.finished_at > now() - interval '15 days' AND e.status IN ('passed', 'failed', 'retest_required') AND e.job_id IS NULL)
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE done.ok)::int AS passed, count(*) FILTER (WHERE NOT done.ok)::int AS failed
         FROM d LEFT JOIN done ON done.day = d.day GROUP BY d.day ORDER BY d.day`, timezone);
      const JOB = `SELECT j.id, j.number, j.title, j.type, j.status, j.error, ${LINK} AS link, u.display_name AS by, n.name AS environment, j.created_at AS "createdAt", j.started_at AS "startedAt", j.finished_at AS "finishedAt",
          (SELECT count(*)::int FROM automation_results r WHERE r.job_id = j.id AND r.status = 'passed') AS passed, (SELECT count(*)::int FROM automation_results r WHERE r.job_id = j.id AND r.status IN ('failed', 'timed_out', 'interrupted')) AS failed
        FROM automation_jobs j LEFT JOIN users u ON u.id = j.created_by LEFT JOIN environments n ON n.id = j.environment_id WHERE j.project_id = $1`;
      interface Run { id: string; number: number; title: string; type: string; status: string; error: string; link: string; by: string | null; environment: string | null; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; passed: number; failed: number }
      return {
        mine, defects,
        automation: {
          days,
          running: await rows<Run>(`${JOB} AND j.finished_at IS NULL ORDER BY j.number LIMIT 10`),
          failures: await rows<Run>(`${JOB} AND j.status IN ('failed', 'error') AND j.finished_at > now() - interval '14 days' ORDER BY j.finished_at DESC LIMIT 6`),
          pipelines: await rows<{ id: string; name: string; status: string | null; runId: string | null; finishedAt: Date | null }>(
            `SELECT l.id, l.name, x.status, x.id AS "runId", x.finished_at AS "finishedAt" FROM ci_cd_pipelines l
               LEFT JOIN LATERAL (SELECT id, status, finished_at FROM ci_cd_pipeline_runs WHERE pipeline_id = l.id AND status <> 'cancelled' ORDER BY number DESC LIMIT 1) x ON true
             WHERE l.project_id = $1 AND l.archived_at IS NULL ORDER BY (x.status IN ('failed', 'error')) DESC NULLS LAST, lower(l.name) LIMIT 100`),
          schedules: await rows<{ id: string; name: string; pipeline: string; nextRunAt: Date; lastProblem: string }>(
            `SELECT s.id, s.name, l.name AS pipeline, s.next_run_at AS "nextRunAt", s.last_problem AS "lastProblem" FROM schedules s JOIN ci_cd_pipelines l ON l.id = s.pipeline_id WHERE s.project_id = $1 AND s.enabled ORDER BY s.next_run_at LIMIT 5`),
          drafts: (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM automation_files WHERE project_id = $1 AND status = 'draft'`))[0]!.n,
          requirements: (await rows<{ total: number; covered: number }>(
            `SELECT count(*)::int AS total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM requirement_test_cases x JOIN test_cases c ON c.id = x.test_case_id AND c.status = 'approved' WHERE x.requirement_id = r.id))::int AS covered
             FROM requirements r WHERE r.project_id = $1 AND r.status <> 'obsolete'`))[0]!,
          security: {
            open: await rows<{ severity: string; n: number }>(`SELECT severity, count(*)::int AS n FROM vulnerabilities WHERE project_id = $1 AND status IN ${TO_DO} GROUP BY severity`),
            requested: (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM security_scans WHERE project_id = $1 AND state = 'requested'`))[0]!.n,
            failOn: (await rows<{ f: string }>(`SELECT coalesce((SELECT fail_on FROM security_policies WHERE project_id = $1), 'high') AS f`))[0]!.f,
            last: (await rows<{ id: string; number: number; status: string; finishedAt: Date }>(`SELECT s.id, s.number, j.status, j.finished_at AS "finishedAt" FROM security_scans s JOIN automation_jobs j ON j.id = s.job_id WHERE s.project_id = $1 AND s.summary IS NOT NULL ORDER BY j.finished_at DESC LIMIT 1`))[0] ?? null,
          },
          // The newest result of every automated test that exists and is approved, and approved test cases with their newest finished run.
          latest: (await rows<{ ran: number; failing: number; caseFailing: number; caseNotRun: number; cases: number }>(
            `WITH auto AS (SELECT DISTINCT ON (test, r.browser) r.status, CASE WHEN f.id IS NOT NULL THEN f.id || ' ' || r.title ELSE r.key END AS test
                 FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id AND j.type <> 'security.run' LEFT JOIN automation_files f ON f.id = r.file_id AND f.status = 'approved'
                 WHERE r.project_id = $1 AND j.status IN ('passed', 'failed') AND j.finished_at > now() - interval '30 days' AND r.status IN ('passed', 'failed', 'timed_out')
                   AND (f.id IS NOT NULL OR EXISTS (SELECT 1 FROM service_tests t WHERE t.project_id = $1 AND t.id::text = r.key))
                 ORDER BY test, r.browser, j.finished_at DESC)
             SELECT (SELECT count(*)::int FROM auto) AS ran, (SELECT count(*)::int FROM auto WHERE status <> 'passed') AS failing,
               count(*)::int AS cases, count(*) FILTER (WHERE c.last IN ('failed', 'retest_required', 'blocked'))::int AS "caseFailing", count(*) FILTER (WHERE c.last IS NULL)::int AS "caseNotRun"
             FROM (SELECT (SELECT e.status::text FROM test_executions e WHERE e.test_case_id = t.id AND e.finished_at IS NOT NULL ORDER BY e.finished_at DESC LIMIT 1) AS last FROM test_cases t WHERE t.project_id = $1 AND t.status = 'approved') c`))[0]!,
          workers: (await tx.query<{ kind: string; ready: number; busy: number }>(
            `SELECT w.kind, count(*)::int AS ready, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM automation_jobs j WHERE j.worker_id = w.id AND j.finished_at IS NULL))::int AS busy
             FROM automation_workers w WHERE w.last_seen_at > now() - interval '1 minute' GROUP BY w.kind ORDER BY w.kind`)).rows,
        },
      };
    });
  }
}
