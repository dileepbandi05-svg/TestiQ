import type { Tx } from '../db/db.service.js';
import type { Inventory } from './checks.js';

export interface EndpointView {
  id: string | null; method: string; path: string; name: string; area: string; secured: boolean | null;
  /** Where TestiQ knows it from: the document, the code of the tests, or only from requests that were sent. */
  source: 'openapi' | 'code' | 'calls'; documented: number[]; seen: { status: number; count: number }[]; tests: { id: string; path: string }[];
  calls: number; averageMs: number | null; p95Ms: number | null; lastStatus: number | null; lastAt: Date | null; changedAt: Date | null;
}
export interface Advice { kind: 'changed' | 'failing' | 'untested' | 'unseen'; text: string; endpoints: string[]; scriptIds: string[] }
interface Call { method: string; path: string; seen: { status: number; count: number }[]; calls: number; averageMs: number; p95Ms: number; lastStatus: number; lastAt: Date; files: { id: string; path: string }[] | null }

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (path: string): RegExp => new RegExp(`^${path.split(/\{[^{}]+\}/).map(escape).join('[^/]+')}$`);
const shape = (path: string): string => path.replace(/\{[^{}]+\}/g, '{}');

/** Every known endpoint with what was really asked and answered in the last 90 days. */
export async function endpointsOf(tx: Tx, projectId: string, inventory: Inventory): Promise<EndpointView[]> {
  const { rows: documented } = await tx.query<{ id: string; method: string; path: string; name: string; area: string; secured: boolean; statuses: number[]; changed_at: Date }>(
    'SELECT id, method, path, name, area, secured, statuses, changed_at FROM api_endpoints WHERE project_id = $1 ORDER BY area, path, method', [projectId]);
  const { rows: calls } = await tx.query<Call>(
    `WITH c AS (SELECT c.method, c.path, c.status, c.duration_ms, c.id, j.created_at, r.file_id FROM api_calls c JOIN automation_jobs j ON j.id = c.job_id JOIN automation_results r ON r.id = c.result_id
       WHERE c.project_id = $1 AND j.created_at > now() - interval '90 days')
     SELECT method, path, count(*)::int AS calls, round(avg(duration_ms))::int AS "averageMs", percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS "p95Ms",
       (array_agg(status ORDER BY c.id DESC))[1] AS "lastStatus", max(created_at) AS "lastAt",
       (SELECT jsonb_agg(jsonb_build_object('status', s.status, 'count', s.n) ORDER BY s.status) FROM (SELECT status, count(*)::int AS n FROM c x WHERE x.method = c.method AND x.path = c.path GROUP BY status) s) AS seen,
       (SELECT jsonb_agg(jsonb_build_object('id', f.id, 'path', f.path) ORDER BY f.path) FROM automation_files f WHERE f.id IN (SELECT x.file_id FROM c x WHERE x.method = c.method AND x.path = c.path) AND f.status <> 'archived') AS files
     FROM c GROUP BY method, path ORDER BY path, method LIMIT 5000`, [projectId]);
  const views: EndpointView[] = documented.map((d) => ({ ...empty(d.method, d.path, 'openapi'), id: d.id, name: d.name, area: d.area, secured: d.secured, documented: d.statuses, changedAt: d.changed_at }));
  const find = (method: string, path: string) => views.find((v) => v.method === method && v.path === path) ?? views.find((v) => v.method === method && shape(v.path) === shape(path))
    ?? views.filter((v) => v.method === method && pattern(v.path).test(path)).sort((a, b) => a.path.split('{').length - b.path.split('{').length)[0];
  for (const e of inventory.endpoints) if (!find(e.method, e.path)) views.push(empty(e.method, e.path, 'code'));
  for (const c of calls) {
    let v = find(c.method, c.path);
    if (!v) { v = empty(c.method, c.path, 'calls'); views.push(v); }
    for (const s of c.seen) { const same = v.seen.find((x) => x.status === s.status); if (same) same.count += s.count; else v.seen.push({ ...s }); }
    v.seen.sort((a, b) => a.status - b.status);
    v.averageMs = Math.round(((v.averageMs ?? 0) * v.calls + c.averageMs * c.calls) / (v.calls + c.calls));
    v.p95Ms = Math.max(v.p95Ms ?? 0, c.p95Ms);
    v.calls += c.calls;
    if (!v.lastAt || c.lastAt > v.lastAt) { v.lastAt = c.lastAt; v.lastStatus = c.lastStatus; }
    for (const f of c.files ?? []) if (!v.tests.some((t) => t.id === f.id)) v.tests.push(f);
  }
  return views;
}
const empty = (method: string, path: string, source: EndpointView['source']): EndpointView => ({
  id: null, method, path, name: `${method} ${path}`, area: path.split('/').find((p) => p && !/^(?:api|v\d+|\{.*\})$/i.test(p)) ?? 'api', secured: null, source, documented: [], seen: [], tests: [], calls: 0, averageMs: null, p95Ms: null, lastStatus: null, lastAt: null, changedAt: null,
});

