// File: backend/src/modules/reports/report-jobs.service.ts
// Background report exports. POST /reports/jobs stores a QUEUED job with the requester's warehouse
// scope frozen in it; a worker inside the API process claims jobs one at a time
// (FOR UPDATE SKIP LOCKED, so several API instances can share the table), renders the file and keeps it
// in report_jobs.content until expires_at. Jobs left RUNNING by a crashed process are failed after
// STALE_MINUTES; expired jobs are deleted whenever the worker wakes up.
// Serverless (Vercel): the worker runs inside the request that kicked it, kept alive with waitUntil until
// the function's maxDuration; reading a job that is still QUEUED kicks the worker again.
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { waitUntil } from '@vercel/functions';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../../common/audit/audit.service';
import { AppException } from '../../common/errors/app-exception';
import { ERROR_DEFINITIONS } from '../../common/errors/error-codes';
import type { Locale } from '../../common/i18n/locale';
import type { EnvironmentVariables } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import type { CreateReportJobDto, ExportFormat, ReportJobDto } from './dto/report.dto';
import { isReportKey, REPORTS, type ReportFilters } from './report-definitions';
import type { ReportScope } from './report-scope';
import { pickFilters, ReportsService } from './reports.service';

const STALE_MINUTES = 30;
const LIST_LIMIT = 30;

interface JobRow {
  id: string;
  report_key: string;
  format: ExportFormat;
  params: ReportFilters;
  scope: ReportScope;
  locale: Locale;
  status: string;
  row_count: number | null;
  file_name: string | null;
  file_size: number | null;
  error_code: string | null;
  error_message: string | null;
  created_by: string;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  expires_at: Date;
}

const JOB_COLUMNS = `id, report_key, format, params, scope, locale, status, row_count, file_name, file_size, error_code, error_message,
  created_by, created_at, started_at, finished_at, expires_at`;

