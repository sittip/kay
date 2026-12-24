import type { AuditEntry, Member, Page } from '@jtrip/shared-types';
import { pageQuery, updateMemberSchema, type PageQuery, type UpdateMemberInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, ZQuery, type AuthUser } from '../../common/http.js';
import { AuditService } from '../audit/audit.service.js';
import { MembersService } from './members.service.js';

@ApiTags('Members')
@Controller('trips/:id/members')
export class MembersController {
  constructor(private readonly members: MembersService, private readonly audit: AuditService) {}

  @Get()
  @Doc('Members, including people who left')
  list(@User() user: AuthUser, @Id() id: string): Promise<Member[]> {
    return this.members.list(user, id);
  }

  @Patch(':memberId')
  @Doc('Change a role (Admin)')
  update(@User() user: AuthUser, @Id() id: string, @Id('memberId') memberId: string, @ZBody(updateMemberSchema) body: UpdateMemberInput): Promise<Member> {
    return this.members.changeRole(user, id, memberId, body);
  }

  @Delete(':memberId')
  @Doc('Remove a member (Admin), or leave the trip yourself', { status: 204, description: 'Refused while the member still owes or has to receive money.' })
  remove(@User() user: AuthUser, @Id() id: string, @Id('memberId') memberId: string): Promise<void> {
    return this.members.remove(user, id, memberId);
  }

  @Get(':memberId/activity')
  @Doc('What a member did in this trip (Admin, or your own)')
  activity(@User() user: AuthUser, @Id() id: string, @Id('memberId') memberId: string, @ZQuery(pageQuery) q: PageQuery): Promise<Page<AuditEntry>> {
    return this.audit.list(user, id, q, memberId);
  }
}
