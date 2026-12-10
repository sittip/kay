// File: backend/src/common/errors/validation-exception.factory.ts
import type { ValidationError } from 'class-validator';
import { AppException } from './app-exception';

export interface FieldError {
  field: string;
  messages: string[];
}

/** Flattens nested class-validator errors into [{ field: 'items.0.quantity', messages: [...] }]. */
export function flattenValidationErrors(errors: ValidationError[], parent = ''): FieldError[] {
  const result: FieldError[] = [];
  for (const error of errors) {
    const field = parent ? `${parent}.${error.property}` : error.property;
    if (error.constraints) {
      result.push({ field, messages: Object.values(error.constraints) });
    }
    if (error.children?.length) {
      result.push(...flattenValidationErrors(error.children, field));
    }
  }
  return result;
}

export function validationExceptionFactory(errors: ValidationError[]): AppException {
  return new AppException('VALIDATION_ERROR', { details: flattenValidationErrors(errors) });
}
