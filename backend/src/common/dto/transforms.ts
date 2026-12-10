// File: backend/src/common/dto/transforms.ts
// class-transformer helpers shared by request DTOs.
import { Transform } from 'class-transformer';

type TransformArgs = { value: unknown };

/** Query-string booleans: only the literals "true"/"false" are accepted (anything else fails @IsBoolean). */
export const toBoolean = ({ value }: TransformArgs) => (value === 'true' ? true : value === 'false' ? false : value);

export const trim = ({ value }: TransformArgs) => (typeof value === 'string' ? value.trim() : value);

export const trimUpper = ({ value }: TransformArgs) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

/** Optional text: trimmed, and "" becomes null (clears the column on PATCH). */
export const emptyToNull = ({ value }: TransformArgs) =>
  typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value;

export const QueryBoolean = () => Transform(toBoolean);
export const Trim = () => Transform(trim);
export const TrimUpper = () => Transform(trimUpper);
export const EmptyToNull = () => Transform(emptyToNull);
