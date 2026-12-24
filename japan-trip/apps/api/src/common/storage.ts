import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { AppError, invalid, notFound } from './errors.js';

/** Vercel caps request bodies at 4.5 MB. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;
export type FileType = keyof typeof EXT;

/** The type comes from the file's first bytes, never from its name or the browser's Content-Type. */
export function sniff(b: Buffer): FileType | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}
export const typeOfPath = (path: string): FileType => (Object.keys(EXT) as FileType[]).find((t) => path.endsWith(`.${EXT[t]}`)) ?? 'application/pdf';

@Injectable()
export class Storage {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  check(file: Express.Multer.File | undefined, allowPdf: boolean): { data: Buffer; type: FileType } {
    if (!file?.buffer.length) throw new AppError(400, 'FILE_REQUIRED', 'Choose a file');
    const type = sniff(file.buffer);
    if (!type || (type === 'application/pdf' && !allowPdf)) throw invalid('FILE_TYPE', `Use a JPG, PNG or WebP image${allowPdf ? ', or a PDF' : ''}`);
    return { data: file.buffer, type };
  }

  async save(tripId: string, data: Buffer, type: FileType): Promise<string> {
    const path = `${tripId}/${randomUUID()}.${EXT[type]}`;
    if (this.config.STORAGE_DRIVER === 'local') {
      const full = this.local(path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, data);
      return path;
    }
    const upload = () => this.request(`object/${this.config.STORAGE_BUCKET}/${path}`, { method: 'POST', body: new Uint8Array(data), headers: { 'Content-Type': type } });
    let res = await upload();
    if (!res.ok && /bucket not found/i.test(await res.clone().text())) {
      await this.request('bucket', { method: 'POST', body: JSON.stringify({ id: this.config.STORAGE_BUCKET, name: this.config.STORAGE_BUCKET, public: false }), headers: { 'Content-Type': 'application/json' } });
      res = await upload();
    }
    if (!res.ok) throw new Error(`Storage upload failed: ${res.status} ${await res.text()}`);
    return path;
  }

  async read(path: string): Promise<Buffer> {
    if (this.config.STORAGE_DRIVER === 'local') return readFile(this.local(path)).catch(() => Promise.reject(notFound('File')));
    const res = await this.request(`object/authenticated/${this.config.STORAGE_BUCKET}/${path}`);
    if (res.status === 404 || res.status === 400) throw notFound('File');
    if (!res.ok) throw new Error(`Storage download failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async remove(path: string): Promise<void> {
    if (this.config.STORAGE_DRIVER === 'local') return rm(this.local(path), { force: true });
    await this.request(`object/${this.config.STORAGE_BUCKET}/${path}`, { method: 'DELETE' });
  }

  private local(path: string): string {
    const root = resolve(this.config.STORAGE_LOCAL_DIR);
    const full = resolve(root, path);
    if (!full.startsWith(root + sep)) throw notFound('File');
    return full;
  }

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    const key = this.config.SUPABASE_SECRET_KEY!;
    return fetch(`${this.config.SUPABASE_URL}/storage/v1/${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, ...init.headers }, signal: AbortSignal.timeout(20_000) });
  }
}
