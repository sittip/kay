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
  DATABASE_STATEMENT_TIMEOUT_MS: number;
  CORS_ORIGINS: string;
  SUPABASE_URL?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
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
  DATABASE_STATEMENT_TIMEOUT_MS: Joi.number().integer().min(1000).default(30000),
  CORS_ORIGINS: Joi.string().allow('').default(''),
  SUPABASE_URL: Joi.string().uri().allow('').optional(),
  SUPABASE_JWT_SECRET: Joi.string().allow('').optional(),
  SUPABASE_SERVICE_ROLE_KEY: Joi.string().allow('').optional(),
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
