import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { rm } from 'node:fs/promises';
import { RequirePermission } from '../auth/auth.guard.js';
import type { AppRequest } from '../common/http.js';
import { EvidenceStore, UPLOAD } from './evidence-store.js';
import { found, ProjectScope } from './project-scope.js';

export class EvidenceTarget {
  @IsOptional() @IsUUID()
  executionId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  stepPosition?: number;
  @IsOptional() @IsUUID()
  defectId?: string;
}
export class EvidenceFilter extends EvidenceTarget {
  /** Evidence of an automated run. Workers add it, so it cannot be uploaded here. */
  @IsOptional() @IsUUID()
  jobId?: string;
  /** Only the files of one test of that run. */
  @IsOptional() @IsUUID()
  resultId?: string;
}
export class EvidenceView {
  id: string; executionId: string | null; stepPosition: number | null; defectId: string | null; resultId: string | null; fileName: string; contentType: string;
  sizeBytes: number; sha256: string; uploadedBy: string; createdAt: Date;
}

@ApiTags('Evidence') @ApiBearerAuth()
@Controller('projects/:projectId/evidence')
export class EvidenceController {
  constructor(private readonly scope: ProjectScope, private readonly store: EvidenceStore) {}

  @Get()
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() target: EvidenceFilter): Promise<EvidenceView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<EvidenceView>(
      `SELECT e.id, e.execution_id AS "executionId", e.step_position AS "stepPosition", e.defect_id AS "defectId", e.result_id AS "resultId", e.file_name AS "fileName", e.content_type AS "contentType",
         e.size_bytes::float8 AS "sizeBytes", e.sha256, u.display_name AS "uploadedBy", e.created_at AS "createdAt"
       FROM test_evidence e LEFT JOIN users u ON u.id = e.uploaded_by
       WHERE e.project_id = $1 AND ($2::uuid IS NULL OR e.execution_id = $2) AND ($3::uuid IS NULL OR e.defect_id = $3) AND ($4::uuid IS NULL OR e.job_id = $4) AND ($5::uuid IS NULL OR e.result_id = $5) ORDER BY e.created_at, e.id LIMIT 500`,
      [projectId, target.executionId ?? null, target.defectId ?? null, target.jobId ?? null, target.resultId ?? null])).rows);
  }

  /** Give exactly one of executionId and defectId in the query string. At most 100 MB. */
  @Post() @RequirePermission('defect.create')
  @UseInterceptors(FileInterceptor('file', UPLOAD))
  async upload(
    @Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() target: EvidenceTarget, @UploadedFile() file?: Express.Multer.File,
  ): Promise<{ id: string }> {
    if (!file) throw new BadRequestException('Choose a file.');
    if (!target.executionId === !target.defectId) {
      await rm(file.path, { force: true });
      throw new BadRequestException('Give either executionId or defectId.');
    }
    return this.store.save(projectId, req.actor.id, target, file, (save) => this.scope.write(req, projectId, async (tx, log) => {
      // Row-level security also hides foreign rows, so a target outside the user's reach is "not found".
      const table = target.executionId ? 'test_executions' : 'defects';
      found((await tx.query(`SELECT 1 FROM ${table} WHERE project_id = $1 AND id = $2`, [projectId, target.executionId ?? target.defectId])).rows[0], 'Execution or defect');
      const { id, fileName } = await save(tx);
      await log('evidence.uploaded', id, { fileName, sizeBytes: file.size, executionId: target.executionId, defectId: target.defectId });
      return { id };
    }));
  }

  @Get(':id/content')
  async content(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const row = await this.scope.read(req, projectId, async (tx) => found((await tx.query<{ file_name: string; content_type: string }>(
      'SELECT file_name, content_type FROM test_evidence WHERE project_id = $1 AND id = $2', [projectId, id])).rows[0], 'Evidence'));
    return this.store.open(projectId, id, row);
  }
}
