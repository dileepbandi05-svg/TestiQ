import { BadRequestException, ConflictException } from '@nestjs/common';
import { decryptSecret } from '../common/secrets.js';
import type { JobOwner, Tx } from '../db/db.service.js';
import { tokenContext } from '../git/git.service.js';
import { DEFAULT_URL, type Provider } from '../git/hosts.js';
import { found } from '../qa/project-scope.js';
import { secretContext } from '../services/services.controller.js';
import type { ScanReport } from './report.js';

export const SCAN_KINDS = ['web', 'web_active', 'api', 'repository', 'image'] as const;
export type ScanKind = typeof SCAN_KINDS[number];
export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
/** Findings that somebody still has to do something about. */
export const OPEN = `('open', 'confirmed', 'in_progress', 'reopened')`;
export const isActive = (kind: string): boolean => kind === 'web_active' || kind === 'api';

export interface ScanOptions {
  /** Paths that ZAP must not open, such as /logout. */
  exclude?: string[];
  /** Longest time of the attack part. */
  minutes?: number;
  /** Where the OpenAPI document is, below the address of the environment. */
  openApiPath?: string;
  /** Signs the scan in: a header whose value is a stored secret of the environment. */
  header?: { name: string; prefix: string; secret: string };
}
/** What the worker gets with the job. Secrets are added only when it is claimed. */
export interface ScanSettings extends ScanOptions { scan: ScanKind; scope: string; repository?: { id: string; url: string; branch: string }; image?: string }

/** The address from which Git copies a repository. */
export function cloneUrl(provider: Provider, apiUrl: string, path: string): string {
  const web = apiUrl === DEFAULT_URL[provider] ? { github: 'https://github.com', gitlab: 'https://gitlab.com', azure: 'https://dev.azure.com' }[provider] : apiUrl.replace(/\/api\/v\d+\/?$/, '');
  const parts = path.split('/').map(encodeURIComponent);
  return provider === 'azure' ? `${web}/${parts[0]}/${parts[1]}/_git/${parts[2]}` : `${web}/${parts.join('/')}.git`;
}

/** The part of an image name that stays when a newer version is used. */
export const imageName = (image: string): string => image.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[\w.-]+$/, '');

/** An Admin Tester must have permitted this address, for this kind of scan, and the permit must still hold. */
export async function requirePermit(tx: Tx, environment: { id: string; name: string; kind: string; base_url: string }, kind: ScanKind): Promise<void> {
  if (isActive(kind) && environment.kind === 'production') throw new BadRequestException('Scans that attack are never run against production. Use a test environment with the same version.');
  const { rows: [permit] } = await tx.query<{ base_url: string; active: boolean; valid: boolean }>('SELECT base_url, active, valid_until >= current_date AS valid FROM security_permits WHERE environment_id = $1', [environment.id]);
  if (!permit) throw new ConflictException(`Nobody has permitted security scans of ${environment.name}. An Admin Tester can do that on the page Security Testing.`);
  if (!permit.valid) throw new ConflictException(`The permit to scan ${environment.name} has ended. An Admin Tester can renew it.`);
  if (permit.base_url !== environment.base_url) throw new ConflictException(`The address of ${environment.name} has changed since scans were permitted. An Admin Tester has to permit the new address.`);
  if (isActive(kind) && !permit.active) throw new ConflictException(`For ${environment.name}, only scans that look at pages are permitted, not scans that attack.`);
}

