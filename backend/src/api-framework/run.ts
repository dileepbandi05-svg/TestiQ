import { BadRequestException, ConflictException } from '@nestjs/common';
import type { RunFile } from '../automation/jobs.controller.js';
import type { Tx } from '../db/db.service.js';
import { JAVA } from './generate.js';
import { suiteXml, type ApiFramework } from './templates.js';

/** One test of a class, by the title that its results have. */
export interface OnlyTest { class: string; title: string }
export interface JavaSettings {
  /** The versions that run. Tests that are not part of the run are left out, so that an unfinished one cannot break the others. */
  files: RunFile[];
  /** Runs only the tests of this group. */
  suite: string | null;
  /** A suite that the project wrote itself, instead of one made for this run. */
  suiteFile: string | null;
  only?: OnlyTest[]; threads: number;
  /** Requests that change data are refused. Always true for production, unless someone allowed them for this run. */
  readOnly: boolean;
}
export interface JavaWanted { suite?: string | null; suiteFileId?: string; scriptIds?: string[]; tag?: string; only?: OnlyTest[] }
export const RUN_SUITE = 'api/suites/testiq-run.xml';

export async function apiFrameworkOf(tx: Tx, projectId: string): Promise<ApiFramework | undefined> {
  return (await tx.query<ApiFramework>('SELECT cucumber, threads FROM api_frameworks WHERE project_id = $1', [projectId])).rows[0];
}
export const classOf = (path: string): string => path.slice(JAVA.length).replace(/\.java$/, '').replaceAll('/', '.');
export const fileOf = (type: string): string => `${JAVA}${type.replaceAll('.', '/')}.java`;

/** Stored Java tests: those given, or the approved ones of a suite. */
export async function planJavaRun(tx: Tx, projectId: string, wanted: JavaWanted, readOnly: boolean): Promise<{ title: string; settings: JavaSettings }> {
  const framework = await apiFrameworkOf(tx, projectId);
  if (!framework) throw new ConflictException('This project has no API framework yet. Set it up on the page API Automation.');
  const { rows } = await tx.query<{ id: string; path: string; version: number; run: boolean; is_test: boolean }>(
    `SELECT id, path, version, is_test, is_test AND CASE WHEN $2::uuid[] IS NOT NULL THEN id = ANY($2) WHEN $4::text[] IS NOT NULL THEN path = ANY($4) ELSE status = 'approved' AND ($3::text IS NULL OR $3 = ANY(tags)) END AS run
     FROM automation_files WHERE project_id = $1 AND status <> 'archived' AND engine = 'java' ORDER BY path`,
    [projectId, wanted.scriptIds ?? null, wanted.tag ?? null, wanted.only ? wanted.only.map((o) => fileOf(o.class)) : null]);
  const suiteFile = wanted.suiteFileId ? rows.find((f) => f.id === wanted.suiteFileId && /^api\/suites\/.+\.xml$/.test(f.path)) : undefined;
  if (wanted.suiteFileId && !suiteFile) throw new BadRequestException('This suite does not exist any more.');
  const run = rows.filter((f) => f.run);
  if (wanted.scriptIds && run.length !== wanted.scriptIds.length) throw new BadRequestException('Some of these files are not Java tests of this project, or are archived.');
  if (!run.length) throw new BadRequestException(wanted.only ? 'These tests are archived, or exist only on the computer that ran them.' : 'This project has no approved Java tests yet. Approve them on the page API Automation.');
  const files = rows.filter((f) => f.run || !f.is_test).map(({ is_test: _, ...f }) => f);
  const title = wanted.only ? wanted.only.length === 1 ? wanted.only[0]!.title : `${wanted.only.length} chosen API tests` : suiteFile ? `API suite ${suiteFile.path.slice('api/suites/'.length, -4)}`
    : wanted.scriptIds ? run.length === 1 ? classOf(run[0]!.path).split('.').at(-1)! : `${run.length} API test classes` : `API suite ${wanted.suite ?? 'all'}${wanted.tag ? `, tag ${wanted.tag}` : ''}`;
  return { title: title.slice(0, 300), settings: { files, suite: suiteFile ? null : wanted.suite ?? null, suiteFile: suiteFile?.path ?? null, ...(wanted.only && { only: wanted.only }), threads: framework.threads, readOnly } };
}

/** The suite that the worker starts. */
export const runSuite = (s: JavaSettings): string => suiteXml(s.suite ?? 'run', s.threads, { group: s.suite, classes: s.files.filter((f) => f.run).map((f) => classOf(f.path)) });
