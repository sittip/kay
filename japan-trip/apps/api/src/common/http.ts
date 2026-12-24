import { applyDecorators, Body, createParamDecorator, HttpCode, Param, ParseUUIDPipe, Query, SetMetadata, type ExecutionContext, type PipeTransform } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from './errors.js';

export interface AuthUser { id: string; email: string; displayName: string; token: string }
export type AuthRequest = Request & { user?: AuthUser };

/** Stricter limit for one endpoint. Test runs lift it; AUTH_RATE_LIMIT_PER_MINUTE covers sign-in there. */
export const PerMinute = (limit: number) => Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1e6 : limit, ttl: 60_000 } });

export const PUBLIC = 'jtrip:public';
export const User = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest<AuthRequest>().user!);
export const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value ?? {});
    if (r.success) return r.data;
    const details = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new AppError(400, 'VALIDATION_FAILED', details[0] ? `${details[0].path ? `${details[0].path}: ` : ''}${details[0].message}` : 'Invalid input', details);
  }
}

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input', target: 'openapi-3.0', unrepresentable: 'any' }) as Record<string, unknown>;
  return rest;
};

/** Validated request body; the same Zod schema documents it in OpenAPI. */
export const ZBody = (schema: z.ZodType): ParameterDecorator => (target, key, index) => {
  Body(new ZodPipe(schema))(target, key, index);
  ApiBody({ schema: jsonSchema(schema) })(target, key!, Object.getOwnPropertyDescriptor(target, key!)!);
};
export const ZQuery = (schema: z.ZodType): ParameterDecorator => (target, key, index) => {
  Query(new ZodPipe(schema))(target, key, index);
  const s = jsonSchema(schema) as { properties?: Record<string, { description?: string }>; required?: string[] };
  for (const [name, prop] of Object.entries(s.properties ?? {})) {
    ApiQuery({ name, required: s.required?.includes(name) ?? false, schema: prop, ...(prop.description ? { description: prop.description } : {}) })(target, key!, Object.getOwnPropertyDescriptor(target, key!)!);
  }
};

const errorSchema = {
  type: 'object',
  required: ['statusCode', 'code', 'message'],
  properties: { statusCode: { type: 'integer' }, code: { type: 'string', example: 'VALIDATION_FAILED' }, message: { type: 'string' }, details: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, message: { type: 'string' } } } } },
};
interface DocOptions { status?: number; public?: boolean; description?: string; returns?: string }
/** Summary, status and the error responses every endpoint shares. `public` also skips authentication. */
export function Doc(summary: string, o: DocOptions = {}) {
  const status = o.status ?? 200;
  const errors = [
    [400, 'Validation failed'], ...(o.public ? [] : [[401, 'Not signed in'], [403, 'Role does not allow this'], [404, 'Not found, or not visible to you']]), [409, 'Conflict'], [422, 'A business rule was broken'], [429, 'Too many requests'],
  ] as [number, string][];
  return applyDecorators(
    HttpCode(status),
    ApiOperation({ summary, ...(o.description ? { description: o.description } : {}) }),
    ApiResponse({ status, description: o.returns ?? (status === 204 ? 'Done' : 'OK') }),
    ...errors.map(([code, description]) => ApiResponse({ status: code, description, schema: errorSchema })),
    ...(o.public ? [SetMetadata(PUBLIC, true)] : [ApiBearerAuth()]),
  );
}