/** Secrets for the worker that claimed the job, and places where something was found before, so that a retest certainly looks there. */
export async function scanAccess(tx: Tx, environmentId: string | null, settings: ScanSettings, key: Buffer): Promise<{ secrets: Record<string, string>; known: { url: string; method: string }[] }> {
  const secrets: Record<string, string> = {};
  if (settings.repository) {
    const { rows: [r] } = await tx.query<{ token_enc: Buffer | null }>('SELECT token_enc FROM git_repositories WHERE id = $1', [settings.repository.id]);
    if (!r) throw new ConflictException('This repository was disconnected.');
    if (r.token_enc) secrets['git'] = decryptSecret(r.token_enc, key, tokenContext(settings.repository.id));
  }
  if (settings.header && environmentId) {
    const { rows: [s] } = await tx.query<{ value_enc: Buffer }>('SELECT value_enc FROM environment_secrets WHERE environment_id = $1 AND name = $2', [environmentId, settings.header.secret]);
    if (s) secrets['header'] = decryptSecret(s.value_enc, key, secretContext(environmentId, settings.header.secret));
  }
  const { rows: known } = settings.scan === 'web' || settings.scan === 'web_active' ? await tx.query<{ url: string; method: string }>(
    `SELECT DISTINCT p->>'url' AS url, 'GET' AS method FROM vulnerabilities v, jsonb_array_elements(v.details->'places') p
     WHERE v.scope = $1 AND v.status <> 'false_positive' AND p->>'method' = 'GET' AND length(p->>'url') < 1000 LIMIT 100`, [settings.scope]) : { rows: [] };
  return { secrets, known };
}

const clean = (value: unknown): string => JSON.stringify(value).replaceAll('\\u0000', '');

