// File: backend/src/database/pool.factory.spec.ts
import { createPool, normalizePem, stripSslParams } from './pool.factory';

describe('pool factory (hosted PostgreSQL options)', () => {
  it('drops TLS parameters from the URL so the ssl option applies', () => {
    expect(stripSslParams('postgres://u:p@db.example.com:6543/postgres?sslmode=require&application_name=x&uselibpqcompat=true')).toBe(
      'postgres://u:p@db.example.com:6543/postgres?application_name=x',
    );
    expect(stripSslParams('not a url')).toBe('not a url');
  });

  it('accepts a PEM with literal \\n escapes from a one-line env value', () => {
    expect(normalizePem('-----BEGIN CERTIFICATE-----\\nAAA\\n-----END CERTIFICATE-----')).toBe('-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----');
    expect(normalizePem('a\nb')).toBe('a\nb');
  });

  it('verifies the server certificate with the extra CA and can skip statement_timeout', async () => {
    const pool = createPool({ connectionString: 'postgres://u@h/db?sslmode=disable', ssl: true, sslCa: 'X\\nY', statementTimeoutMs: 0 });
    const opts = (pool as unknown as { options: Record<string, unknown> }).options;
    expect(opts.ssl).toEqual({ rejectUnauthorized: true, ca: 'X\nY' });
    expect(opts.connectionString).toBe('postgres://u@h/db');
    expect(opts.statement_timeout).toBeUndefined();
    await pool.end();
  });
});
