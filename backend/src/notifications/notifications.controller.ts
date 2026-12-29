import { Body, Controller, Get, HttpCode, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { PageQuery, type AppRequest, type Page } from '../common/http.js';
import { Db, type Tx } from '../db/db.service.js';

const KINDS = ['run', 'automatic', 'assigned', 'defect', 'ai'];

export class NotificationQuery extends PageQuery {
  @IsOptional() @Transform(({ value }) => value === 'true') @IsBoolean()
  unread?: boolean;
}
export class ReadInput {
  /** All of them if left out. */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) @Min(1, { each: true })
  ids?: number[];
}
export class NotificationSettings {
  /** Kinds that are not wanted. */
  @IsArray() @ArrayUnique() @IsIn(KINDS, { each: true })
  muted: string[];
}
export class SyncQuery {
  @IsOptional() @IsUUID()
  projectId?: string;
  /** Notifications newer than this one are returned. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  after?: number;
}
export class NotificationView {
  id: number; kind: string; bad: boolean; title: string; body: string; link: string; projectId: string; projectName: string; createdAt: Date; readAt: Date | null;
}
const VIEW = `SELECT n.id::float8 AS id, n.kind, n.bad, n.title, n.body, n.link, n.project_id AS "projectId", p.name AS "projectName", n.created_at AS "createdAt", n.read_at AS "readAt" FROM notifications n JOIN projects p ON p.id = n.project_id`;
const unreadOf = async (tx: Tx): Promise<number> => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE user_id = app.current_user_id() AND read_at IS NULL')).rows[0]!.n;

/** What a person should know. The database writes notifications by itself, see 0014_notifications.sql. */
@ApiTags('Notifications') @ApiBearerAuth()
@Controller()
export class NotificationsController {
  constructor(private readonly db: Db) {}

  @Get('notifications')
  list(@Req() req: AppRequest, @Query() q: NotificationQuery): Promise<Page<NotificationView> & { unread: number }> {
    return this.db.as(req.actor.id, async (tx) => {
      const where = `WHERE n.user_id = app.current_user_id()${q.unread ? ' AND n.read_at IS NULL' : ''}`;
      const { rows } = await tx.query<NotificationView>(`${VIEW} ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT $1 OFFSET $2`, [q.pageSize, (q.page - 1) * q.pageSize]);
      const total = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications n ${where}`)).rows[0]!.n;
      return { items: rows, total, page: q.page, pageSize: q.pageSize, unread: await unreadOf(tx) };
    });
  }

  @Post('notifications/read') @HttpCode(200)
  read(@Req() req: AppRequest, @Body() body: ReadInput): Promise<{ unread: number }> {
    return this.db.as(req.actor.id, async (tx) => {
      await tx.query('UPDATE notifications SET read_at = now() WHERE user_id = app.current_user_id() AND read_at IS NULL AND ($1::bigint[] IS NULL OR id = ANY ($1))', [body.ids ?? null]);
      return { unread: await unreadOf(tx) };
    });
  }

  @Get('notifications/settings')
  settings(@Req() req: AppRequest): Promise<NotificationSettings> {
    return this.db.as(req.actor.id, async (tx) => (await tx.query<NotificationSettings>('SELECT muted FROM notification_settings')).rows[0] ?? { muted: [] });
  }
  @Put('notifications/settings') @HttpCode(204)
  async save(@Req() req: AppRequest, @Body() body: NotificationSettings): Promise<void> {
    await this.db.as(req.actor.id, (tx) => tx.query('INSERT INTO notification_settings (user_id, muted) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET muted = excluded.muted', [req.actor.id, body.muted]));
  }

  /**
   * Everything an editor needs to stay in step, in one small answer: new notifications, and marks that change when
   * runs or scripts of the project change.
   */
  @Get('sync')
  sync(@Req() req: AppRequest, @Query() q: SyncQuery): Promise<{ unread: number; latest: number; news: NotificationView[]; runs: string; scripts: string; running: number }> {
    return this.db.as(req.actor.id, async (tx) => {
      const latest = (await tx.query<{ id: number }>('SELECT coalesce(max(id), 0)::float8 AS id FROM notifications WHERE user_id = app.current_user_id()')).rows[0]!.id;
      const news = q.after === undefined || latest <= q.after ? [] : (await tx.query<NotificationView>(`${VIEW} WHERE n.user_id = app.current_user_id() AND n.read_at IS NULL AND n.id > $1 ORDER BY n.id DESC LIMIT 5`, [q.after])).rows;
      const { rows: [state] } = await tx.query<{ runs: string; scripts: string; running: number }>(
        `SELECT (SELECT concat_ws('/', count(*), count(started_at), count(finished_at), max(number)) FROM automation_jobs WHERE project_id = $1) AS runs,
           (SELECT concat_ws('/', count(*), extract(epoch FROM max(updated_at))) FROM automation_files WHERE project_id = $1) AS scripts,
           (SELECT count(*)::int FROM automation_jobs WHERE project_id = $1 AND finished_at IS NULL) AS running`, [q.projectId ?? null]);
      return { unread: await unreadOf(tx), latest, news, ...state! };
    });
  }
}
