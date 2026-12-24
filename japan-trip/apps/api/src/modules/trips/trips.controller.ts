import type { Trip } from '@jtrip/shared-types';
import { createTripSchema, duplicateTripSchema, transferOwnershipSchema, updateTripSchema, type CreateTripInput, type DuplicateTripInput, type TransferOwnershipInput, type UpdateTripInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { sendFile, UploadBody, upload } from '../../common/files.js';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { TripsService } from './trips.service.js';

@ApiTags('Trips')
@Controller('trips')
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Get()
  @Doc('Trips you belong to')
  list(@User() user: AuthUser): Promise<Trip[]> {
    return this.trips.list(user);
  }

  @Post()
  @Doc('Create a trip. You become its owner', { status: 201 })
  create(@User() user: AuthUser, @ZBody(createTripSchema) body: CreateTripInput): Promise<Trip> {
    return this.trips.create(user, body);
  }

  @Get(':id')
  @Doc('One trip')
  get(@User() user: AuthUser, @Id() id: string): Promise<Trip> {
    return this.trips.get(user, id);
  }

  @Patch(':id')
  @Doc('Update trip settings (Admin)')
  update(@User() user: AuthUser, @Id() id: string, @ZBody(updateTripSchema) body: UpdateTripInput): Promise<Trip> {
    return this.trips.update(user, id, body);
  }

  @Delete(':id')
  @Doc('Delete a trip (Owner)', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.trips.remove(user, id);
  }

  @Post(':id/duplicate')
  @Doc('Copy settings, categories and budgets into a new trip', { status: 201 })
  duplicate(@User() user: AuthUser, @Id() id: string, @ZBody(duplicateTripSchema) body: DuplicateTripInput): Promise<Trip> {
    return this.trips.duplicate(user, id, body);
  }

  @Post(':id/transfer-ownership')
  @Doc('Make another member the owner (Owner). You become an admin')
  transfer(@User() user: AuthUser, @Id() id: string, @ZBody(transferOwnershipSchema) body: TransferOwnershipInput): Promise<Trip> {
    return this.trips.transfer(user, id, body);
  }

  @Get(':id/cover')
  @Doc('Cover image', { returns: 'Image bytes' })
  async cover(@User() user: AuthUser, @Id() id: string, @Res() res: Response): Promise<void> {
    sendFile(res, await this.trips.cover(user, id));
  }

  @Put(':id/cover')
  @UseInterceptors(upload())
  @UploadBody()
  @Doc('Replace the cover image (Admin). JPG, PNG or WebP up to 4 MB')
  setCover(@User() user: AuthUser, @Id() id: string, @UploadedFile() file: Express.Multer.File | undefined): Promise<Trip> {
    return this.trips.setCover(user, id, file);
  }

  @Delete(':id/cover')
  @Doc('Remove the cover image (Admin)')
  removeCover(@User() user: AuthUser, @Id() id: string): Promise<Trip> {
    return this.trips.removeCover(user, id);
  }
}