@Injectable()
export class ReportJobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReportJobsService.name);
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly reports: ReportsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.kick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    await this.running?.catch(() => undefined);
  }

  async create(user: AuthUser, dto: CreateReportJobDto, locale: Locale): Promise<ReportJobDto> {
    if (!isReportKey(dto.reportKey)) throw new AppException('NOT_FOUND', { details: { report: dto.reportKey } });
    const { def, scope } = this.reports.access(user, dto.reportKey, dto.filters?.warehouseId);
    const filters = pickFilters(def, dto.filters ?? {});
    this.reports.validateFilters(filters);
    const count = await this.reports.count(scope, def, filters, locale);
    const limit = this.reports.maxRows(dto.format);
    if (count > limit) {
      throw new AppException('REPORT_TOO_LARGE', { params: { count, limit }, details: { count, limit, format: dto.format } });
    }
    const ttl = this.config.get('REPORT_JOB_TTL_HOURS', { infer: true });
    const { rows } = await this.db.query<JobRow>(
      `INSERT INTO report_jobs (report_key, format, params, scope, locale, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(hours => $7::int))
       RETURNING ${JOB_COLUMNS}`,
      [def.key, dto.format, JSON.stringify(filters), JSON.stringify(scope), locale, user.id, ttl],
    );
    this.audit.recordSafely({
      action: 'REPORT.EXPORT',
      entityType: 'report_jobs',
      entityId: rows[0].id,
      newValues: { report: def.key, format: dto.format, filters, rows: count, async: true },
      actorId: user.id,
      actorEmail: user.email,
    });
    this.kick();
    return this.toDto(rows[0]);
  }

  async list(user: AuthUser): Promise<ReportJobDto[]> {
    const { rows } = await this.db.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM report_jobs WHERE created_by = $1 AND expires_at > now() ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
      [user.id],
    );
    return rows.map((r) => this.toDto(r));
  }

  async get(user: AuthUser, id: string): Promise<ReportJobDto> {
    const job = await this.find(user, id);
    if (job.status === 'QUEUED') this.kick();
    return this.toDto(job);
  }

  async download(user: AuthUser, id: string): Promise<{ buffer: Buffer; fileName: string; mimeType: string }> {
    const job = await this.find(user, id);
    if (job.status !== 'DONE') throw new AppException('REPORT_JOB_NOT_READY', { details: { status: job.status } });
    const { rows } = await this.db.query<{ content: Buffer; file_name: string; mime_type: string }>(
      'SELECT content, file_name, mime_type FROM report_jobs WHERE id = $1',
      [id],
    );
    if (!rows[0]) throw new AppException('NOT_FOUND');
    return { buffer: rows[0].content, fileName: rows[0].file_name, mimeType: rows[0].mime_type };
  }

  /** Starts the worker loop unless it is already running (then it loops once more). */
  kick(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain()
      .catch((err: unknown) => this.logger.error(`Report worker failed: ${(err as Error).message}`))
      .finally(() => {
        this.running = null;
        if (this.again && !this.stopped) {
          this.again = false;
          this.kick();
        }
      });
    // On Vercel, keep the function alive after the response until the worker is done.
    if (process.env.VERCEL) waitUntil(this.running);
  }

  /** Resolves when the worker is idle (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  // ------------------------------------------------------------------------------------- internals

  private async find(user: AuthUser, id: string): Promise<JobRow> {
    const { rows } = await this.db.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM report_jobs WHERE id = $1 AND created_by = $2 AND expires_at > now()`,
      [id, user.id],
    );
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'report_job', id } });
    return rows[0];
  }

  private async drain(): Promise<void> {
    await this.db.query('DELETE FROM report_jobs WHERE expires_at < now()');
    await this.db.query(
      `UPDATE report_jobs SET status = 'FAILED', error_code = 'INTERRUPTED', error_message = 'The export was interrupted', finished_at = now()
        WHERE status = 'RUNNING' AND started_at < now() - make_interval(mins => ${STALE_MINUTES})`,
    );
    while (!this.stopped) {
      const { rows } = await this.db.query<JobRow & { generated_by: string }>(
        `UPDATE report_jobs j SET status = 'RUNNING', started_at = now()
           FROM users u
          WHERE j.id = (SELECT id FROM report_jobs WHERE status = 'QUEUED' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
            AND u.id = j.created_by
          RETURNING ${JOB_COLUMNS.split(',').map((c) => `j.${c.trim()}`).join(', ')},
                    CASE WHEN j.locale = 'th' THEN COALESCE(u.full_name_th, u.full_name) ELSE u.full_name END AS generated_by`,
      );
      const job = rows[0];
      if (!job) return;
      await this.run(job);
    }
  }

  private async run(job: JobRow & { generated_by: string }): Promise<void> {
    const started = Date.now();
    try {
      if (!isReportKey(job.report_key)) throw new AppException('NOT_FOUND');
      const def = REPORTS[job.report_key];
      const file = await this.reports.generate(job.scope, def, job.params, job.format, job.locale, job.generated_by, this.reports.maxRows(job.format));
      await this.db.query(
        `UPDATE report_jobs SET status = 'DONE', content = $2, file_name = $3, mime_type = $4, file_size = $5, row_count = $6, finished_at = now()
          WHERE id = $1`,
        [job.id, file.buffer, file.fileName, file.mimeType, file.buffer.length, file.rowCount],
      );
      this.logger.log(`Report job ${job.id} (${job.report_key}.${job.format}) done: ${file.rowCount} rows in ${Date.now() - started} ms`);
    } catch (err) {
      const code = err instanceof AppException ? err.code : 'INTERNAL_ERROR';
      const message =
        err instanceof AppException ? ERROR_DEFINITIONS[err.code][job.locale].replace(/\{(\w+)\}/g, (_, k: string) => String(err.params?.[k] ?? '')) : (err as Error).message;
      this.logger.warn(`Report job ${job.id} failed: ${code} ${message}`);
      await this.db.query(
        `UPDATE report_jobs SET status = 'FAILED', error_code = $2, error_message = $3, finished_at = now() WHERE id = $1`,
        [job.id, code, message.slice(0, 1000)],
      );
    }
  }

  private toDto(r: JobRow): ReportJobDto {
    const def = isReportKey(r.report_key) ? REPORTS[r.report_key] : null;
    return {
      id: r.id,
      reportKey: r.report_key,
      title: def ? (r.locale === 'th' ? def.th : def.en) : r.report_key,
      format: r.format,
      status: r.status,
      filters: r.params as Record<string, unknown>,
      rowCount: r.row_count,
      fileName: r.file_name,
      fileSize: r.file_size,
      errorCode: r.error_code,
      errorMessage: r.error_message,
      createdAt: r.created_at.toISOString(),
      startedAt: r.started_at?.toISOString() ?? null,
      finishedAt: r.finished_at?.toISOString() ?? null,
      expiresAt: r.expires_at.toISOString(),
    };
  }
}
