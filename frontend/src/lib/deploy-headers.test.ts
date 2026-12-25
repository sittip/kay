// The security headers must not drift between the two static hosts (vercel.json and Cloudflare's _headers).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('deployment headers', () => {
  it('public/_headers carries every header vercel.json sets on all paths', () => {
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
    const all = vercel.headers.find((h) => h.source === '/(.*)')!.headers;
    const cloudflare = readFileSync('public/_headers', 'utf8');
    expect(all.length).toBeGreaterThan(0);
    for (const h of all) expect(cloudflare).toContain(`\n  ${h.key}: ${h.value}\n`);
  });

  it('no host treats /assets/ (the asset pages) as the folder of built files', () => {
    expect(readFileSync('vite.config.ts', 'utf8')).toContain("assetsDir: 'static'");
    for (const file of ['vercel.json', 'public/_headers', 'nginx/templates/default.conf.template']) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).toContain('/static/');
      expect(text, file).not.toContain('assets/');
    }
  });
});
