import type { CashTransaction, Wallet } from '@jtrip/shared-types';
import { cashExchangeSchema, cashMovementSchema, createWalletSchema, updateWalletSchema, type CashExchangeInput, type CashMovementInput, type CreateWalletInput, type UpdateWalletInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { WalletsService } from './wallets.service.js';

@ApiTags('Cash wallet')
@Controller()
export class WalletsController {
  constructor(private readonly wallets: WalletsService) {}

  @Get('trips/:id/wallets')
  @Doc('Your wallets and the shared ones, with balances')
  list(@User() user: AuthUser, @Id() id: string): Promise<Wallet[]> {
    return this.wallets.list(user, id);
  }

  @Post('trips/:id/wallets')
  @Doc('Create a cash wallet (Editor)', { status: 201 })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createWalletSchema) body: CreateWalletInput): Promise<Wallet> {
    return this.wallets.create(user, id, body);
  }

  @Post('trips/:id/wallets/exchange')
  @Doc('Exchange cash into a wallet, from another wallet or from outside', { status: 201 })
  exchange(@User() user: AuthUser, @Id() id: string, @ZBody(cashExchangeSchema) body: CashExchangeInput): Promise<Wallet[]> {
    return this.wallets.exchange(user, id, body);
  }

  @Patch('wallets/:id')
  @Doc('Rename a wallet, or share it with the trip (its owner)')
  update(@User() user: AuthUser, @Id() id: string, @ZBody(updateWalletSchema) body: UpdateWalletInput): Promise<Wallet> {
    return this.wallets.update(user, id, body);
  }

  @Delete('wallets/:id')
  @Doc('Delete an empty wallet (its owner)', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.wallets.remove(user, id);
  }

  @Get('wallets/:id/transactions')
  @Doc('Transactions with the running balance, newest first')
  transactions(@User() user: AuthUser, @Id() id: string): Promise<CashTransaction[]> {
    return this.wallets.transactions(user, id);
  }

  @Post('wallets/:id/transactions')
  @Doc('Deposit or withdraw cash', { status: 201 })
  move(@User() user: AuthUser, @Id() id: string, @ZBody(cashMovementSchema) body: CashMovementInput): Promise<Wallet> {
    return this.wallets.move(user, id, body);
  }

  @Delete('cash-transactions/:id')
  @Doc('Undo a deposit, withdrawal or exchange', { status: 204 })
  removeTransaction(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.wallets.removeTransaction(user, id);
  }
}
