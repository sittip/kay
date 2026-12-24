import type { AuditEntry, Page } from '@jtrip/shared-types';
import { pageQuery, type PageQuery } from '@jtrip/validation';
import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZQuery, type AuthUser } from '../../common/http.js';
import { AuditService } from './audit.service.js';

@ApiTags('Audit log')
@Controller('trips/:id/audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Doc('Who changed what', { description: 'Admins see the whole trip except private records of others; everybody else sees their own actions.' })
  list(@User() user: AuthUser, @Id() id: string, @ZQuery(pageQuery) q: PageQuery): Promise<Page<AuditEntry>> {
    return this.audit.list(user, id, q);
  }
}
