import { Controller, Get, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { RequirePermission } from '../auth/auth.guard.js';
import { PageQuery, type AppRequest, type Page } from '../common/http.js';
import type { JobOwner, Tx } from '../db/db.service.js';
import { found, paginate, ProjectScope } from '../qa/project-scope.js';

const COMPONENT_KINDS = ['heading', 'navigation', 'form', 'input', 'dropdown', 'button', 'link', 'table', 'message'];

export class MapComponent {
  @IsIn(COMPONENT_KINDS)
  kind: string;
  @IsString() @MaxLength(300)
  name: string;
  @IsString() @MaxLength(1000)
  locator: string;
  @IsObject()
  details: Record<string, unknown>;
}
export class MapPage {
  @IsString() @MaxLength(1000)
  route: string;
  @IsString() @MaxLength(2000)
  url: string;
  @IsString() @MaxLength(500)
  title: string;
  @IsOptional() @IsInt()
  httpStatus?: number | null;
  @IsInt()
  depth: number;
  @IsBoolean()
  requiresLogin: boolean;
  @IsArray() @ArrayMaxSize(200) @IsObject({ each: true })
  requests: { method: string; path: string; status: number | null }[];
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  consoleErrors: string[];
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => MapComponent)
  components: MapComponent[];
}
export class MapLink {
  @IsString() @MaxLength(1000)
  from: string;
  @IsString() @MaxLength(1000)
  to: string;
  @IsString() @MaxLength(300)
  label: string;
}
/** What an exploration found. Pages are identified by route. */
export class ApplicationMap {
  @IsBoolean()
  signedIn: boolean;
  /** True when a limit stopped the exploration before every page was seen. */
  @IsBoolean()
  truncated: boolean;
  @IsArray() @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => MapPage)
  pages: MapPage[];
  @IsArray() @ArrayMaxSize(20_000) @ValidateNested({ each: true }) @Type(() => MapLink)
  links: MapLink[];
}
export class CompareQuery {
  @IsUUID()
  with: string;
}
export class VersionView {
  id: string; number: number; label: string; environmentName: string | null; signedIn: boolean; truncated: boolean; createdAt: Date; jobId: string; pageCount: number; componentCount: number;
}
export interface Difference { route: string; change: 'added' | 'removed' | 'changed'; added: string[]; removed: string[] }

const VERSION = `SELECT v.id, v.number, v.label, e.name AS "environmentName", v.signed_in AS "signedIn", v.truncated, v.created_at AS "createdAt", v.job_id AS "jobId",
  (SELECT count(*)::int FROM application_pages WHERE version_id = v.id) AS "pageCount", (SELECT count(*)::int FROM application_components WHERE version_id = v.id) AS "componentCount"
  FROM application_versions v LEFT JOIN environments e ON e.id = v.environment_id`;

@ApiTags('Application Explorer') @ApiBearerAuth()
@Controller('projects/:projectId/application-versions')
export class ExplorerController {
  constructor(private readonly scope: ProjectScope) {}

  @Get() @RequirePermission('automation.view')
  list(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Query() q: PageQuery): Promise<Page<VersionView>> {
    return this.scope.read(req, projectId, (tx) => paginate<VersionView>(tx, `${VERSION} WHERE v.project_id = $1`, [projectId], 'number DESC', q));
  }

  /** The Application Intelligence Graph of one version. */
  @Get(':id') @RequirePermission('automation.view')
  get(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.scope.read(req, projectId, async (tx) => {
      const version = found((await tx.query<VersionView>(`${VERSION} WHERE v.project_id = $1 AND v.id = $2`, [projectId, id])).rows[0], 'Application version');
      const pages = await tx.query<{
        id: string; route: string; url: string; title: string; httpStatus: number | null; depth: number; requiresLogin: boolean;
        requests: { method: string; path: string; status: number | null }[]; consoleErrors: string[]; components: MapComponent[];
      }>(`SELECT p.id, p.route, p.url, p.title, p.http_status AS "httpStatus", p.depth, p.requires_login AS "requiresLogin", p.requests, p.console_errors AS "consoleErrors",
            coalesce((SELECT jsonb_agg(jsonb_build_object('kind', c.kind, 'name', c.name, 'locator', c.locator, 'details', c.details) ORDER BY c.id)
                      FROM application_components c WHERE c.page_id = p.id), '[]') AS components
          FROM application_pages p WHERE p.version_id = $1 ORDER BY p.depth, p.route`, [id]);
      const links = await tx.query<{ from: string; to: string; label: string }>('SELECT from_page AS "from", to_page AS "to", label FROM application_routes WHERE version_id = $1', [id]);
      return { ...version, pages: pages.rows, links: links.rows };
    });
  }

