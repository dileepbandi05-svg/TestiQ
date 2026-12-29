import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Public } from '../auth/auth.guard.js';
import { hashToken } from '../automation/tokens.js';
import { Db } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';
import { actingAs } from './acting.js';
import { PIPELINE_RUN, type PipelineRunView } from './pipelines.controller.js';
import { PipelineService } from './pipelines.service.js';

export class CiStart {
  /** The full commit id, so that the result can be written to it. */
  @IsOptional() @Matches(/^[0-9a-f]{40,64}$/, { message: 'commit must be the full commit id' })
  commit?: string;
  @IsOptional() @IsString() @MaxLength(300)
  branch?: string;
}
export class CiRun { id: string; number: number; status: string; finished: boolean; passed: number; total: number; error: string; url: string }

/** For CI systems. The bearer token belongs to one pipeline and can do nothing but start it and read its runs. */
@ApiTags('For CI systems')
@Controller('ci') @Public()
export class CiController {
  constructor(private readonly db: Db, private readonly scope: ProjectScope, private readonly pipelines: PipelineService) {}

  @Post('runs')
  async start(@Headers('authorization') authorization: string | undefined, @Body() body: CiStart): Promise<CiRun> {
    const p = await this.pipeline(authorization);
    const { id } = await this.pipelines.start(await actingAs(this.db, p.user_id), p.project_id, p.id, { trigger: 'ci', commit: body.commit, branch: body.branch });
    return this.read(p, id);
  }

  @Get('runs/:id')
  async get(@Headers('authorization') authorization: string | undefined, @Param('id', ParseUUIDPipe) id: string): Promise<CiRun> {
    return this.read(await this.pipeline(authorization), id);
  }

  private async pipeline(authorization: string | undefined) {
    const token = /^Bearer (tiq_[\w-]{20,100})$/.exec(authorization ?? '')?.[1];
    const pipeline = token && await this.db.pipelineByToken(hashToken(token));
    if (!pipeline) throw new UnauthorizedException('This pipeline token is not valid.');
    return pipeline;
  }

  private async read(p: { id: string; project_id: string; user_id: string }, id: string): Promise<CiRun> {
    const run = await this.scope.read(await actingAs(this.db, p.user_id), p.project_id, async (tx) =>
      found((await tx.query<PipelineRunView>(`${PIPELINE_RUN} WHERE x.pipeline_id = $1 AND x.id = $2`, [p.id, id])).rows[0], 'Run'));
    return { id, number: run.number, status: run.status, finished: !!run.finishedAt, passed: run.passed, total: run.total, error: run.error, url: this.pipelines.linkTo(p.project_id, id) };
  }
}
