import type { Attachment, Expense, ExpenseDetail, Page } from '@jtrip/shared-types';
import { createExpenseSchema, expenseQuery, refundExpenseSchema, updateExpenseSchema, voidExpenseSchema, type CreateExpenseInput, type ExpenseQuery, type RefundExpenseInput, type UpdateExpenseInput, type VoidExpenseInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { sendFile, upload, UploadBody } from '../../common/files.js';
import { Doc, Id, User, ZBody, ZQuery, type AuthUser } from '../../common/http.js';
import { ExpensesService } from './expenses.service.js';

@ApiTags('Expenses')
@Controller()
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get('trips/:id/expenses')
  @Doc('Search, filter and sort expenses', { description: "Shared expenses and your own personal ones. Other travelers' personal expenses are never returned." })
  list(@User() user: AuthUser, @Id() id: string, @ZQuery(expenseQuery) q: ExpenseQuery): Promise<Page<Expense>> {
    return this.expenses.list(user, id, q);
  }

  @Post('trips/:id/expenses')
  @Doc('Add an expense (Editor)', { status: 201, description: 'The server computes the converted amount and every share. The expense, its shares and the cash movement are saved in one transaction.' })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createExpenseSchema) body: CreateExpenseInput): Promise<ExpenseDetail> {
    return this.expenses.create(user, id, body);
  }

  @Get('expenses/:id')
  @Doc('One expense with shares, receipts and refunds')
  get(@User() user: AuthUser, @Id() id: string): Promise<ExpenseDetail> {
    return this.expenses.get(user, id);
  }

  @Patch('expenses/:id')
  @Doc('Edit an expense (Admin, or the Editor who added or paid it)', { description: 'Send the full expense and the version you loaded. The saved exchange rate stays unless you send another one.' })
  update(@User() user: AuthUser, @Id() id: string, @ZBody(updateExpenseSchema) body: UpdateExpenseInput): Promise<ExpenseDetail> {
    return this.expenses.update(user, id, body);
  }

  @Delete('expenses/:id')
  @Doc('Delete an expense', { status: 204, description: 'Removes it from lists and totals. The audit log keeps it.' })
  remove(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.expenses.remove(user, id);
  }

  @Post('expenses/:id/void')
  @Doc('Void an expense: it stays in the history but no longer counts', { status: 204 })
  void(@User() user: AuthUser, @Id() id: string, @ZBody(voidExpenseSchema) body: VoidExpenseInput): Promise<void> {
    return this.expenses.void(user, id, body);
  }

  @Post('expenses/:id/refund')
  @Doc('Record a full or partial refund', { status: 201 })
  refund(@User() user: AuthUser, @Id() id: string, @ZBody(refundExpenseSchema) body: RefundExpenseInput): Promise<ExpenseDetail> {
    return this.expenses.refund(user, id, body);
  }

  @Post('expenses/:id/attachments')
  @UseInterceptors(upload())
  @UploadBody()
  @Doc('Attach a receipt. JPG, PNG, WebP or PDF up to 4 MB', { status: 201 })
  attach(@User() user: AuthUser, @Id() id: string, @UploadedFile() file: Express.Multer.File | undefined): Promise<Attachment> {
    return this.expenses.addAttachment(user, id, file);
  }

  @Get('attachments/:id')
  @Doc('Receipt file', { returns: 'File bytes' })
  async attachment(@User() user: AuthUser, @Id() id: string, @Res() res: Response): Promise<void> {
    sendFile(res, await this.expenses.attachment(user, id));
  }

  @Delete('attachments/:id')
  @Doc('Remove a receipt', { status: 204 })
  removeAttachment(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.expenses.removeAttachment(user, id);
  }
}
