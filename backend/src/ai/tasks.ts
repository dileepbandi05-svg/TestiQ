import { BadRequestException } from '@nestjs/common';
import { Db, type Tx } from '../db/db.service.js';
import { describe, inventory, roleOf } from '../framework/conventions.js';
import { frameworkOf, projectFiles } from '../framework/framework.controller.js';
import { describeEndpoint, endpointsFor } from '../api-framework/ai.js';
import type { Endpoint } from '../api-framework/openapi.js';
import { found } from '../qa/project-scope.js';
import { Knowledge, type Match } from './knowledge.js';
import type { StartAnalysis } from './ai.controller.js';

export interface Analysis {
  id: string; project_id: string; created_by: string; task: string; title: string; model: string; request: StartAnalysis;
  requirement_id: string | null; test_case_id: string | null; defect_id: string | null; vulnerability_id: string | null; job_id: string | null; result_id: string | null;
}
export interface Subject { title: string; requirement_id?: string; test_case_id?: string; defect_id?: string; vulnerability_id?: string; job_id?: string; result_id?: string }

/** Checks the request and names what it is about. */
export async function subjectOf(tx: Tx, projectId: string, r: StartAnalysis): Promise<Subject> {
  const need = <T>(value: T | undefined, name: string): T => { if (!value) throw new BadRequestException(`${name} is required for this task.`); return value; };
  switch (r.task) {
    case 'requirement_analysis': case 'test_generation': {
      const row = found((await tx.query<{ number: number; title: string }>('SELECT number, title FROM requirements WHERE project_id = $1 AND id = $2', [projectId, need(r.requirementId, 'requirementId')])).rows[0], 'Requirement');
      return { title: `${r.task === 'test_generation' ? 'Test cases for' : 'Review of'} REQ-${row.number} ${row.title}`.slice(0, 300), requirement_id: r.requirementId };
    }
    case 'failure_analysis': {
      const row = found((await tx.query<{ job_id: string; title: string; number: number; status: string }>(
        `SELECT r.job_id, r.title, r.status, j.number FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id WHERE r.project_id = $1 AND r.id = $2`, [projectId, need(r.resultId, 'resultId')])).rows[0], 'Test result');
      if (!['failed', 'timed_out', 'interrupted'].includes(row.status)) throw new BadRequestException('This test did not fail.');
      return { title: `Failure in JOB-${row.number}: ${row.title}`.slice(0, 300), job_id: row.job_id, result_id: r.resultId };
    }
    case 'defect_triage': {
      const row = found((await tx.query<{ number: number; title: string }>('SELECT number, title FROM defects WHERE project_id = $1 AND id = $2', [projectId, need(r.defectId, 'defectId')])).rows[0], 'Defect');
      return { title: `Review of DEF-${row.number} ${row.title}`.slice(0, 300), defect_id: r.defectId };
    }
    case 'security_finding': {
      const row = found((await tx.query<{ number: number; title: string }>('SELECT number, title FROM vulnerabilities WHERE project_id = $1 AND id = $2', [projectId, need(r.vulnerabilityId, 'vulnerabilityId')])).rows[0], 'Finding');
      return { title: `Explanation of VUL-${row.number} ${row.title}`.slice(0, 300), vulnerability_id: r.vulnerabilityId };
    }
    case 'script_generation': {
      if (!r.testCaseId) return { title: `Script: ${need(r.text, 'text or testCaseId')}`.slice(0, 300) };
      const row = found((await tx.query<{ number: number; title: string }>('SELECT number, title FROM test_cases WHERE project_id = $1 AND id = $2', [projectId, r.testCaseId])).rows[0], 'Test case');
      return { title: `Script for TC-${row.number} ${row.title}`.slice(0, 300), test_case_id: r.testCaseId };
    }
    case 'api_scenarios': {
      if (!(await tx.query('SELECT 1 FROM api_endpoints WHERE project_id = $1 LIMIT 1', [projectId])).rowCount) throw new BadRequestException('Import the OpenAPI document of the application first, on the page API Automation.');
      if (!r.requirementId) return { title: `API scenarios for ${need(r.text?.trim(), 'requirementId or text')}`.slice(0, 300) };
      const row = found((await tx.query<{ number: number; title: string }>('SELECT number, title FROM requirements WHERE project_id = $1 AND id = $2', [projectId, r.requirementId])).rows[0], 'Requirement');
      return { title: `API scenarios for REQ-${row.number} ${row.title}`.slice(0, 300), requirement_id: r.requirementId };
    }
    default: return { title: need(r.text?.trim(), 'text').slice(0, 300) };
  }
}

