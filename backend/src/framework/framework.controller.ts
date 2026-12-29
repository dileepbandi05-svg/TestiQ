import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { createScript } from '../automation/scripts.controller.js';
import type { AppRequest } from '../common/http.js';
import type { Tx } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';
import { conventionProblems, inventory, type Problem, type SourceFile } from './conventions.js';
import { writePageObject, type MappedElement } from './page-object.js';
import { APPROACHES, type Framework, isManaged, NO_FRAMEWORK, templateFiles } from './templates.js';

export class SaveFramework implements Framework {
  /** plain: Playwright tests without a framework. hybrid: page objects, data files and keywords together. */
  @IsIn(APPROACHES)
  approach: string;
  /** Also tests written as Cucumber feature files. Playwright Test stays the runner. */
  @IsBoolean()
  bdd: boolean;
  /** Reports that every run on the server creates. */
  @IsArray() @ArrayUnique() @IsIn(['html', 'allure'], { each: true })
  reports: string[];
}
export class NewPageObject {
  @IsString() @Length(1, 60) @Matches(/^[A-Za-z]/, { message: 'The name must begin with a letter.' })
  name: string;
  /** A page of an application map, whose elements are taken over. */
  @IsOptional() @IsUUID()
  mapPageId?: string;
  /** Without a map: the path of the page. */
  @IsOptional() @IsString() @MaxLength(500) @Matches(/^\/(?!\/)\S*$/, { message: 'The path must begin with one slash and have no spaces.' })
  path?: string;
}
interface StoredFile extends SourceFile { id: string; status: string; source: string }

export async function frameworkOf(tx: Tx, projectId: string): Promise<Framework> {
  return (await tx.query<Framework>('SELECT approach, bdd, reports FROM automation_frameworks WHERE project_id = $1', [projectId])).rows[0] ?? NO_FRAMEWORK;
}
export async function projectFiles(tx: Tx, projectId: string): Promise<StoredFile[]> {
  return (await tx.query<StoredFile>(`SELECT id, path, content, status, source FROM automation_files WHERE project_id = $1 AND status <> 'archived' AND engine = 'playwright' ORDER BY path`, [projectId])).rows;
}

@ApiTags('Automation framework') @ApiBearerAuth()
@Controller('projects/:projectId/automation/framework')
export class FrameworkController {
  constructor(private readonly scope: ProjectScope) {}

  /** The choices of the project, what can be reused, and where scripts leave the conventions. */
  @Get() @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const framework = await frameworkOf(tx, projectId);
      if (framework.approach === 'plain') return { ...framework, outdated: false, parts: null, problems: [] };
      const files = await projectFiles(tx, projectId);
      const all = inventory(files);
      const id = new Map(files.map((f) => [f.path, f.id]));
      const outdated = [...templateFiles(framework)].some(([path, content]) => isManaged(path) && files.find((f) => f.path === path)?.content !== content);
      const problems: (Problem & { fileId: string })[] = files.flatMap((f) => conventionProblems(f, all).map((p) => ({ ...p, fileId: f.id }))).slice(0, 500);
      const { paths: _, ...parts } = all;
      return {
        ...framework, outdated, problems,
        parts: { ...parts, pages: parts.pages.map((p) => ({ ...p, fileId: id.get(p.path) })), locators: parts.locators.map((l) => ({ ...l, fileId: id.get(l.path) })), data: parts.data.map((d) => ({ ...d, fileId: id.get(d.path) })) },
      };
    });
  }

  /** Chooses the approach and adds the files it needs. Files of the project are never changed or removed, only those below framework/ are updated. */
  @Put() @HttpCode(200) @RequirePermission('automation.manage')
  save(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: SaveFramework): Promise<{ added: string[]; updated: string[] }> {
    if (body.approach === 'plain' && body.bdd) throw new BadRequestException('Feature files need a framework. Choose another approach than plain.');
    return this.scope.write(req, projectId, async (tx, log) => {
      await tx.query(
        `INSERT INTO automation_frameworks (project_id, approach, bdd, reports, updated_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id) DO UPDATE SET approach = excluded.approach, bdd = excluded.bdd, reports = excluded.reports, updated_by = excluded.updated_by`,
        [projectId, body.approach, body.bdd, body.reports, req.actor.id]);
      const { rows } = await tx.query<StoredFile>('SELECT id, path, content, status, source FROM automation_files WHERE project_id = $1 FOR UPDATE', [projectId]);
      const present = new Map(rows.map((f) => [f.path.toLowerCase(), f]));
      const added: string[] = [], updated: string[] = [];
      for (const [path, content] of templateFiles(body)) {
        const now = present.get(path.toLowerCase());
        if (!now) {
          const id = await createScript(tx, projectId, req.actor.id, { path, content, source: isManaged(path) ? 'framework' : 'manual' });
          // Tests are approved by a person, like all others.
          if (!path.endsWith('.spec.ts')) await tx.query(`UPDATE automation_files SET status = 'approved' WHERE id = $1`, [id]);
          added.push(path);
        } else if (isManaged(path)) {
          if (now.source !== 'framework') throw new ConflictException(`The project already has its own file ${now.path}. Rename or archive it first: the folder framework is needed for shared files.`);
          if (now.content === content && now.status === 'approved') continue;
          await tx.query('UPDATE automation_files SET content = $2, updated_by = $3 WHERE id = $1', [now.id, content, req.actor.id]);
          await tx.query(`UPDATE automation_files SET status = 'approved' WHERE id = $1`, [now.id]);
          updated.push(path);
        }
      }
      await log('automation_framework.saved', projectId, { ...body, added: added.length, updated: updated.length });
      return { added, updated };
    });
  }

  /** Creates a page object with its locators. */
  @Post('pages') @RequirePermission('automation.manage')
  addPage(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: NewPageObject): Promise<{ id: string; path: string }> {
    if (!body.mapPageId === !body.path) throw new BadRequestException('Give either mapPageId or path.');
    return this.scope.write(req, projectId, async (tx, log) => {
      if ((await frameworkOf(tx, projectId)).approach === 'plain') throw new ConflictException('Choose a framework for this project first.');
      let route = body.path ?? '';
      let elements: MappedElement[] = [];
      if (body.mapPageId) {
        route = found((await tx.query<{ route: string }>('SELECT route FROM application_pages WHERE project_id = $1 AND id = $2', [projectId, body.mapPageId])).rows[0], 'Page').route;
        elements = (await tx.query<MappedElement>(`SELECT kind, name, locator, details FROM application_components WHERE page_id = $1 AND locator <> '' ORDER BY id LIMIT 200`, [body.mapPageId])).rows;
      }
      const all = inventory(await projectFiles(tx, projectId));
      const files = writePageObject(body.name, route, elements, all);
      const same = all.pages.find((p) => p.route === route || files.some((f) => f.path.toLowerCase() === p.path.toLowerCase()));
      if (same) throw new ConflictException(`There is already ${same.name} in ${same.path}. Add to it instead of writing it twice.`);
      let id = '';
      for (const f of files) {
        id = await createScript(tx, projectId, req.actor.id, f);
        await log('script.created', id, { path: f.path, source: 'page object' });
      }
      return { id, path: files.at(-1)!.path };
    });
  }
}
