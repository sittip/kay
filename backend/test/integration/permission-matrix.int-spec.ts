// File: backend/test/integration/permission-matrix.int-spec.ts
// ASSET HUB Phase 7: every route × every system role. Routes are discovered from the controllers' Nest
// metadata (not a hand-written list), so a new endpoint is covered automatically. For each one the role's
// seeded account calls it with placeholder ids and no body:
//   - role lacks the route's @RequirePermissions / @RequireAnyPermission  -> 403 FORBIDDEN from the guard
//   - role holds it (or the route has no requirement)                    -> never the guard's 403
// (Validation, not-found, warehouse scope and business rules may still answer; those have their own tests.)
// The roles' grants come from role_permissions in the database, i.e. what the guard really reads.
import { randomUUID } from 'node:crypto';
import { INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import request from 'supertest';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY, type PermissionRequirement } from '../../src/common/decorators/auth.decorators';
import { ROLE_CODES, type RoleCode } from '../../src/common/authz/permissions';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ACCOUNT: Record<RoleCode, string> = {
  SUPER_ADMIN: SEED_ADMIN_EMAIL,
  INVENTORY_ADMIN: 'inventory.admin@example.com',
  WAREHOUSE_STAFF: 'staff.bkk@example.com',
  ASSET_OFFICER: 'asset.officer@example.com',
  TECHNICIAN: 'technician@example.com',
  EMPLOYEE: 'somchai@example.com',
  VIEWER: 'viewer@example.com',
};

interface Route {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  isPublic: boolean;
  requirement: PermissionRequirement | undefined;
}

const METHODS: Partial<Record<RequestMethod, Route['method']>> = {
  [RequestMethod.GET]: 'get',
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.PATCH]: 'patch',
  [RequestMethod.DELETE]: 'delete',
};

const join = (...parts: string[]) => '/' + parts.flatMap((p) => p.split('/')).filter(Boolean).join('/');

/** Every controller handler with its HTTP method, full path and the metadata the guards read. */
function discoverRoutes(app: INestApplication): Route[] {
  const reflector = new Reflector();
  const routes: Route[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: unknown[]) => unknown) | null;
      if (!controller) continue;
      const base = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        if (name === 'constructor') continue;
        const handler = controller.prototype[name] as object;
        if (typeof handler !== 'function' || Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        const method = METHODS[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        if (!method) continue;
        const targets = [handler as () => void, controller];
        for (const b of base) {
          for (const p of ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, handler))) {
            routes.push({
              method,
              path: join('api/v1', b, p),
              isPublic: !!reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets),
              requirement: reflector.getAllAndOverride<PermissionRequirement | undefined>(PERMISSIONS_KEY, targets),
            });
          }
        }
      }
    }
  }
  return routes;
}

describe('HTTP: permission matrix (every route × every system role)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  let grants: Map<RoleCode, Set<string>>;
  let routes: Route[];

  beforeAll(async () => {
    db = await createTestDatabase('perm_matrix');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
    routes = discoverRoutes(app);
    const { rows } = await service.query<{ code: RoleCode; permission_code: string }>(
      `SELECT r.code, rp.permission_code FROM roles r JOIN role_permissions rp ON rp.role_id = r.id WHERE r.code = ANY($1)`,
      [ROLE_CODES],
    );
    grants = new Map(ROLE_CODES.map((r) => [r, new Set(rows.filter((x) => x.code === r).map((x) => x.permission_code))]));
  });

  afterAll(async () => {
    // Calls that a role may make (with empty bodies / unknown ids) must not have left inconsistent stock.
    expect(Object.values(await service.withTransaction((c) => checkIntegrity(c))).every((n) => n === 0)).toBe(true);
    await app?.close();
    await service?.onModuleDestroy();
    await db?.drop();
  });

  it('discovers the API surface', () => {
    expect(routes.length).toBeGreaterThan(100);
    const guarded = routes.filter((r) => !r.isPublic && r.requirement?.permissions.length);
    // Almost everything states a permission; the rest are self-service (profile, notifications, auth).
    expect(guarded.length / routes.filter((r) => !r.isPublic).length).toBeGreaterThan(0.85);
    // Every permission named on a route exists in the catalogue.
    const known = new Set([...grants.get('SUPER_ADMIN')!]);
    const unknown = guarded.flatMap((r) => r.requirement!.permissions).filter((p) => !known.has(p));
    expect(unknown).toEqual([]);
  });

  it.each(ROLE_CODES)('%s: the guard allows exactly the routes its permissions cover', async (role) => {
    const mine = grants.get(role)!;
    const token = await tokenFor(ACCOUNT[role]);
    const mismatches: string[] = [];
    let denied = 0;
    for (const route of routes.filter((r) => !r.isPublic)) {
      const req = route.requirement;
      const allowed =
        !req || req.permissions.length === 0 || (req.mode === 'all' ? req.permissions.every((p) => mine.has(p)) : req.permissions.some((p) => mine.has(p)));
      const path = route.path.replace(/:[A-Za-z]+/g, () => randomUUID());
      const res = await request(app.getHttpServer())
        [route.method](path)
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', randomUUID());
      const deniedByGuard = res.status === 403 && res.body?.code === 'FORBIDDEN' && Array.isArray(res.body?.details?.required);
      if (deniedByGuard) denied++;
      if (allowed === deniedByGuard) {
        mismatches.push(`${route.method.toUpperCase()} ${route.path} -> ${res.status} ${res.body?.code ?? ''} (expected ${allowed ? 'allowed' : 'denied'})`);
      }
      if (res.status >= 500) mismatches.push(`${route.method.toUpperCase()} ${route.path} -> ${res.status} ${res.body?.code ?? ''} (server error)`);
    }
    expect(mismatches).toEqual([]);
    // The requests really reached the guard: Super Admin is never denied, every other role is denied somewhere.
    if (role === 'SUPER_ADMIN') expect(denied).toBe(0);
    else expect(denied).toBeGreaterThan(0);
    if (process.env.PERMISSION_MATRIX_SUMMARY) console.log(`${role}: ${routes.filter((r) => !r.isPublic).length} routes, denied ${denied}`);
  });
});