export function coverageOf(endpoints: EndpointView[]): { endpoints: number; called: number; statuses: number; seenStatuses: number } {
  const known = endpoints.filter((e) => e.source !== 'calls');
  return {
    endpoints: known.length, called: known.filter((e) => e.calls).length,
    statuses: known.reduce((n, e) => n + e.documented.length, 0), seenStatuses: known.reduce((n, e) => n + e.documented.filter((s) => e.seen.some((x) => x.status === s)).length, 0),
  };
}

export interface FailingTest { resultId: string; jobId: string; jobNumber: number; fileId: string | null; filePath: string; title: string; message: string; at: Date; defects: { id: string; number: number; status: string }[] }
/** Tests whose last result is a failure. */
export async function failingTests(tx: Tx, projectId: string): Promise<FailingTest[]> {
  return (await tx.query<FailingTest>(
    `SELECT last.id AS "resultId", last.job_id AS "jobId", last.number AS "jobNumber", last.file_id AS "fileId", last.file_path AS "filePath", last.title, left(last.error_message, 500) AS message, last.created_at AS at,
       coalesce((SELECT jsonb_agg(DISTINCT jsonb_build_object('id', d.id, 'number', d.number, 'status', d.status)) FROM defects d LEFT JOIN automation_results found ON found.id = d.automation_result_id
         LEFT JOIN defect_links l ON l.defect_id = d.id LEFT JOIN test_executions e ON e.id = l.execution_id LEFT JOIN test_cases c ON c.id = e.test_case_id
         WHERE d.project_id = $1 AND d.status NOT IN ('closed', 'rejected') AND ((found.file_path, found.title) = (last.file_path, last.title) OR c.id = (SELECT f.test_case_id FROM automation_files f WHERE f.id = last.file_id) OR last.title ~ ('\\mTC-' || c.number || '\\M'))), '[]') AS defects
     FROM (SELECT DISTINCT ON (r.file_path, r.title) r.*, j.number, j.created_at FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id
       WHERE r.project_id = $1 AND j.type = 'java.run' AND r.status NOT IN ('running', 'skipped') AND j.created_at > now() - interval '90 days' ORDER BY r.file_path, r.title, j.number DESC) last
     WHERE last.status <> 'passed' ORDER BY last.number DESC, last.title LIMIT 100`, [projectId])).rows;
}

/** What is worth running or writing next, each with its reason. It follows from the records alone. */
export function adviceOf(endpoints: EndpointView[], failing: FailingTest[]): Advice[] {
  const label = (e: EndpointView) => `${e.method} ${e.path}`;
  const advice: Advice[] = [];
  const changed = endpoints.filter((e) => e.changedAt && e.lastAt && e.changedAt > e.lastAt && e.tests.length);
  if (changed.length) advice.push({ kind: 'changed', text: `${changed.length} endpoint${changed.length > 1 ? 's' : ''} changed in the OpenAPI document after the last run. Run the tests that use them.`, endpoints: changed.map(label), scriptIds: [...new Set(changed.flatMap((e) => e.tests.map((t) => t.id)))] });
  const files = [...new Set(failing.flatMap((f) => f.fileId ?? []))];
  if (files.length) advice.push({ kind: 'failing', text: `${failing.length} test${failing.length > 1 ? 's' : ''} failed at the last run. Run their classes again after the correction.`, endpoints: [], scriptIds: files });
  const untested = endpoints.filter((e) => e.source === 'openapi' && !e.calls);
  if (untested.length) advice.push({ kind: 'untested', text: `${untested.length} documented endpoint${untested.length > 1 ? 's were' : ' was'} never called by a test.`, endpoints: untested.map(label), scriptIds: [] });
  const unseen = endpoints.filter((e) => e.calls && e.documented.some((s) => s >= 400 && s < 500 && !e.seen.some((x) => x.status === s)));
  if (unseen.length) advice.push({ kind: 'unseen', text: `${unseen.length} endpoint${unseen.length > 1 ? 's have' : ' has'} documented errors that no test ever saw. Add negative tests.`, endpoints: unseen.map((e) => `${label(e)}: ${e.documented.filter((s) => s >= 400 && s < 500 && !e.seen.some((x) => x.status === s)).join(', ')}`), scriptIds: [] });
  return advice;
}