const clip = (text: string, length: number): string => text.length > length ? `${text.slice(0, length)}\n[cut]` : text;
/** One criterion per line, without the author's own numbers or bullets. */
export const criteriaOf = (text: string): string[] => text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean).slice(0, 30);

/** Builds what the engine gets for a task from the project's records, as the person who asked. Lengths keep a prompt inside the model's context. */
export class TaskInput {
  constructor(private readonly db: Db, private readonly knowledge: Knowledge) {}

  build(a: Analysis): Promise<object> {
    switch (a.task) {
      case 'requirement_analysis': case 'test_generation': return this.requirement(a);
      case 'failure_analysis': return this.failure(a);
      case 'defect_triage': return this.defect(a);
      case 'security_finding': return this.finding(a);
      case 'script_generation': return this.script(a);
      case 'assistant': return this.assistant(a);
      case 'api_scenarios': return this.apiScenarios(a);
      default: return this.command(a);
    }
  }

  /** What the project's framework offers, or nothing if it has none. */
  private async framework(tx: Tx, a: Analysis): Promise<{ framework: string; existingFiles: string[] }> {
    const f = await frameworkOf(tx, a.project_id);
    if (f.approach === 'plain') return { framework: '', existingFiles: [] };
    const files = await projectFiles(tx, a.project_id);
    return { framework: clip(describe(f, inventory(files)), 7000), existingFiles: files.map((x) => x.path) };
  }
  private read<T>(a: Analysis, work: (tx: Tx) => Promise<T>): Promise<T> { return this.db.as(a.created_by, work); }
  private similar(a: Analysis, text: string, type: Match['type'], limit: number, except?: string): Promise<Match[]> {
    return this.knowledge.search(a.created_by, a.project_id, text, [type], limit, { asDocument: true, except });
  }

  private async requirement(a: Analysis): Promise<object> {
    const r = await this.read(a, async (tx) => found((await tx.query<{ title: string; description: string; acceptance_criteria: string; cases: string[] }>(
      `SELECT title, description, acceptance_criteria, ARRAY(SELECT c.title FROM requirement_test_cases l JOIN test_cases c ON c.id = l.test_case_id WHERE l.requirement_id = r.id AND c.status <> 'archived' ORDER BY c.number) AS cases
       FROM requirements r WHERE id = $1`, [a.requirement_id])).rows[0], 'Requirement'));
    const requirement = { title: r.title, description: clip(r.description, 5000), criteria: criteriaOf(clip(r.acceptance_criteria, 5000)) };
    const text = `${r.title}\n${r.description}`;
    if (a.task === 'requirement_analysis') {
      const related = await this.similar(a, text, 'requirement', 3, a.requirement_id!);
      return { requirement, related: related.filter((m) => m.similarity > 0.6).map((m) => clip(m.content, 800)) };
    }
    const nearby = (await this.similar(a, text, 'test_case', 10)).filter((m) => m.similarity > 0.7).map((m) => m.title);
    return {
      requirement, existing: [...new Set([...r.cases, ...nearby])].slice(0, 40), count: a.request.count ?? 5,
      ...(a.request.techniques && { techniques: a.request.techniques }), instructions: a.request.text ?? '',
    };
  }

