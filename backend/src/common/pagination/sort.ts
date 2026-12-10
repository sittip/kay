// File: backend/src/common/pagination/sort.ts
import { AppException } from '../errors/app-exception';

/**
 * Builds a safe ORDER BY from "field:dir,..." using a whitelist {apiField: sqlExpression}.
 * Unknown fields are rejected (never interpolated). A unique tiebreaker keeps paging stable.
 */
export function buildOrderBy(sort: string | undefined, allowed: Readonly<Record<string, string>>, defaultSort: string, tiebreaker: string): string {
  const spec = sort?.trim() || defaultSort;
  const parts: string[] = [];
  const used = new Set<string>();
  for (const item of spec.split(',')) {
    const [field, dir] = item.split(':');
    const column = Object.prototype.hasOwnProperty.call(allowed, field) ? allowed[field] : undefined;
    if (!column || (dir !== 'asc' && dir !== 'desc')) {
      throw new AppException('VALIDATION_ERROR', {
        details: [{ field: 'sort', messages: [`sort field must be one of: ${Object.keys(allowed).join(', ')}`] }],
      });
    }
    if (used.has(field)) continue;
    used.add(field);
    parts.push(`${column} ${dir.toUpperCase()} NULLS LAST`);
  }
  parts.push(tiebreaker);
  return parts.join(', ');
}

/** Escapes LIKE wildcards so user input is matched literally. */
export function likePattern(search: string): string {
  return `%${search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