/** Stores what a finished scan found and decides whether the policy of the project is met. The worker only reports; it does not judge. */
export async function saveScan(tx: Tx, owner: JobOwner, report: ScanReport): Promise<'passed' | 'failed'> {
  const scan = found((await tx.query<{ id: string; kind: ScanKind; scope: string; exclude: string[] | null }>(`SELECT s.id, s.kind, j.settings->>'scope' AS scope, j.settings->'exclude' AS exclude FROM security_scans s JOIN automation_jobs j ON j.id = s.job_id WHERE s.job_id = $1 FOR UPDATE OF s`, [owner.id])).rows[0], 'Scan');
  const args = [owner.project_id, scan.id, scan.scope];
  // Two scans of the same place must not judge the same findings at the same time.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${owner.project_id} ${scan.scope}`]);

  const { rows: seen } = await tx.query<{ id: string; status: string; tool: string; lapsed: boolean; isNew: boolean }>(
    `WITH f AS (SELECT DISTINCT ON (fingerprint) * FROM jsonb_to_recordset($4::jsonb) AS x(fingerprint text, tool text, category text, rule text, title text, severity text, confidence text, description text, solution text, location text, target text, details jsonb))
     INSERT INTO vulnerabilities AS v (project_id, first_scan_id, last_scan_id, scope, fingerprint, tool, category, rule, title, severity, confidence, description, solution, location, target, details)
     SELECT $1::uuid, $2::uuid, $2::uuid, $3::text, left(fingerprint, 600), tool, category, rule, title, severity, confidence, description, solution, location, target, details FROM f ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], severity), title
     ON CONFLICT (project_id, scope, fingerprint) DO UPDATE SET last_scan_id = excluded.last_scan_id, last_seen_at = now(), title = excluded.title, severity = excluded.severity, confidence = excluded.confidence,
       description = excluded.description, solution = excluded.solution, location = excluded.location, details = excluded.details
     RETURNING id, status, tool, coalesce(accepted_until < current_date, false) AS lapsed, xmax = 0 AS "isNew"`, [...args, clean(report.findings)]);

  // A secret stays in the history of a repository for ever. It is dealt with once the key is withdrawn, which a scan cannot see.
  const back = seen.filter((v) => v.status === 'verified' || v.lapsed || (v.status === 'resolved' && v.tool !== 'gitleaks')).map((v) => v.id);
  const fresh = seen.filter((v) => v.isNew).map((v) => v.id);
  await tx.query(`UPDATE vulnerabilities SET status = 'reopened', verified_by = NULL, accepted_until = NULL WHERE id = ANY($1::uuid[])`, [back]);
  // Not found any more. Reading files is certain. Pages are not: only what somebody said is repaired is checked off, and only by a scan of the same
  // kind that came to its end and did not leave out the page.
  const { rows: gone } = await tx.query<{ id: string }>(
    `UPDATE vulnerabilities v SET status = 'verified', verified_by = $2, accepted_until = NULL FROM security_scans last
     WHERE v.project_id = $1 AND v.scope = $3 AND v.last_scan_id <> $2 AND last.id = v.last_scan_id AND v.tool <> 'gitleaks'
       AND CASE WHEN $4 IN ('repository', 'image') THEN v.status IN ('open', 'confirmed', 'in_progress', 'reopened', 'resolved', 'accepted') ELSE v.status = 'resolved' AND (last.kind = $4 OR (last.kind = 'web' AND $4 = 'web_active')) AND $5::boolean
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v.details->'places', '[]')) p, unnest($6::text[]) x WHERE starts_with(regexp_replace(p->>'url', '^https?://[^/?]+', ''), x)) END
     RETURNING v.id`, [...args, scan.kind, report.summary['complete'] !== false, scan.exclude ?? []]);
  await tx.query(
    `INSERT INTO vulnerability_events (vulnerability_id, project_id, scan_id, status, note)
     SELECT id, $1::uuid, $2::uuid, 'open', 'Found' FROM unnest($3::uuid[]) id UNION ALL SELECT id, $1::uuid, $2::uuid, 'reopened', 'Found again' FROM unnest($4::uuid[]) id
     UNION ALL SELECT id, $1::uuid, $2::uuid, 'verified', 'This scan looked again and did not find it any more' FROM unnest($5::uuid[]) id`, [owner.project_id, scan.id, fresh, back, gone.map((g) => g.id)]);

  if (report.components) {
    await tx.query('DELETE FROM security_components WHERE project_id = $1 AND scope = $2', [owner.project_id, scan.scope]);
    await tx.query(
      `INSERT INTO security_components (project_id, scan_id, scope, name, version, kind, licences, purl)
       SELECT DISTINCT ON (purl) $1::uuid, $2::uuid, $3::text, name, coalesce(version, ''), coalesce(kind, ''), ARRAY(SELECT jsonb_array_elements_text(coalesce(licences, '[]'))), purl
       FROM jsonb_to_recordset($4::jsonb) AS c(name text, version text, kind text, licences jsonb, purl text) WHERE name IS NOT NULL AND purl IS NOT NULL ORDER BY purl`, [...args, clean(report.components)]);
  }

  const { rows: [policy] } = await tx.query<{ fail_on: string }>(`SELECT coalesce((SELECT fail_on FROM security_policies WHERE project_id = $1), 'high') AS fail_on`, [owner.project_id]);
  const bad = SEVERITIES.slice(SEVERITIES.indexOf(policy!.fail_on as typeof SEVERITIES[number])).reverse();
  const { rows: open } = await tx.query<{ severity: string; n: number }>(`SELECT severity, count(*)::int AS n FROM vulnerabilities WHERE project_id = $1 AND last_scan_id = $2 AND status IN ${OPEN} GROUP BY severity`, args.slice(0, 2));
  const of = (severity: string) => open.find((o) => o.severity === severity)?.n ?? 0;
  const failing = bad.filter((s) => of(s));
  const status = failing.length ? 'failed' : 'passed';
  const total = failing.reduce((n, s) => n + of(s), 0);
  await tx.query(
    `INSERT INTO automation_results (job_id, project_id, key, file_path, title, browser, status, error_message) VALUES ($1, $2, 'policy', '', $3, '', $4, $5)
     ON CONFLICT (job_id, key) DO UPDATE SET status = excluded.status, error_message = excluded.error_message`,
    [owner.id, owner.project_id, `No open finding of severity ${bad.toReversed().join(' or ')}`, status, status === 'failed' ? `${failing.map((s) => `${of(s)} ${s}`).join(', ')} ${total === 1 ? 'finding is' : 'findings are'} open` : '']);
  await tx.query('UPDATE security_scans SET summary = $2 WHERE id = $1', [scan.id, clean({
    ...report.summary, severities: Object.fromEntries(SEVERITIES.map((s) => [s, report.findings.filter((f) => f.severity === s).length])), found: seen.length, new: fresh.length, reopened: back.length, gone: gone.length, components: report.components?.length ?? null, failOn: policy!.fail_on,
  })]);
  return status;
}