  private async apiRequirement(a: Analysis): Promise<{ title: string; description: string; criteria: string[] }> {
    if (!a.requirement_id) return { title: a.request.text!, description: '', criteria: [] };
    const r = await this.read(a, async (tx) => found((await tx.query<{ title: string; description: string; acceptance_criteria: string }>('SELECT title, description, acceptance_criteria FROM requirements WHERE id = $1', [a.requirement_id])).rows[0], 'Requirement'));
    return { title: r.title, description: clip(r.description, 4000), criteria: criteriaOf(clip(r.acceptance_criteria, 4000)) };
  }
  /** The endpoints that the model was shown, in the same order. */
  async apiEndpoints(a: Analysis): Promise<Endpoint[]> {
    const r = await this.apiRequirement(a);
    return this.read(a, (tx) => endpointsFor(tx, a.project_id, [r.title, r.description, ...r.criteria, a.request.text ?? ''].join(' ')));
  }
  private async apiScenarios(a: Analysis): Promise<object> {
    return { requirement: await this.apiRequirement(a), endpoints: (await this.apiEndpoints(a)).map(describeEndpoint), count: a.request.count ?? 6, instructions: a.requirement_id ? a.request.text ?? '' : '' };
  }

  private failure(a: Analysis): Promise<object> {
    return this.read(a, async (tx) => {
      const r = found((await tx.query<{ title: string; file_path: string; browser: string; error_message: string; error_stack: string; steps: { title: string; error?: string }[]; content: string | null }>(
        `SELECT r.title, r.file_path, r.browser, r.error_message, r.error_stack, r.steps, v.content FROM automation_results r JOIN automation_jobs j ON j.id = r.job_id
         LEFT JOIN jsonb_to_recordset(j.settings->'files') AS s(id uuid, path text, version int, "localChanges" boolean) ON s.path = r.file_path AND s."localChanges" IS NOT TRUE
         LEFT JOIN automation_file_versions v ON v.file_id = s.id AND v.version = s.version WHERE r.id = $1`, [a.result_id])).rows[0], 'Test result');
      const logs = (await tx.query<{ stream: string; message: string }>(
        `SELECT stream, message FROM (SELECT id, stream, message FROM execution_logs WHERE job_id = $1 AND stream IN ('console', 'network', 'stderr') ORDER BY execution_logs.id DESC LIMIT 25) l ORDER BY id`, [a.job_id])).rows;
      const history = (await tx.query<{ number: number; status: string }>(
        `SELECT j.number, h.status FROM automation_results h JOIN automation_jobs j ON j.id = h.job_id WHERE h.project_id = $1 AND h.file_path = $2 AND h.title = $3 AND h.browser = $4 AND h.job_id <> $5
         ORDER BY j.number DESC LIMIT 5`, [a.project_id, r.file_path, r.title, r.browser, a.job_id])).rows;
      const locators = (await tx.query<{ old_locator: string; new_locator: string }>('SELECT old_locator, new_locator FROM locator_recommendations WHERE result_id = $1 ORDER BY score DESC LIMIT 3', [a.result_id])).rows;
      // With page objects the reason is often in a file that the test uses, so its lines belong to the picture.
      const { rows: used } = await tx.query<{ path: string; content: string }>(
        `SELECT s.path, v.content FROM automation_jobs j, jsonb_to_recordset(j.settings->'files') AS s(id uuid, path text, version int, "localChanges" boolean)
           JOIN automation_file_versions v ON v.file_id = s.id AND v.version = s.version WHERE j.id = $1 AND s."localChanges" IS NOT TRUE AND s.path <> $2 AND s.path NOT LIKE 'framework/%' AND s.path NOT LIKE '%/framework/%' AND s.path ~ '\\.(ts|java)$'`, [a.job_id, r.file_path]);
      // A Java stack names only the file, without its folder.
      const at = (path: string) => r.error_stack.replaceAll('\\', '/').indexOf(path.endsWith('.java') ? `(${path.split('/').at(-1)}:` : `/${path}:`);
      const shared = used.filter((f) => at(f.path) >= 0 && roleOf(f.path) !== 'test').sort((x, y) => at(x.path) - at(y.path)).slice(0, 2);
      return {
        title: `${r.file_path}: ${r.title}`, browser: r.browser, error: clip(r.error_message, 3000), steps: r.steps.slice(-15).map((s) => clip(s.title + (s.error ? ' (failed)' : ''), 200)),
        script: [...(r.content ? [around(r.content, r.error_stack, r.file_path)] : []), ...shared.map((f) => `${f.path}, used by the test:\n${clip(around(f.content, r.error_stack, f.path), 2000)}`)].join('\n\n'),
        logs: [...logs.map((l) => `[${l.stream}] ${clip(l.message, 300)}`), ...locators.map((l) => `[page] ${l.old_locator} was not found. A similar element exists: ${l.new_locator}`)],
        history: history.map((h) => `JOB-${h.number}: ${h.status}`).join('\n'),
      };
    });
  }

