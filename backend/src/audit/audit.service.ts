import { Injectable } from '@nestjs/common';
import type { AppRequest } from '../common/http.js';
import { Db, type Tx } from '../db/db.service.js';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string;
  projectId?: string;
  /** Must never contain secrets. */
  details?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: Db) {}

  /** Writes in the caller's transaction, so a change and its audit record commit or fail together. */
  async record(tx: Tx, req: AppRequest, entry: AuditEntry, outcome: 'success' | 'denied' = 'success'): Promise<void> {
    await tx.query(
      `INSERT INTO audit_logs (actor_id, project_id, action, entity_type, entity_id, outcome, details, request_id, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [req.actor.id, entry.projectId ?? null, entry.action, entry.entityType, entry.entityId ?? null, outcome,
        JSON.stringify(entry.details ?? {}), req.requestId, req.ip ?? null]);
  }

  async denied(req: AppRequest, permission: string): Promise<void> {
    await this.db.as(req.actor.id, (tx) => this.record(tx, req, {
      action: 'access.denied', entityType: 'route', details: { method: req.method, path: req.path, permission },
    }, 'denied'));
  }
}
