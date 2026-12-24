import { z } from 'zod';

const flag = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const blank = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' ? undefined : v), s);
const url = z.url().transform((u) => u.replace(/\/+$/, ''));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(3000),
    DATABASE_URL: z.string().min(1),
    DATABASE_SSL: flag,
    DATABASE_SSL_CA: blank(z.string().optional()),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
    /** https://<ref>.supabase.co */
    SUPABASE_URL: url,
    /** Only for a self-hosted Auth server that is not behind /auth/v1. */
    SUPABASE_AUTH_URL: blank(url.optional()),
    SUPABASE_PUBLISHABLE_KEY: z.string().default(''),
    /** Server only. Used for Storage and nothing else. */
    SUPABASE_SECRET_KEY: blank(z.string().optional()),
    /** Only for projects that still sign tokens with the shared (HS256) secret. */
    SUPABASE_JWT_SECRET: blank(z.string().min(32).optional()),
    SUPABASE_JWT_ISSUER: blank(z.string().optional()),
    STORAGE_DRIVER: z.enum(['supabase', 'local']).default('supabase'),
    STORAGE_BUCKET: z.string().default('jtrip-files'),
    STORAGE_LOCAL_DIR: z.string().default('./.storage'),
    WEB_URL: url,
    FX_API_URL: blank(url.default('https://api.frankfurter.dev/v1')),
    SMTP_URL: blank(z.string().optional()),
    MAIL_FROM: z.string().default('Japan Trip <no-reply@localhost>'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    SWAGGER_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  })
  .superRefine((c, ctx) => {
    if (c.STORAGE_DRIVER === 'supabase' && !c.SUPABASE_SECRET_KEY) ctx.addIssue({ code: 'custom', path: ['SUPABASE_SECRET_KEY'], message: 'required when STORAGE_DRIVER=supabase' });
  });

export type Config = z.output<typeof schema> & { authUrl: string; issuer: string };
export const CONFIG = Symbol('CONFIG');

/** The names Vercel's Supabase integration uses. Our own names win when both are set. */
const ALIASES = { DATABASE_URL: 'POSTGRES_URL', SUPABASE_PUBLISHABLE_KEY: 'SUPABASE_ANON_KEY', SUPABASE_SECRET_KEY: 'SUPABASE_SERVICE_ROLE_KEY' } as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const named = { ...env };
  for (const [ours, theirs] of Object.entries(ALIASES)) named[ours] ||= env[theirs];
  const r = schema.safeParse(named);
  if (!r.success) throw new Error(`Invalid configuration:\n${r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  const authUrl = r.data.SUPABASE_AUTH_URL ?? `${r.data.SUPABASE_URL}/auth/v1`;
  return { ...r.data, authUrl, issuer: r.data.SUPABASE_JWT_ISSUER ?? authUrl };
}
