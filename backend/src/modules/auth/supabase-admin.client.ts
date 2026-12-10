// File: backend/src/modules/auth/supabase-admin.client.ts
// Minimal Supabase Auth admin client (service-role key stays on the server).
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app-exception';
import type { EnvironmentVariables } from '../../config/env.validation';

export interface InviteResult {
  authUserId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class SupabaseAdminClient {
  private readonly logger = new Logger(SupabaseAdminClient.name);

  constructor(private readonly config: ConfigService<EnvironmentVariables, true>) {}

  isConfigured(): boolean {
    return Boolean(this.config.get('SUPABASE_URL', { infer: true }) && this.config.get('SUPABASE_SERVICE_ROLE_KEY', { infer: true }));
  }

  /** Sends a Supabase invitation e-mail and returns the new auth user id. */
  async inviteUserByEmail(email: string, metadata: Record<string, string>): Promise<InviteResult> {
    const baseUrl = this.config.get('SUPABASE_URL', { infer: true });
    const serviceKey = this.config.get('SUPABASE_SERVICE_ROLE_KEY', { infer: true });
    if (!baseUrl || !serviceKey) throw new AppException('SUPABASE_NOT_CONFIGURED');

    const url = new URL(`${baseUrl.replace(/\/+$/, '')}/auth/v1/invite`);
    const redirectTo = this.config.get('SUPABASE_INVITE_REDIRECT_URL', { infer: true });
    if (redirectTo) url.searchParams.set('redirect_to', redirectTo);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, data: metadata }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      this.logger.error(`Supabase invite request failed: ${(err as Error).message}`);
      throw new AppException('INVITE_FAILED', { details: { reason: 'NETWORK_ERROR' } });
    }

    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const reason = String(body.error_code ?? body.code ?? body.error ?? response.status);
      const message = String(body.msg ?? body.message ?? body.error_description ?? '');
      this.logger.warn(`Supabase invite rejected (${response.status}): ${reason} ${message}`);
      throw new AppException('INVITE_FAILED', { details: { status: response.status, reason, message } });
    }
    const id = typeof body.id === 'string' ? body.id : undefined;
    if (!id || !UUID.test(id)) {
      throw new AppException('INVITE_FAILED', { details: { reason: 'UNEXPECTED_RESPONSE' } });
    }
    return { authUserId: id.toLowerCase() };
  }
}
