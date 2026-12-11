// File: backend/src/modules/stock/stock-attachments.service.ts
// Files attached to stock documents (invoices, delivery notes, signed issue slips) and to repair requests
// (photos before / after the repair, V3-C) in Supabase Storage.
// Upload flow: request a signed upload URL -> the browser PUTs the file -> confirm: the server
// downloads it, checks size, real type (magic bytes) and checksum, then records the attachment.
import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { DatabaseService } from '../../database/database.service';
import { notFound } from '../master-data/shared';
import { sanitizeFileName, sniffImageMime } from '../products/products.service';
import { StorageService } from '../storage/storage.service';
import { AttachmentDto, AttachmentMimeType, AttachmentUploadRequestDto, AttachmentUploadTicketDto, ConfirmAttachmentDto } from './dto/stock-document.dto';
import { loadStockSettings, type Queryable } from './stock-rules';

export const ATTACHMENT_EXT: Record<AttachmentMimeType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const MIME_BY_EXT = Object.fromEntries(Object.entries(ATTACHMENT_EXT).map(([mime, ext]) => [ext, mime])) as Record<string, AttachmentMimeType>;
const DOWNLOAD_URL_TTL_SECONDS = 600;
const MAX_ATTACHMENTS_PER_DOCUMENT = 20;

/** Detects the real file type from its first bytes; Office files are ZIP containers, told apart by extension. */
export function sniffAttachmentMime(data: Uint8Array, ext: string): AttachmentMimeType | null {
  const image = sniffImageMime(data);
  if (image) return image;
  if (data.length >= 5 && Buffer.from(data.subarray(0, 5)).toString('latin1') === '%PDF-') return 'application/pdf';
  const isZip = data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
  if (isZip && (ext === 'xlsx' || ext === 'docx')) return MIME_BY_EXT[ext];
  return null;
}

interface AttachmentRow {
  id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: string;
  checksum_sha256: string;
  description: string | null;
  tag: 'BEFORE' | 'AFTER' | null;
  uploaded_at: Date;
  uploaded_by: string;
  uploaded_by_name: string;
}

export type AttachmentEntity = 'STOCK_TRANSACTION' | 'REPAIR_REQUEST';

/** Table locked while attaching, audit action prefix and audit key of the owner's number. */
const OWNERS: Record<AttachmentEntity, { table: string; action: string; noKey: string }> = {
  STOCK_TRANSACTION: { table: 'stock_transactions', action: 'STOCK_TRANSACTION', noKey: 'transactionNo' },
  REPAIR_REQUEST: { table: 'repair_requests', action: 'REPAIR', noKey: 'repairNo' },
};

export interface DocumentRef {
  id: string;
  warehouseId: string | null;
  /** Number of the owner (transaction no / repair no) for the audit log. */
  transactionNo: string;
  /** Default STOCK_TRANSACTION. */
  entityType?: AttachmentEntity;
}

@Injectable()
export class StockAttachmentsService {
  private readonly logger = new Logger(StockAttachmentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async listFor(ownerId: string, entityType: AttachmentEntity = 'STOCK_TRANSACTION'): Promise<AttachmentDto[]> {
    const { rows } = await this.db.query<AttachmentRow>(
      `SELECT a.id, a.storage_path, a.file_name, a.mime_type, a.size_bytes::text AS size_bytes, a.checksum_sha256, a.description,
              a.tag, a.uploaded_at, a.uploaded_by, u.full_name AS uploaded_by_name
         FROM attachments a JOIN users u ON u.id = a.uploaded_by
        WHERE a.entity_type = $2 AND a.entity_id = $1 AND a.deleted_at IS NULL
        ORDER BY a.uploaded_at, a.id`,
      [ownerId, entityType],
    );
    return Promise.all(rows.map(async (r) => ({
      id: r.id,
      fileName: r.file_name,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes),
      checksumSha256: r.checksum_sha256,
      description: r.description,
      tag: r.tag,
      uploadedAt: r.uploaded_at.toISOString(),
      uploadedById: r.uploaded_by,
      uploadedByName: r.uploaded_by_name,
      downloadUrl: await this.downloadUrl(r.storage_path),
    })));
  }

  async requestUpload(doc: DocumentRef, dto: AttachmentUploadRequestDto): Promise<AttachmentUploadTicketDto> {
    const settings = await loadStockSettings(this.db);
    if (dto.sizeBytes > settings.attachmentMaxBytes) throw new AppException('PAYLOAD_TOO_LARGE', { details: { maxBytes: settings.attachmentMaxBytes } });
    const entity = doc.entityType ?? 'STOCK_TRANSACTION';
    await this.assertRoom(doc.id, entity);
    const storagePath = `${entity}/${doc.id}/${randomUUID()}.${ATTACHMENT_EXT[dto.mimeType]}`;
    const { uploadUrl } = await this.storage.createSignedUploadUrl(storagePath);
    return { uploadUrl, storagePath, bucket: this.storage.bucket, mimeType: dto.mimeType };
  }