  private finding(a: Analysis): Promise<object> {
    return this.read(a, async (tx) => {
      const v = found((await tx.query<{ title: string; category: string; severity: string; description: string; solution: string; location: string; tool: string; details: { places?: { method: string; url: string; param: string; evidence: string }[]; cwe?: string[]; package?: string; installed?: string; fixed?: string } }>(
        'SELECT title, category, severity, description, solution, location, tool, details FROM vulnerabilities WHERE id = $1', [a.vulnerability_id])).rows[0], 'Finding');
      const d = v.details;
      return {
        title: v.title, category: v.category, severity: v.severity, tool: v.tool, description: clip(v.description, 3000), advice: clip(v.solution, 1500), location: v.location,
        facts: [...(d.package ? [`Installed: ${d.package} ${d.installed}. Repaired in: ${d.fixed || 'no version yet'}`] : []), ...(d.cwe ?? []), ...(d.places ?? []).slice(0, 5).map((p) => clip(`${p.method} ${p.url}${p.param ? ` parameter ${p.param}` : ''}${p.evidence ? ` answered ${p.evidence}` : ''}`, 500))],
      };
    });
  }

  private async defect(a: Analysis): Promise<object> {
    const d = await this.read(a, async (tx) => found((await tx.query<Record<string, string>>(
      'SELECT title, description, steps_to_reproduce, expected_result, actual_result, console_log, stack_trace FROM defects WHERE id = $1', [a.defect_id])).rows[0], 'Defect'));
    const candidates = await this.candidates(a);
    return {
      defect: Object.entries(d).filter(([, v]) => v).map(([k, v]) => `${k.replaceAll('_', ' ')}: ${clip(v, 1500)}`).join('\n'),
      candidates: candidates.map((m) => clip(m.content, 800)),
    };
  }
  /** The defects most like this one. The engine answers with their positions, so the order must be the same every time. */
  async candidates(a: Analysis): Promise<Match[]> {
    const { title, text } = await this.read(a, async (tx) => (await tx.query<{ title: string; text: string }>(`SELECT title, content AS text FROM ai_knowledge WHERE entity_type = 'defect' AND entity_id = $1`, [a.defect_id])).rows[0] ?? { title: '', text: '' });
    return text || title ? (await this.similar(a, text, 'defect', 5, a.defect_id!)).filter((m) => m.similarity > 0.6) : [];
  }

  private async script(a: Analysis): Promise<object> {
    const testCase = a.test_case_id ? await this.read(a, async (tx) => found((await tx.query<{ title: string; text: string }>(
      `SELECT c.title, concat_ws(E'\n', 'Title: ' || c.title, 'Preconditions: ' || nullif(c.preconditions, ''), 'Test data: ' || nullif(c.test_data, ''),
         (SELECT string_agg(s.position || '. ' || s.action || ' Expected: ' || s.expected_result, E'\n' ORDER BY s.position) FROM test_steps s WHERE s.test_case_id = c.id)) AS text
       FROM test_cases c WHERE c.id = $1`, [a.test_case_id])).rows[0], 'Test case')) : undefined;
    const goal = a.request.text?.trim() || `Automate the test case "${testCase!.title}"`;
    const search = `${goal}\n${testCase?.text ?? ''}`;
    const near = (await this.similar(a, search, 'page', 3)).map((m) => m.id);
    const example = (await this.similar(a, search, 'script', 1)).find((m) => m.similarity > 0.6);
    return this.read(a, async (tx) => ({
      ...await this.framework(tx, a), goal, testCase: clip(testCase?.text ?? '', 4000),
      pages: (await tx.query<{ route: string; title: string; elements: string[] }>(
        `SELECT p.route, p.title, ARRAY(SELECT c.kind || ' "' || left(c.name, 80) || '": ' || left(c.locator, 200) FROM application_components c WHERE c.page_id = p.id AND c.locator <> '' ORDER BY c.id LIMIT 25) AS elements
         FROM application_pages p WHERE p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`, [near])).rows,
      example: example ? clip((await tx.query<{ content: string }>(`SELECT content FROM automation_files WHERE id = $1 AND status = 'approved'`, [example.id])).rows[0]?.content ?? '', 2500) : '',
    }));
  }

