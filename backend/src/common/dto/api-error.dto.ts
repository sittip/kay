// File: backend/src/common/dto/api-error.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ERROR_DEFINITIONS, ErrorCode } from '../errors/error-codes';

/** Body of every error response. `code` is stable; `message` is localized (Accept-Language). */
export class ApiErrorDto {
  @ApiProperty({ example: 409 })
  statusCode!: number;

  @ApiProperty({ enum: Object.keys(ERROR_DEFINITIONS), example: 'DUPLICATE_EMAIL' })
  code!: ErrorCode;

  @ApiProperty({ example: 'อีเมลนี้ถูกใช้แล้ว' })
  message!: string;

  @ApiPropertyOptional({
    description: 'Structured details, e.g. field errors for VALIDATION_ERROR',
    example: [{ field: 'email', messages: ['email must be an email'] }],
  })
  details?: unknown;

  @ApiProperty({ example: '0b9c8a3e-6f1d-4c55-9d38-0c0d2c1f6a11' })
  requestId!: string;
}
