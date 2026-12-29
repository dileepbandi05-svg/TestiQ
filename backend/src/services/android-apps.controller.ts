import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { RequirePermission } from '../auth/auth.guard.js';
import type { AppRequest } from '../common/http.js';
import { CONFIG, type AppConfig } from '../config.js';
import { moveFile, UPLOAD } from '../qa/evidence-store.js';
import { ProjectScope } from '../qa/project-scope.js';

/** Builds of one app that are kept. */
const KEEP = 5;

export class AppInput {
  @IsString() @Length(1, 60) @Matches(/\S/, { message: 'name must not be blank' })
  name: string;
  /** Instead of a file: the package of an app that is already on the device. */
  @IsOptional() @IsString() @Length(3, 200) @Matches(/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/, { message: 'A package looks like com.example.shop' })
  package?: string;
}
export class AppView { name: string; package: string | null; fileName: string | null; sizeBytes: number | null; sha256: string | null; uploadedBy: string | null; createdAt: Date; builds: number }

@Injectable()
export class AppStore {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}
  /** Built only from ids, never from user text. */
  path(projectId: string, id: string): string { return join(this.config.evidenceDir, projectId, `${id}.apk`); }
  async open(projectId: string, id: string): Promise<StreamableFile> {
    const path = this.path(projectId, id);
    const { size } = await stat(path).catch(() => { throw new NotFoundException('The file of this app is missing from storage.'); });
    return new StreamableFile(createReadStream(path), { type: 'application/vnd.android.package-archive', length: size, disposition: 'attachment; filename="app.apk"' });
  }
}

/** The apps that Android tests use. */
@ApiTags('Android apps') @ApiBearerAuth()
@Controller('projects/:projectId/android-apps')
export class AndroidAppsController {
  constructor(private readonly scope: ProjectScope, private readonly store: AppStore) {}

  /** The newest build of each app. */
  @Get() @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<AppView[]> {
    return this.scope.read(req, projectId, async (tx) => (await tx.query<AppView>(
      `SELECT DISTINCT ON (lower(a.name)) a.name, a.package, a.file_name AS "fileName", a.size_bytes::float8 AS "sizeBytes", a.sha256, u.display_name AS "uploadedBy", a.created_at AS "createdAt",
         (count(*) OVER (PARTITION BY lower(a.name)))::int AS builds
       FROM android_apps a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.project_id = $1 ORDER BY lower(a.name), a.created_at DESC`, [projectId])).rows);
  }

  /** Adds an app, or a new build of one with this name. Send an APK of at most 100 MB, or a package. */
  @Post() @RequirePermission('automation.manage') @UseInterceptors(FileInterceptor('file', UPLOAD))
  async add(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: AppInput, @UploadedFile() file?: Express.Multer.File): Promise<{ id: string }> {
    const id = randomUUID();
    let stored = false;
    try {
      if (!!file === !!body.package) throw new BadRequestException('Choose an APK file, or enter the package of an installed app.');
      const sha256 = file && await examine(file.path);
      const { old } = await this.scope.write(req, projectId, async (tx, log) => {
        const name = body.name.trim();
        const fileName = file && Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\u0000-\u001f/\\]/g, '_').slice(-255);
        await tx.query('INSERT INTO android_apps (id, project_id, name, package, file_name, size_bytes, sha256, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [id, projectId, name, body.package ?? null, fileName ?? null, file?.size ?? null, sha256 ?? null, req.actor.id]);
        const { rows: old } = await tx.query<{ id: string }>(
          `DELETE FROM android_apps WHERE id IN (SELECT id FROM android_apps WHERE project_id = $1 AND lower(name) = lower($2) ORDER BY created_at DESC OFFSET ${KEEP}) RETURNING id`, [projectId, name]);
        await log('android_app.added', id, { name, package: body.package, fileName, sha256 });
        if (file) {
          await mkdir(join(this.store.path(projectId, id), '..'), { recursive: true });
          stored = true;
          await moveFile(file.path, this.store.path(projectId, id));
        }
        return { old };
      });
      await Promise.all(old.map((o) => rm(this.store.path(projectId, o.id), { force: true })));
      return { id };
    } catch (e) {
      if (stored) await rm(this.store.path(projectId, id), { force: true });
      throw e;
    } finally {
      if (file) await rm(file.path, { force: true });
    }
  }

  @Delete(':name') @HttpCode(204) @RequirePermission('automation.manage')
  async remove(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('name') name: string): Promise<void> {
    const rows = await this.scope.write(req, projectId, async (tx, log) => {
      const used = (await tx.query<{ name: string }>(`SELECT name FROM service_collections WHERE project_id = $1 AND kind = 'android' AND lower(connection) = lower($2) LIMIT 1`, [projectId, name])).rows[0];
      if (used) throw new ConflictException(`The collection ${used.name} still uses this app.`);
      const { rows } = await tx.query<{ id: string }>('DELETE FROM android_apps WHERE project_id = $1 AND lower(name) = lower($2) RETURNING id', [projectId, name]);
      if (!rows.length) throw new NotFoundException('App not found.');
      await log('android_app.deleted', rows[0]!.id, { name });
      return rows;
    });
    await Promise.all(rows.map((r) => rm(this.store.path(projectId, r.id), { force: true })));
  }
}

/** Reads the file once: its checksum, and whether it is an APK at all. */
async function examine(path: string): Promise<string> {
  const hash = createHash('sha256');
  const wanted = Buffer.from('AndroidManifest.xml');
  let first = true, manifest = false, bundle = false, tail = Buffer.alloc(0);
  for await (const part of createReadStream(path) as AsyncIterable<Buffer>) {
    if (first && part.toString('latin1', 0, 4) !== 'PK\u0003\u0004') throw new BadRequestException('This is not an APK file.');
    first = false;
    hash.update(part);
    const seen = Buffer.concat([tail, part]);
    manifest ||= seen.includes(wanted);
    bundle ||= seen.includes('BundleConfig.pb');
    tail = Buffer.from(seen.subarray(-wanted.length));
  }
  if (bundle) throw new BadRequestException('This is an app bundle (AAB). Build an APK, which can be installed directly.');
  if (!manifest) throw new BadRequestException('This is not an APK file.');
  return hash.digest('hex');
}
