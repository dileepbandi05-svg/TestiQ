import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { likePattern, PageQuery, type AppRequest, type Page } from '../common/http.js';
import { found, LEVELS, paginate, ProjectScope } from './project-scope.js';
import { readTable } from './tabular.js';

export class CreateRequirement {
  @IsString() @Length(1, 300) @Matches(/\S/, { message: 'title must not be blank' })
  title: string;
  @IsOptional() @IsString() @MaxLength(20000)
  description?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  acceptanceCriteria?: string;
  @IsOptional() @IsIn(LEVELS)
  priority?: string;
}
export class UpdateRequirement extends PartialType(CreateRequirement) {
  @IsOptional() @IsIn(['draft', 'approved', 'obsolete'])
  status?: string;
}
export class RequirementQuery extends PageQuery {
  @IsOptional() @IsIn(['draft', 'approved', 'obsolete'])
  status?: string;
}
export class RequirementView {
  id: string; number: number; title: string; description: string; acceptanceCriteria: string;
  priority: string; status: string; version: number; testCaseCount: number; updatedAt: Date;
}

const SELECT = `SELECT r.id, r.number, r.title, r.description, r.acceptance_criteria AS "acceptanceCriteria", r.priority, r.status, r.version,
  (SELECT count(*)::int FROM requirement_test_cases l WHERE l.requirement_id = r.id) AS "testCaseCount", r.updated_at AS "updatedAt"
  FROM requirements r`;

@ApiTags('Requirements') @ApiBearerAuth()
@Controller('projects/:projectId/requirements')
export class RequirementsController {
  constructor(private readonly scope: ProjectScope) {}

  @Get() @RequirePermission('requirement.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: RequirementQuery): Promise<Page<RequirementView>> {
    return this.scope.read(req, projectId, (tx) => paginate<RequirementView>(tx,
      `${SELECT} WHERE r.project_id = $1 AND ($2::text IS NULL OR r.status = $2) AND ($3::text IS NULL OR r.title ILIKE $3 OR r.description ILIKE $3)`,
      [projectId, q.status ?? null, likePattern(q.search)], 'number DESC', q));
  }

  /** One requirement with its test cases, their latest finished result, and its version history. */
  @Get(':id') @RequirePermission('requirement.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const requirement = found((await tx.query<RequirementView>(`${SELECT} WHERE r.project_id = $1 AND r.id = $2`, [projectId, id])).rows[0], 'Requirement');
      const cases = await tx.query<{ id: string; number: number; title: string; status: string; lastResult: string }>(
        `SELECT c.id, c.number, c.title, c.status, coalesce((SELECT e.status FROM test_executions e WHERE e.test_case_id = c.id AND e.finished_at IS NOT NULL
           ORDER BY e.finished_at DESC LIMIT 1), 'not_run') AS "lastResult"
         FROM requirement_test_cases l JOIN test_cases c ON c.id = l.test_case_id WHERE l.requirement_id = $1 ORDER BY c.number`, [id]);
      const versions = await tx.query<{ version: number; title: string; description: string; acceptanceCriteria: string; priority: string; status: string; changedBy: string; changedAt: Date }>(
        `SELECT v.version, v.title, v.description, v.acceptance_criteria AS "acceptanceCriteria", v.priority, v.status, u.display_name AS "changedBy", v.changed_at AS "changedAt"
         FROM requirement_versions v JOIN users u ON u.id = v.changed_by WHERE v.requirement_id = $1 ORDER BY v.version DESC`, [id]);
      return { ...requirement, testCases: cases.rows, versions: versions.rows };
    });
  }

  @Post() @RequirePermission('requirement.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: CreateRequirement): Promise<{ id: string; number: number }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ id: string; number: number }>(
        `INSERT INTO requirements (project_id, title, description, acceptance_criteria, priority, updated_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, number`,
        [projectId, body.title.trim(), body.description ?? '', body.acceptanceCriteria ?? '', body.priority ?? 'medium', req.actor.id]);
      await log('requirement.created', rows[0]!.id, { title: body.title });
      return rows[0]!;
    });
  }

  @Patch(':id') @HttpCode(204) @RequirePermission('requirement.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateRequirement): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ version: number }>(
        `UPDATE requirements SET title = coalesce($3, title), description = coalesce($4, description), acceptance_criteria = coalesce($5, acceptance_criteria),
           priority = coalesce($6, priority), status = coalesce($7, status), updated_by = $8 WHERE project_id = $1 AND id = $2 RETURNING version`,
        [projectId, id, body.title?.trim() ?? null, body.description ?? null, body.acceptanceCriteria ?? null, body.priority ?? null, body.status ?? null, req.actor.id]);
      await log('requirement.updated', id, { version: found(rows[0], 'Requirement').version, fields: Object.keys(body) });
    });
  }

  /** Columns: Title (required), Description, Acceptance Criteria, Priority. All rows are imported, or none. */
  @Post('import') @HttpCode(200) @RequirePermission('requirement.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5_000_000, files: 1 } }))
  async import(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @UploadedFile() file?: Express.Multer.File): Promise<{ imported: number }> {
    if (!file) throw new BadRequestException('Choose a file.');
    const rows = await readTable(file, ['title']);
    const errors: string[] = [];
    const items = rows.map((r) => {
      const priority = r.get('priority').toLowerCase() || 'medium';
      if (!r.get('title') || r.get('title').length > 300) errors.push(`Row ${r.line}: Title must have 1 to 300 characters`);
      if (!LEVELS.includes(priority)) errors.push(`Row ${r.line}: Priority must be ${LEVELS.join(', ')}`);
      return [r.get('title'), r.get('description'), r.get('acceptance criteria'), priority];
    });
    if (!items.length) errors.push('The file has no rows');
    if (errors.length) throw new BadRequestException(errors.slice(0, 20));
    return this.scope.write(req, projectId, async (tx, log) => {
      for (const item of items) {
        await tx.query(`INSERT INTO requirements (title, description, acceptance_criteria, priority, project_id, updated_by) VALUES ($1, $2, $3, $4, $5, $6)`,
          [...item, projectId, req.actor.id]);
      }
      await log('requirement.imported', undefined, { count: items.length });
      return { imported: items.length };
    });
  }
}
