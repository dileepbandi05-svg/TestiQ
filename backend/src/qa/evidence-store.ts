import { BadRequestException, Inject, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { CONFIG, type AppConfig } from '../config.js';
import type { Tx } from '../db/db.service.js';

/** Multer options of every evidence upload. */
export const UPLOAD = { dest: join(tmpdir(), 'qorvex-uploads'), limits: { fileSize: 100_000_000, files: 1 } };

/** Type by extension, confirmed by content where the format has a signature. HTML and SVG are not accepted because they can run scripts. */
const TYPES: Record<string, { type: string; matches?: (head: Buffer) => boolean }> = {
  '.png': { type: 'image/png', matches: (h) => h.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  '.jpg': { type: 'image/jpeg', matches: (h) => h.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  '.jpeg': { type: 'image/jpeg', matches: (h) => h.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  '.webp': { type: 'image/webp', matches: (h) => h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP' },
  '.mp4': { type: 'video/mp4', matches: (h) => h.toString('latin1', 4, 8) === 'ftyp' },
  '.webm': { type: 'video/webm', matches: (h) => h.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')) },
  '.pdf': { type: 'application/pdf', matches: (h) => h.toString('latin1', 0, 5) === '%PDF-' },
  '.zip': { type: 'application/zip', matches: (h) => h.toString('latin1', 0, 4) === 'PK\u0003\u0004' },
  '.txt': { type: 'text/plain' }, '.log': { type: 'text/plain' }, '.json': { type: 'application/json' }, '.har': { type: 'application/json' },
};

export function evidenceType(fileName: string, head: Buffer): string {
  const known = TYPES[extname(fileName).toLowerCase()];
  if (!known) throw new BadRequestException(`This file type is not accepted. Use ${Object.keys(TYPES).join(' ')}`);
  if (known.matches ? !known.matches(head) : head.includes(0)) throw new BadRequestException('The content of the file does not match its extension.');
  return known.type;
}

export interface EvidenceOwner {
  executionId?: string; stepPosition?: number; defectId?: string; jobId?: string;
}

/** Private files on disk, described by rows in test_evidence. */
@Injectable()
export class EvidenceStore {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /** Checks an uploaded file and stores it inside the transaction `write` opens. Nothing is left behind on failure. */
  async save(
    projectId: string, userId: string, owner: EvidenceOwner, file: Express.Multer.File,
    write: (work: (tx: Tx, resultId?: string) => Promise<{ id: string; fileName: string }>) => Promise<{ id: string }>,
  ): Promise<{ id: string }> {
    let stored: string | undefined;
    try {
      if (!file.size) throw new BadRequestException('The file is empty.');
      // Browsers send UTF-8 names, which the multipart parser reads as latin1.
      const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\u0000-\u001f/\\]/g, '_').slice(-255);
      const contentType = evidenceType(fileName, await readHead(file.path));
      const hash = createHash('sha256');
      await pipeline(createReadStream(file.path), hash);
      const id = randomUUID();
      return await write(async (tx, resultId) => {
        await tx.query(
          `INSERT INTO test_evidence (id, project_id, execution_id, step_position, defect_id, job_id, result_id, file_name, content_type, size_bytes, sha256, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [id, projectId, owner.executionId ?? null, owner.stepPosition ?? null, owner.defectId ?? null, owner.jobId ?? null, resultId ?? null,
            fileName, contentType, file.size, hash.digest('hex'), userId]);
        await mkdir(join(this.config.evidenceDir, projectId), { recursive: true });
        stored = this.path(projectId, id);
        await moveFile(file.path, stored);
        return { id, fileName };
      });
    } catch (error) {
      if (stored) await rm(stored, { force: true });
      throw error;
    } finally {
      await rm(file.path, { force: true });
    }
  }

  async open(projectId: string, id: string, row: { file_name: string; content_type: string }): Promise<StreamableFile> {
    const path = this.path(projectId, id);
    const info = await stat(path).catch(() => { throw new NotFoundException('The evidence file is missing from storage.'); });
    return new StreamableFile(createReadStream(path), {
      type: row.content_type, length: info.size, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
    });
  }

  /** Built only from ids, never from user text. */
  private path(projectId: string, id: string): string {
    return join(this.config.evidenceDir, projectId, id);
  }
}

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The upload folder and the evidence volume are different file systems, so copy next to the target, then rename. */
export async function moveFile(from: string, to: string): Promise<void> {
  await copyFile(from, `${to}.part`);
  await rename(`${to}.part`, to);
}
