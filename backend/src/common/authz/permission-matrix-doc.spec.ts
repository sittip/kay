// File: backend/src/common/authz/permission-matrix-doc.spec.ts
// ASSET HUB Phase 7: the permission matrix in docs/asset-hub/04-permission-matrix.md §2 must say exactly what
// ROLE_PERMISSIONS grants (the defaults bootstrap writes to role_permissions), so the document cannot drift.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSIONS, ROLE_CODES, ROLE_PERMISSIONS, type RoleCode } from './permissions';

const DOC = join(__dirname, '..', '..', '..', '..', 'docs', 'asset-hub', '04-permission-matrix.md');
const COLUMNS: Record<string, RoleCode> = {
  SA: 'SUPER_ADMIN',
  INV: 'INVENTORY_ADMIN',
  WH: 'WAREHOUSE_STAFF',
  ASSET: 'ASSET_OFFICER',
  TECH: 'TECHNICIAN',
  EMP: 'EMPLOYEE',
  VIEW: 'VIEWER',
};

/** role -> permissions ticked in the §2 table ("a / b" rows name several permissions; "¹" is a footnote mark). */
function parseMatrix(markdown: string): { grants: Map<RoleCode, Set<string>>; named: string[] } {
  const section = markdown.split(/^## 2\. /m)[1].split(/^## /m)[0];
  const lines = section.split('\n').filter((l) => l.startsWith('|'));
  const header = lines[0].split('|').slice(1, -1).map((c) => c.trim());
  const roles = header.slice(1).map((c) => COLUMNS[c]);
  expect(roles.every(Boolean)).toBe(true);
  const grants = new Map<RoleCode, Set<string>>(roles.map((r) => [r, new Set()]));
  const named: string[] = [];
  for (const line of lines.slice(2)) {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const permissions = cells[0].replace(/[¹²³]/g, '').split('/').map((p) => p.trim()).filter(Boolean);
    named.push(...permissions);
    cells.slice(1).forEach((cell, i) => {
      if (cell === '✓') permissions.forEach((p) => grants.get(roles[i])!.add(p));
    });
  }
  return { grants, named };
}

describe('permission matrix document', () => {
  const { grants, named } = parseMatrix(readFileSync(DOC, 'utf8'));

  it('names every permission once and nothing else', () => {
    expect([...named].sort()).toEqual([...PERMISSIONS].sort());
  });

  it.each(ROLE_CODES)('%s: ticks exactly the default grants', (role) => {
    expect([...grants.get(role)!].sort()).toEqual([...ROLE_PERMISSIONS[role]].sort());
  });
});
