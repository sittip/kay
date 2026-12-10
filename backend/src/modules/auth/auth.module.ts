// File: backend/src/modules/auth/auth.module.ts
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation';
import { AuthController } from './auth.controller';
import { AuthService, TOKEN_VERIFIER } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { MeService } from './me.service';
import { SupabaseAdminClient } from './supabase-admin.client';
import { supabaseIssuer, supabaseJwksUrl, TokenVerifier } from './token-verifier';

export function createTokenVerifier(config: ConfigService<EnvironmentVariables, true>): TokenVerifier {
  const supabaseUrl = config.get('SUPABASE_URL', { infer: true }) || undefined;
  return new TokenVerifier({
    secret: config.get('SUPABASE_JWT_SECRET', { infer: true }) || undefined,
    jwksUrl: supabaseUrl ? supabaseJwksUrl(supabaseUrl) : undefined,
    audience: config.get('SUPABASE_JWT_AUDIENCE', { infer: true }),
    issuer: config.get('SUPABASE_JWT_ISSUER', { infer: true }) || (supabaseUrl ? supabaseIssuer(supabaseUrl) : undefined),
  });
}

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    { provide: TOKEN_VERIFIER, inject: [ConfigService], useFactory: createTokenVerifier },
    AuthService,
    MeService,
    JwtAuthGuard,
    SupabaseAdminClient,
  ],
  exports: [AuthService, JwtAuthGuard, SupabaseAdminClient, MeService],
})
export class AuthModule {}
