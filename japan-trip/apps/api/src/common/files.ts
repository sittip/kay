import { applyDecorators } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import type { Response } from 'express';
import { MAX_UPLOAD_BYTES, type FileType } from './storage.js';

/** One file, in memory, size-limited while it streams in. */
export const upload = () => FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
export const UploadBody = () => applyDecorators(ApiConsumes('multipart/form-data'), ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } }));

const disposition = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** Uploaded content is never allowed to run: no sniffing, no scripts, and PDFs only download. */
export function sendFile(res: Response, f: { data: Buffer; type: FileType; name?: string }): void {
  res.set({
    'Content-Type': f.type,
    'Content-Length': String(f.data.length),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': f.type === 'application/pdf' ? disposition(f.name ?? 'file.pdf') : 'inline',
  });
  res.end(f.data);
}

export function sendDownload(res: Response, data: Buffer, type: string, name: string): void {
  res.set({ 'Content-Type': type, 'Content-Length': String(data.length), 'Content-Disposition': disposition(name) });
  res.end(data);
}
