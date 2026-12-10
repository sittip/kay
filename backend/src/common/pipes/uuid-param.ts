// File: backend/src/common/pipes/uuid-param.ts
import { Param, ParseUUIDPipe } from '@nestjs/common';
import { AppException } from '../errors/app-exception';

/** @UuidParam('id') — a route parameter that must be a UUID (400 VALIDATION_ERROR otherwise, never a DB error). */
export const UuidParam = (name = 'id') =>
  Param(
    name,
    new ParseUUIDPipe({
      exceptionFactory: () => new AppException('VALIDATION_ERROR', { details: [{ field: name, messages: [`${name} must be a UUID`] }] }),
    }),
  );