  private async assistant(a: Analysis): Promise<object> {
    const text = a.request.text!;
    const matches = await this.knowledge.search(a.created_by, a.project_id, text, ['requirement', 'test_case', 'page', 'defect'], 4);
    const { framework } = await this.read(a, (tx) => this.framework(tx, a));
    return { framework, instruction: text, code: a.request.code ?? '', path: a.request.path ?? '', context: matches.filter((m) => m.similarity > 0.6).map((m) => `${m.label} ${clip(m.content, 600)}`) };
  }

  private command(a: Analysis): Promise<object> {
    return this.read(a, async (tx) => ({
      text: a.request.text, tags: (await tx.query<{ tag: string }>(`SELECT DISTINCT unnest(tags) AS tag FROM automation_files WHERE project_id = $1 AND status = 'approved' ORDER BY tag LIMIT 40`, [a.project_id])).rows.map((r) => r.tag),
    }));
  }

  /** Which approved tests a sentence such as "run smoke tests for login" means. Nothing starts: a person confirms the list. */
  async proposal(a: Analysis, command: { kind: string; topics: string[] }): Promise<object> {
    const tests = await this.read(a, async (tx) => (await tx.query<{ id: string; path: string; tags: string[]; title: string | null }>(
      `SELECT f.id, f.path, f.tags, c.title FROM automation_files f LEFT JOIN test_cases c ON c.id = f.test_case_id WHERE f.project_id = $1 AND f.is_test AND f.engine = 'playwright' AND f.status = 'approved' ORDER BY f.path`, [a.project_id])).rows);
    const kind = command.kind === 'any' ? null : command.kind;
    const ofKind = kind ? tests.filter((t) => t.tags.includes(kind)) : tests;
    if (!command.topics.length) return { tests: ofKind.map((t) => ({ id: t.id, path: t.path, reason: kind ? `Tagged ${kind}` : 'Approved test' })), withoutTests: [] };
    const chosen = new Map<string, { id: string; path: string; reason: string }>();
    const withoutTests: string[] = [];
    for (const topic of command.topics) {
      const words = topic.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/(?<=...)(?:s|ment|ing)$/, ''));
      const byWord = ofKind.filter((t) => { const text = `${t.path} ${t.tags.join(' ')} ${t.title ?? ''}`.toLowerCase(); return words.some((w) => text.includes(w)); });
      const hits = byWord.length ? byWord.map((t) => ({ t, reason: `Its name or tags mention ${topic}` }))
        : (await this.knowledge.search(a.created_by, a.project_id, topic, ['script'], 5)).filter((m) => m.similarity > 0.65)
          .flatMap((m) => { const t = ofKind.find((x) => x.id === m.id); return t ? [{ t, reason: `Similar in meaning to ${topic} (${Math.round(m.similarity * 100)}%)` }] : []; });
      if (!hits.length) withoutTests.push(topic);
      for (const { t, reason } of hits) if (!chosen.has(t.id)) chosen.set(t.id, { id: t.id, path: t.path, reason });
    }
    return { tests: [...chosen.values()], withoutTests };
  }
}

/** The lines around the place in the script the stack names, with their numbers. */
export function around(content: string, stack: string, path: string): string {
  const lines = content.split('\n');
  const name = path.split('/').at(-1)!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = Number(new RegExp(`${name}:(\\d+)`).exec(stack)?.[1] ?? 1);
  const from = Math.max(0, at - 16);
  return clip(lines.slice(from, at + 8).map((l, i) => `${from + i + 1}: ${l}`).join('\n'), 4000);
}
