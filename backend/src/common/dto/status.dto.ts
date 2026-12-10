// File: backend/src/common/dto/status.dto.ts
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

/** Body of PATCH /<resource>/:id/status — master data is deactivated, never deleted. */
export class SetActiveDto {
  @ApiProperty({ example: false })
  @IsBoolean()
  isActive!: boolean;
}
