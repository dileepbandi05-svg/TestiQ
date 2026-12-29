import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { usableEnvironment } from '../automation/job-starter.js';
import type { AppRequest } from '../common/http.js';
import { presentTimeZone } from '../common/time-zone.js';
import type { Tx } from '../db/db.service.js';
import { found, ProjectScope } from '../qa/project-scope.js';

export class ScheduleInput {
  @IsString() @Length(1, 120) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  @IsUUID()
  pipelineId: string;
  /** Either an interval, or days with a clock time. */
  @IsOptional() @IsInt() @Min(15) @Max(1440)
  everyMinutes?: number;
  /** 0 is Sunday. */
  @IsOptional() @IsArray() @ArrayMaxSize(7) @ArrayUnique() @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  days?: number[];
  @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter a time such as 02:30.' })
  time?: string;
  @IsString() @MaxLength(60)
  timezone: string;
  @IsBoolean()
  enabled: boolean = true;
}
export class ScheduleView {
  id: string; name: string; pipelineId: string; pipeline: string; everyMinutes: number | null; days: number[]; time: string | null; timezone: string; enabled: boolean; nextRunAt: Date | null; lastRunAt: Date | null;
  lastRunId: string | null; lastRunNumber: number | null; lastStatus: string | null; lastProblem: string; updatedBy: string | null;
}

/** Pipelines that start at set times, with the rights of the person who saved the schedule last. */
@ApiTags('Schedules') @ApiBearerAuth()
@Controller('projects/:projectId/schedules')
export class SchedulesController {
  constructor(private readonly scope: ProjectScope) {}

  @Get() @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<ScheduleView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<ScheduleView>(
      `SELECT s.id, s.name, s.pipeline_id AS "pipelineId", l.name AS pipeline, s.every_minutes AS "everyMinutes", s.days, to_char(s.at_time, 'HH24:MI') AS time, s.timezone, s.enabled, s.next_run_at AS "nextRunAt",
         s.last_run_at AS "lastRunAt", s.last_run_id AS "lastRunId", x.number AS "lastRunNumber", x.status AS "lastStatus", s.last_problem AS "lastProblem", u.display_name AS "updatedBy"
       FROM schedules s JOIN ci_cd_pipelines l ON l.id = s.pipeline_id LEFT JOIN ci_cd_pipeline_runs x ON x.id = s.last_run_id LEFT JOIN users u ON u.id = s.updated_by
       WHERE s.project_id = $1 ORDER BY lower(s.name)`, [projectId])).rows);
  }

  @Post() @RequirePermission('automation.manage')
  create(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: ScheduleInput): Promise<{ id: string }> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const { rows } = await tx.query<{ id: string }>(
        'INSERT INTO schedules (project_id, name, pipeline_id, every_minutes, days, at_time, timezone, enabled, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id', [projectId, ...await values(tx, req, projectId, body)]);
      await log('schedule.created', rows[0]!.id, { name: body.name });
      return rows[0]!;
    });
  }

  @Put(':id') @HttpCode(204) @RequirePermission('automation.manage')
  update(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: ScheduleInput): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      found((await tx.query('SELECT 1 FROM schedules WHERE project_id = $1 AND id = $2 FOR UPDATE', [projectId, id])).rows[0], 'Schedule');
      await tx.query(`UPDATE schedules SET name = $2, pipeline_id = $3, every_minutes = $4, days = $5, at_time = $6, timezone = $7, enabled = $8, updated_by = $9, last_problem = '' WHERE id = $1`, [id, ...await values(tx, req, projectId, body)]);
      await log('schedule.updated', id, { name: body.name, enabled: body.enabled });
    });
  }

  @Delete(':id') @HttpCode(204) @RequirePermission('automation.manage')
  remove(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.scope.write(req, projectId, async (tx, log) => {
      const row = found((await tx.query<{ name: string }>('DELETE FROM schedules WHERE project_id = $1 AND id = $2 RETURNING name', [projectId, id])).rows[0], 'Schedule');
      await log('schedule.deleted', id, { name: row.name });
    });
  }
}

async function values(tx: Tx, req: AppRequest, projectId: string, body: ScheduleInput): Promise<unknown[]> {
  const clock = !!body.days?.length && !!body.time;
  if (!!body.everyMinutes === clock || (body.everyMinutes && (body.days?.length || body.time))) throw new BadRequestException('Give either everyMinutes, or days and time.');
  const timezone = presentTimeZone(body.timezone);
  if (!(await tx.query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [timezone])).rowCount) throw new BadRequestException('This time zone is not known. Use a name such as Asia/Kolkata.');
  const pipeline = found((await tx.query<{ environment_id: string | null; confirmed_production: boolean }>(
    'SELECT environment_id, confirmed_production FROM ci_cd_pipelines WHERE project_id = $1 AND id = $2 AND archived_at IS NULL', [projectId, body.pipelineId])).rows[0], 'Pipeline');
  if (pipeline.environment_id) await usableEnvironment(tx, req, projectId, { environmentId: pipeline.environment_id, confirmProduction: pipeline.confirmed_production });
  return [body.name.trim(), body.pipelineId, body.everyMinutes ?? null, clock ? [...body.days!].sort() : [], clock ? body.time : null, timezone, body.enabled, req.actor.id];
}
