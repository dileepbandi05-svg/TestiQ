import { Injectable } from '@nestjs/common';
import { Db } from '../db/db.service.js';
import { AiEngine } from './engine.js';
import { hideSecrets } from './redact.js';

export const ENTITY_TYPES = ['requirement', 'test_case', 'defect', 'script', 'page'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export interface Match { type: EntityType; id: string; label: string; title: string; content: string; similarity: number }

const BATCH = 32;

/** Search by meaning over the records of one project, with the rights of the person who searches. */
@Injectable()
export class Knowledge {
  constructor(private readonly db: Db, private readonly engine: AiEngine) {}

  async search(userId: string, projectId: string, text: string, types: readonly EntityType[], limit: number, options: { asDocument?: boolean; except?: string } = {}): Promise<Match[]> {
    await this.refresh(userId, projectId, types);
    const { vectors: [vector] } = await this.engine.embed([hideSecrets(text)], !options.asDocument);
    return this.db.as(userId, async (tx) => (await tx.query<Match>(
      `SELECT k.entity_type AS type, k.entity_id AS id, k.label, k.title, k.content, round((1 - (e.embedding <=> $3::vector))::numeric, 3)::float8 AS similarity
       FROM ai_embeddings e JOIN ai_knowledge k ON k.entity_type = e.entity_type AND k.entity_id = e.entity_id
       WHERE e.project_id = $1 AND k.project_id = $1 AND e.entity_type = ANY($2) AND e.entity_id IS DISTINCT FROM $4::uuid
       ORDER BY e.embedding <=> $3::vector, k.entity_id LIMIT $5`, [projectId, types, `[${vector!.join(',')}]`, options.except ?? null, limit])).rows);
  }

  /** Embeds what is new or changed since the last search, and forgets what is gone. */
  async refresh(userId: string, projectId: string, types: readonly EntityType[]): Promise<void> {
    await this.db.as(userId, (tx) => tx.query(
      `DELETE FROM ai_embeddings e WHERE e.project_id = $1 AND e.entity_type = ANY($2)
         AND NOT EXISTS (SELECT 1 FROM ai_knowledge k WHERE k.project_id = $1 AND k.entity_type = e.entity_type AND k.entity_id = e.entity_id)`, [projectId, types]));
    for (;;) {
      const stale = await this.db.as(userId, async (tx) => (await tx.query<{ type: string; id: string; content: string; hash: string }>(
        `SELECT k.entity_type AS type, k.entity_id AS id, k.content, md5(k.content) AS hash FROM ai_knowledge k
         LEFT JOIN ai_embeddings e ON e.entity_type = k.entity_type AND e.entity_id = k.entity_id
         WHERE k.project_id = $1 AND k.entity_type = ANY($2) AND e.content_hash IS DISTINCT FROM md5(k.content) LIMIT ${BATCH}`, [projectId, types])).rows);
      if (!stale.length) return;
      const { model, vectors } = await this.engine.embed(stale.map((s) => hideSecrets(s.content)));
      await this.db.as(userId, (tx) => tx.query(
        `INSERT INTO ai_embeddings (entity_type, entity_id, project_id, model, content_hash, embedding)
         SELECT s.type, s.id, $1, $2, s.hash, s.vector::vector FROM jsonb_to_recordset($3::jsonb) AS s(type text, id uuid, hash text, vector text)
         ON CONFLICT (entity_type, entity_id) DO UPDATE SET model = excluded.model, content_hash = excluded.content_hash, embedding = excluded.embedding, updated_at = now()`,
        [projectId, model, JSON.stringify(stale.map((s, i) => ({ type: s.type, id: s.id, hash: s.hash, vector: `[${vectors[i]!.join(',')}]` })))]));
      if (stale.length < BATCH) return;
    }
  }
}
