// File: backend/src/config/env.validation.ts
// Validates process.env at startup: the app refuses to boot with a bad configuration.
import * as Joi from 'joi';

export interface EnvironmentVariables {
  NODE_ENV: 'development' | 'test' | 'staging' | 'production';
  PORT: number;
  LOG_LEVEL: 'error' | 'warn' | 'log' | 'debug' | 'verbose';
  DATABASE_URL: string;
  DATABASE_POOL_MAX: number;
  DATABASE_SSL: boolean;
  DATABASE_SSL_CA?: string;
  DATABASE_STATEMENT_TIMEOUT_MS: number;
  CORS_ORIGINS: string;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_JWT_AUDIENCE: string;
  SUPABASE_JWT_ISSUER?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_INVITE_REDIRECT_URL?: string;
  SUPABASE_STORAGE_BUCKET: string;
  AUTH_LINK_BY_EMAIL: boolean;
  THROTTLE_TTL_MS: number;
  THROTTLE_LIMIT: number;
  THROTTLE_IP_LIMIT: number;
  TRUST_PROXY: boolean;
  REPORT_SYNC_MAX_ROWS: number;
  REPORT_PDF_MAX_ROWS: number;
  REPORT_XLSX_MAX_ROWS: number;
  REPORT_JOB_TTL_HOURS: number;
  SWAGGER_ENABLED: boolean;
  ACCESS_LOG: boolean;
  BODY_LIMIT: string;
}

export const envValidationSchema = Joi.object<EnvironmentVariables>({
  NODE_ENV: Joi.string().valid('development', 'test', 'staging', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  LOG_LEVEL: Joi.string().valid('error', 'warn', 'log', 'debug', 'verbose').default('log'),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  DATABASE_POOL_MAX: Joi.number().integer().min(1).max(100).default(10),
  DATABASE_SSL: Joi.boolean().default(false),
  // PEM of an extra CA to trust (Supabase's root CA); \n escapes allowed for one-line env values
  DATABASE_SSL_CA: Joi.string().allow('').optional(),
  DATABASE_STATEMENT_TIMEOUT_MS: Joi.alternatives(Joi.number().valid(0), Joi.number().integer().min(1000)).default(30000), // 0 = not sent (transaction poolers)
  CORS_ORIGINS: Joi.string().allow('').default(''),
  SUPABASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .when('NODE_ENV', { is: 'production', then: Joi.required().invalid('') }),
  // Legacy HS256 projects: the JWT secret. Projects with asymmetric signing keys verify via JWKS (SUPABASE_URL).
  SUPABASE_JWT_SECRET: Joi.string().allow('').min(32).optional(),
  SUPABASE_JWT_AUDIENCE: Joi.string().default('authenticated'),
  SUPABASE_JWT_ISSUER: Joi.string().uri().allow('').optional(),
  SUPABASE_SERVICE_ROLE_KEY: Joi.string().allow('').optional(),
  SUPABASE_INVITE_REDIRECT_URL: Joi.string().uri().allow('').optional(),
  // Private Supabase Storage bucket for attachments (product images, documents). Create it in the dashboard.
  SUPABASE_STORAGE_BUCKET: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9._-]{1,62}$/)
    .default('iams-files'),
  // Link a Supabase login to a pre-provisioned users row with the same e-mail on first sign-in.
  // Requires "Confirm email" enabled in Supabase Auth.
  AUTH_LINK_BY_EMAIL: Joi.boolean().default(true),
  THROTTLE_TTL_MS: Joi.number().integer().min(1000).default(60000),
  THROTTLE_LIMIT: Joi.number().integer().min(1).default(300),
  // Per client IP (an office NAT carries many users): see common/throttle/throttle-trackers.ts.
  THROTTLE_IP_LIMIT: Joi.number().integer().min(1).default(3000),
  TRUST_PROXY: Joi.boolean().default(false),
  // Reports: exports above REPORT_SYNC_MAX_ROWS must go through a background job (POST /reports/jobs).
  REPORT_SYNC_MAX_ROWS: Joi.number().integer().min(1).default(5000),
  REPORT_PDF_MAX_ROWS: Joi.number().integer().min(1).default(10000),
  REPORT_XLSX_MAX_ROWS: Joi.number().integer().min(1).max(1000000).default(200000),
  REPORT_JOB_TTL_HOURS: Joi.number().integer().min(1).max(720).default(24),
  // Swagger UI + /api/docs-json: on by default except in production (the API surface is not advertised there).
  SWAGGER_ENABLED: Joi.boolean().when('NODE_ENV', { is: 'production', then: Joi.boolean().default(false), otherwise: Joi.boolean().default(true) }),
  // One line per request (request id, method, path without query string, status, duration, user id).
  ACCESS_LOG: Joi.boolean().default(true),
  // Largest JSON / urlencoded request body (file uploads have their own limits).
  BODY_LIMIT: Joi.string()
    .pattern(/^\d+(kb|mb)$/i)
    .default('1mb'),
}).custom((value: EnvironmentVariables, helpers) => {
  // Production must name its browser origins explicitly and verify tokens somehow.
  if (value.NODE_ENV === 'production') {
    const origins = value.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
    if (origins.length === 0 || origins.some((o) => o === '*' || !/^https:\/\//.test(o))) {
      return helpers.message({ custom: 'CORS_ORIGINS must list the https:// origins of the web app in production' });
    }
  }
  return value;
});

export function validateEnv(config: Record<string, unknown>): EnvironmentVariables {
  const { error, value } = envValidationSchema.validate(config, {
    allowUnknown: true,
    abortEarly: false,
    convert: true,
  });
  if (error) {
    throw new Error(`Invalid environment configuration: ${error.details.map((d) => d.message).join('; ')}`);
  }
  return value as EnvironmentVariables;
}