  async confirm(actor: AuthUser, doc: DocumentRef, dto: ConfirmAttachmentDto): Promise<AttachmentDto> {
    const entity = doc.entityType ?? 'STOCK_TRANSACTION';
    const owner = OWNERS[entity];
    const match = new RegExp(
      `^${entity}/${doc.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(pdf|jpg|png|webp|xlsx|docx)$`,
    ).exec(dto.storagePath);
    if (!match) throw new AppException('INVALID_FILE', { details: { reason: 'INVALID_PATH' } });
    const settings = await loadStockSettings(this.db);
    const data = await this.storage.download(dto.storagePath, settings.attachmentMaxBytes);
    if (!data || data.length === 0) throw new AppException('INVALID_FILE', { details: { reason: 'NOT_UPLOADED' } });
    const mime = sniffAttachmentMime(data, match[1]);
    if (!mime || ATTACHMENT_EXT[mime] !== match[1]) {
      await this.storage.remove([dto.storagePath]);
      throw new AppException('INVALID_FILE', { details: { reason: 'TYPE_MISMATCH' } });
    }
    const checksum = createHash('sha256').update(data).digest('hex');

    const id = await this.db.withTransaction(async (client) => {
      // Serialise uploads per document so the per-document limit holds.
      await client.query(`SELECT id FROM ${owner.table} WHERE id = $1 FOR NO KEY UPDATE`, [doc.id]);
      await this.assertRoom(doc.id, entity, client);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO attachments (entity_type, entity_id, bucket, storage_path, file_name, mime_type, size_bytes, checksum_sha256, description, tag, uploaded_by)
         VALUES ($11, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          doc.id,
          this.storage.bucket,
          dto.storagePath,
          sanitizeFileName(dto.fileName),
          mime,
          data.length,
          checksum,
          dto.description ?? null,
          dto.tag ?? null,
          actor.id,
          entity,
        ],
      );
      await this.audit.record(
        {
          action: `${owner.action}.ATTACH`,
          entityType: owner.table,
          entityId: doc.id,
          warehouseId: doc.warehouseId,
          newValues: { attachmentId: rows[0].id, [owner.noKey]: doc.transactionNo, fileName: dto.fileName, mimeType: mime, sizeBytes: data.length, checksum, tag: dto.tag ?? null },
          actorId: actor.id,
        },
        client,
      );
      return rows[0].id;
    });
    const attachment = (await this.listFor(doc.id, entity)).find((a) => a.id === id);
    if (!attachment) throw notFound('attachment', id);
    return attachment;
  }

  /** Soft delete: the stored object is kept as evidence; the row disappears from the document. */
  async remove(actor: AuthUser, doc: DocumentRef, attachmentId: string): Promise<void> {
    const entity = doc.entityType ?? 'STOCK_TRANSACTION';
    const owner = OWNERS[entity];
    await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string; file_name: string; storage_path: string }>(
        `UPDATE attachments SET deleted_at = now(), deleted_by = $3
          WHERE id = $1 AND entity_type = $4 AND entity_id = $2 AND deleted_at IS NULL
          RETURNING id, file_name, storage_path`,
        [attachmentId, doc.id, actor.id, entity],
      );
      if (!rows[0]) throw notFound('attachment', attachmentId);
      await this.audit.record(
        {
          action: `${owner.action}.DETACH`,
          entityType: owner.table,
          entityId: doc.id,
          warehouseId: doc.warehouseId,
          oldValues: { attachmentId, [owner.noKey]: doc.transactionNo, fileName: rows[0].file_name, storagePath: rows[0].storage_path },
          actorId: actor.id,
        },
        client,
      );
    });
  }

  private async assertRoom(ownerId: string, entity: AttachmentEntity, client: Queryable = this.db): Promise<void> {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM attachments WHERE entity_type = $2 AND entity_id = $1 AND deleted_at IS NULL`,
      [ownerId, entity],
    );
    if (rows[0].n >= MAX_ATTACHMENTS_PER_DOCUMENT) {
      throw new AppException('BUSINESS_RULE_VIOLATION', { details: { reason: 'TOO_MANY_ATTACHMENTS', max: MAX_ATTACHMENTS_PER_DOCUMENT } });
    }
  }

  private async downloadUrl(path: string): Promise<string | null> {
    if (!this.storage.isConfigured()) return null;
    try {
      return await this.storage.createSignedUrl(path, DOWNLOAD_URL_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(`Could not sign ${path}: ${(err as Error).message}`);
      return null;
    }
  }
}