  /** What changed from the version `with` to this one. */
  @Get(':id/differences') @RequirePermission('automation.view')
  compare(@Req() req: AppRequest, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Query() q: CompareQuery): Promise<Difference[]> {
    return this.scope.read(req, projectId, async (tx) => {
      const load = async (version: string) => {
        found((await tx.query('SELECT 1 FROM application_versions WHERE project_id = $1 AND id = $2', [projectId, version])).rows[0], 'Application version');
        const { rows } = await tx.query<{ route: string; parts: string[] }>(
          `SELECT p.route, coalesce(array_agg(DISTINCT c.kind || ': ' || c.name) FILTER (WHERE c.id IS NOT NULL), '{}') AS parts
           FROM application_pages p LEFT JOIN application_components c ON c.page_id = p.id WHERE p.version_id = $1 GROUP BY p.id`, [version]);
        return new Map(rows.map((r) => [r.route, r.parts]));
      };
      return differences(await load(q.with), await load(id));
    });
  }
}

export function differences(before: Map<string, string[]>, after: Map<string, string[]>): Difference[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((route): Difference[] => {
    const old = before.get(route);
    const now = after.get(route);
    if (!old) return [{ route, change: 'added', added: now!, removed: [] }];
    if (!now) return [{ route, change: 'removed', added: [], removed: old }];
    const added = now.filter((p) => !old.includes(p));
    const removed = old.filter((p) => !now.includes(p));
    return added.length || removed.length ? [{ route, change: 'changed', added, removed }] : [];
  });
}

export async function saveMap(tx: Tx, owner: JobOwner, map: ApplicationMap): Promise<void> {
  const { rows: [version] } = await tx.query<{ id: string }>(
    `INSERT INTO application_versions (project_id, job_id, environment_id, label, signed_in, truncated)
     SELECT project_id, id, environment_id, coalesce(settings->>'label', ''), $2, $3 FROM automation_jobs WHERE id = $1 RETURNING id`, [owner.id, map.signedIn, map.truncated]);
  const data = JSON.stringify(map).replaceAll('\\u0000', '');
  await tx.query(
    `INSERT INTO application_pages (version_id, project_id, route, url, title, http_status, depth, requires_login, requests, console_errors)
     SELECT $1, $2, route, url, title, "httpStatus", depth, "requiresLogin", requests, "consoleErrors" FROM jsonb_to_recordset($3::jsonb->'pages')
       AS p(route text, url text, title text, "httpStatus" int, depth int, "requiresLogin" boolean, requests jsonb, "consoleErrors" jsonb)`, [version!.id, owner.project_id, data]);
  await tx.query(
    `INSERT INTO application_components (page_id, version_id, project_id, kind, name, locator, details)
     SELECT p.id, p.version_id, p.project_id, c->>'kind', c->>'name', c->>'locator', c->'details'
     FROM jsonb_array_elements($2::jsonb->'pages') m JOIN application_pages p ON p.version_id = $1 AND p.route = m->>'route',
       jsonb_array_elements(m->'components') WITH ORDINALITY x(c, o) ORDER BY p.route, o`, [version!.id, data]);
  await tx.query(
    `INSERT INTO application_routes (version_id, project_id, from_page, to_page, label)
     SELECT f.version_id, f.project_id, f.id, t.id, l.label FROM jsonb_to_recordset($2::jsonb->'links') AS l("from" text, "to" text, label text)
       JOIN application_pages f ON f.version_id = $1 AND f.route = l."from" JOIN application_pages t ON t.version_id = $1 AND t.route = l."to"
     ON CONFLICT DO NOTHING`, [version!.id, data]);
}
