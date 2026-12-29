import type { Tx } from '../db/db.service.js';
import type { Change } from './hosts.js';

export interface Area { pattern: string; tag: string }
export interface Impact {
  /** Records of TestiQ that the message names, such as REQ-12. */
  references: { kind: 'requirement' | 'test_case' | 'defect'; id: string; number: number; title: string }[];
  scripts: { id: string; path: string; engine: string; status: string; reasons: string[] }[];
  collections: { id: string; name: string; kind: string; reasons: string[] }[];
  /** Changed files that no area covers, so nothing is known about their tests. */
  uncovered: number;
}

/** `*` stands for any part of a name, `**` for any folders. A pattern without either also covers everything below it. */
export function matches(pattern: string, path: string): boolean {
  const clean = pattern.replace(/^\/+|\/+$/g, '');
  if (!clean.includes('*')) return path === clean || path.startsWith(`${clean}/`);
  const expression = clean.split(/(\*\*\/|\*\*|\*)/).map((p) => p === '**/' ? '(?:[^/]+/)*' : p === '**' ? '.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${expression}$`).test(path);
}

/** REQ-12, TC-3 and DEF-7 in a text, each once. */
export function referencesIn(text: string): { requirement: number[]; test_case: number[]; defect: number[] } {
  const all = (prefix: string) => [...new Set([...text.matchAll(new RegExp(`(?<![A-Za-z0-9-])${prefix}-(\\d{1,8})(?![0-9])`, 'gi'))].map((m) => Number(m[1])))].slice(0, 50);
  return { requirement: all('REQ'), test_case: all('TC'), defect: all('DEF') };
}

/** The tests that a change concerns. It only follows what people wrote down: areas, records named in the message, and links of test cases. */
export async function impactOf(tx: Tx, projectId: string, text: string, files: Change[], areas: Area[]): Promise<Impact> {
  const named = referencesIn(text);
  const { rows: references } = await tx.query<Impact['references'][number]>(
    `SELECT 'requirement' AS kind, id, number, title FROM requirements WHERE project_id = $1 AND number = ANY($2::int[])
     UNION ALL SELECT 'test_case', id, number, title FROM test_cases WHERE project_id = $1 AND number = ANY($3::int[])
     UNION ALL SELECT 'defect', id, number, title FROM defects WHERE project_id = $1 AND number = ANY($4::int[]) ORDER BY kind, number`, [projectId, named.requirement, named.test_case, named.defect]);
  const ids = (kind: string) => references.filter((r) => r.kind === kind).map((r) => r.id);
  // Which test cases, and through which record.
  const { rows: cases } = await tx.query<{ id: string; reason: string }>(
    `SELECT id, 'Named in the text as TC-' || number AS reason FROM test_cases WHERE id = ANY($1::uuid[])
     UNION SELECT l.test_case_id, 'Covers REQ-' || r.number FROM requirement_test_cases l JOIN requirements r ON r.id = l.requirement_id WHERE r.id = ANY($2::uuid[])
     UNION SELECT e.test_case_id, 'Found DEF-' || d.number FROM defect_links l JOIN defects d ON d.id = l.defect_id JOIN test_executions e ON e.id = l.execution_id WHERE d.id = ANY($3::uuid[]) AND e.test_case_id IS NOT NULL`,
    [ids('test_case'), ids('requirement'), ids('defect')]);

  const tags = new Map<string, string>();
  const covered = new Set<string>();
  for (const area of areas) for (const file of files) if (matches(area.pattern, file.path)) { covered.add(file.path); if (!tags.has(area.tag)) tags.set(area.tag, `Tag ${area.tag}, because ${file.path} changed`); }

  const reasonsFor = (testCaseId: string | null) => cases.filter((c) => c.id === testCaseId).map((c) => c.reason);
  const { rows: scripts } = await tx.query<{ id: string; path: string; engine: string; status: string; tags: string[]; testCaseId: string | null }>(
    `SELECT id, path, engine, status, tags, test_case_id AS "testCaseId" FROM automation_files WHERE project_id = $1 AND is_test AND status <> 'archived' AND (tags && $2::text[] OR test_case_id = ANY($3::uuid[])) ORDER BY path LIMIT 500`,
    [projectId, [...tags.keys()], cases.map((c) => c.id)]);
  const { rows: collections } = await tx.query<{ id: string; name: string; kind: string; cases: string[] }>(
    `SELECT c.id, c.name, c.kind, array_agg(DISTINCT t.test_case_id::text) AS cases FROM service_collections c JOIN service_tests t ON t.collection_id = c.id
     WHERE c.project_id = $1 AND t.test_case_id = ANY($2::uuid[]) GROUP BY c.id ORDER BY lower(c.name)`, [projectId, cases.map((c) => c.id)]);
  return {
    references,
    scripts: scripts.map(({ tags: own, testCaseId, ...s }) => ({ ...s, reasons: [...new Set([...own.flatMap((t) => tags.get(t) ?? []), ...reasonsFor(testCaseId)])] })),
    collections: collections.map(({ cases: own, ...c }) => ({ ...c, reasons: [...new Set(own.flatMap(reasonsFor))] })),
    uncovered: files.filter((f) => !covered.has(f.path)).length,
  };
}
