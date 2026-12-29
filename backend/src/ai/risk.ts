import type { Tx } from '../db/db.service.js';

export interface RiskFactors {
  id: string; number: number; title: string; priority: string; automationStatus: string; lastStatus: string | null; lastRunAt: Date | null; daysSince: number | null;
  runs: number; failures: number; openSeverity: string | null; openDefects: number; changedRequirements: number[];
}
export interface RankedCase { id: string; number: number; title: string; priority: string; automationStatus: string; lastStatus: string | null; lastRunAt: Date | null; score: number; reasons: { points: number; text: string }[] }

const SEVERITY: Record<string, number> = { critical: 30, high: 20, medium: 10, low: 5 };
const PRIORITY: Record<string, number> = { critical: 25, high: 15, medium: 5, low: 0 };

/** Points per test case, from records only. No model is involved, so the same data always gives the same order. */
export function score(f: RiskFactors): RankedCase {
  const reasons: { points: number; text: string }[] = [];
  const add = (points: number, text: string) => { if (points > 0) reasons.push({ points: Math.round(points), text }); };
  if (f.lastStatus === 'failed') add(40, 'Failed in its last run');
  else if (f.lastStatus === 'retest_required') add(40, 'Waits for a retest');
  else if (f.lastStatus === 'blocked') add(25, 'Was blocked in its last run');
  if (!f.lastStatus) add(25, 'Never run');
  if (f.openDefects) add(SEVERITY[f.openSeverity!]!, `${f.openDefects} open defect${f.openDefects > 1 ? 's' : ''}, the worst is ${f.openSeverity}`);
  if (f.changedRequirements.length) add(25, `${f.changedRequirements.map((n) => `REQ-${n}`).join(', ')} changed after the last run`);
  if (f.runs > 1 && f.failures) add(20 * f.failures / f.runs, `Failed ${f.failures} of its last ${f.runs} runs`);
  add(PRIORITY[f.priority]!, `Priority ${f.priority}`);
  if (f.daysSince !== null && f.daysSince >= 7) add(Math.min(20, f.daysSince / 3), `Last run ${f.daysSince} days ago`);
  reasons.sort((a, b) => b.points - a.points);
  const { id, number, title, priority, automationStatus, lastStatus, lastRunAt } = f;
  return { id, number, title, priority, automationStatus, lastStatus, lastRunAt, score: reasons.reduce((sum, r) => sum + r.points, 0), reasons };
}

export async function rankCases(tx: Tx, projectId: string): Promise<RankedCase[]> {
  const { rows } = await tx.query<RiskFactors>(
    `WITH recent AS (
       SELECT e.*, row_number() OVER (PARTITION BY e.test_case_id ORDER BY e.finished_at DESC, e.number DESC) AS nth
       FROM test_executions e WHERE e.project_id = $1 AND e.finished_at IS NOT NULL AND e.status <> 'skipped')
     SELECT c.id, c.number, c.title, c.priority, c.automation_status AS "automationStatus", last.status AS "lastStatus", last.finished_at AS "lastRunAt",
       extract(day FROM now() - last.finished_at)::int AS "daysSince",
       coalesce(h.runs, 0)::int AS runs, coalesce(h.failures, 0)::int AS failures, d.severity AS "openSeverity", d.open AS "openDefects",
       ARRAY(SELECT DISTINCT r.number FROM requirement_test_cases l JOIN requirements r ON r.id = l.requirement_id
             JOIN requirement_versions v ON v.requirement_id = r.id AND v.version = r.version WHERE l.test_case_id = c.id AND v.version > 1 AND v.changed_at > last.finished_at ORDER BY r.number) AS "changedRequirements"
     FROM test_cases c
     LEFT JOIN recent last ON last.test_case_id = c.id AND last.nth = 1
     LEFT JOIN LATERAL (SELECT count(*) AS runs, count(*) FILTER (WHERE e.status IN ('failed', 'retest_required')) AS failures FROM recent e WHERE e.test_case_id = c.id AND e.nth <= 10) h ON true
     LEFT JOIN LATERAL (
       SELECT count(DISTINCT x.id)::int AS open, (array_agg(x.severity ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low'], x.severity::text)))[1] AS severity
       FROM test_executions e JOIN defect_links l ON l.execution_id = e.id JOIN defects x ON x.id = l.defect_id
       WHERE e.test_case_id = c.id AND x.status NOT IN ('closed', 'rejected')) d ON true
     WHERE c.project_id = $1 AND c.status = 'approved'`, [projectId]);
  return rows.map(score).sort((a, b) => b.score - a.score || a.number - b.number);
}
