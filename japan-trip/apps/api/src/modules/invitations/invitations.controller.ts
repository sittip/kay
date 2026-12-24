import type { CreatedInvitation, Invitation, InvitationPreview } from '@jtrip/shared-types';
import { createInvitationSchema, type CreateInvitationInput } from '@jtrip/validation';
import { Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, PerMinute, User, ZBody, type AuthUser } from '../../common/http.js';
import { InvitationsService } from './invitations.service.js';

@ApiTags('Invitations')
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get('trips/:id/invitations')
  @Doc('Invitations of a trip (Admin)')
  list(@User() user: AuthUser, @Id() id: string): Promise<Invitation[]> {
    return this.invitations.list(user, id);
  }

  @Post('trips/:id/invitations')
  @PerMinute(30)
  @Doc('Invite by email, or create an open link (Admin)', { status: 201, description: 'The link is returned once; only its hash is stored.' })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createInvitationSchema) body: CreateInvitationInput): Promise<CreatedInvitation> {
    return this.invitations.create(user, id, body);
  }

  @Delete('trips/:id/invitations/:invitationId')
  @Doc('Withdraw an invitation (Admin)', { status: 204 })
  revoke(@User() user: AuthUser, @Id() id: string, @Id('invitationId') invitationId: string): Promise<void> {
    return this.invitations.revoke(user, id, invitationId);
  }

  @Get('invitations')
  @Doc('Open invitations sent to your email address')
  mine(@User() user: AuthUser): Promise<InvitationPreview[]> {
    return this.invitations.mine(user);
  }

  @Post('invitations/by-id/:id/accept')
  @Doc('Accept an invitation from your list')
  acceptById(@User() user: AuthUser, @Id() id: string): Promise<{ tripId: string }> {
    return this.invitations.accept(user, { id });
  }

  @Post('invitations/by-id/:id/reject')
  @Doc('Decline an invitation from your list', { status: 204 })
  rejectById(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.invitations.reject(user, { id });
  }

  @Get('invitations/:token')
  @Doc('See what an invitation link is for')
  preview(@User() user: AuthUser, @Param('token') token: string): Promise<InvitationPreview> {
    return this.invitations.preview(user, token);
  }

  @Post('invitations/:token/accept')
  @Doc('Accept an invitation link')
  accept(@User() user: AuthUser, @Param('token') token: string): Promise<{ tripId: string }> {
    return this.invitations.accept(user, { token });
  }

  @Post('invitations/:token/reject')
  @Doc('Decline an invitation link', { status: 204 })
  reject(@User() user: AuthUser, @Param('token') token: string): Promise<void> {
    return this.invitations.reject(user, { token });
  }
}
