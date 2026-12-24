import {
  BUDGET_SCOPES, CURRENCIES, CURRENCY_CODES, DISCOUNT_TYPES, EXPENSE_TYPES, EXPORT_FORMATS, PAYMENT_TYPES, SETTLEMENT_STATUSES, SPLIT_METHODS, TRANSPORT_MODES, TRIP_STATUSES,
} from '@jtrip/shared-types';
import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1, 'Required').max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const uuid = z.uuid();
export const isoDate = z.iso.date().refine((d) => d >= '2000-01-01' && d <= '2100-12-31', 'Date out of range');
const decimal = (int: number, dec: number, what: string) =>
  z.string().trim().regex(new RegExp(`^\\d{1,${int}}(\\.\\d{1,${dec}})?$`), `Enter ${what}, for example 1200${dec ? ' or 99.5' : ''}`);
const positive = (s: z.ZodString) => s.refine((v) => Number(v) > 0, 'Must be above 0');
/** numeric(14,2) holds 12 integer digits; 10 leaves room for conversion. */
export const money = positive(decimal(10, 2, 'an amount'));
export const moneyOrZero = decimal(10, 2, 'an amount');
export const rate = positive(decimal(6, 8, 'a rate'));
export const currency = z.enum(CURRENCY_CODES);
const inCurrency = <T extends { currency: keyof typeof CURRENCIES }>(field: keyof T) => (v: T, ctx: z.RefinementCtx) => {
  const raw = v[field];
  if (typeof raw === 'string' && (raw.split('.')[1]?.length ?? 0) > CURRENCIES[v.currency].minorUnits) {
    ctx.addIssue({ code: 'custom', path: [field as string], message: `${v.currency} amounts have ${CURRENCIES[v.currency].minorUnits || 'no'} decimals` });
  }
};
const requestId = uuid.optional().describe('Send the same id again when retrying: the record is created once');

// ── Auth and profile ─────────────────────────────────────────────────────────────────────────────
export const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(254));
export const password = z.string().min(8, 'Use at least 8 characters').max(72, 'Use at most 72 characters');
export const registerSchema = z.object({ email, password, displayName: text(80) });
export const loginSchema = z.object({ email, password: z.string().min(1, 'Required').max(200) });
export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ accessToken: z.string().min(1).max(8000), password });
export const updateProfileSchema = z.object({ displayName: text(80).optional(), preferredCurrency: currency.optional() });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1, 'Required').max(200), newPassword: password });

// ── Trips ────────────────────────────────────────────────────────────────────────────────────────
const tripFields = {
  name: text(120),
  destination: text(120),
  country: text(80),
  startDate: isoDate,
  endDate: isoDate,
  baseCurrency: currency,
  localCurrency: currency,
  totalBudget: moneyOrZero,
  description: optionalText(2000),
  status: z.enum(TRIP_STATUSES),
};
const tripDates = (v: { startDate?: string | undefined; endDate?: string | undefined }, ctx: z.RefinementCtx) => {
  if (!v.startDate || !v.endDate) return;
  if (v.endDate < v.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'The trip ends before it starts' });
  else if ((Date.parse(v.endDate) - Date.parse(v.startDate)) / 864e5 >= 366) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'A trip can last up to 366 days' });
};
export const createTripSchema = z
  .object({ ...tripFields, country: tripFields.country.default('Japan'), baseCurrency: currency.default('THB'), localCurrency: currency.default('JPY'), totalBudget: moneyOrZero.default('0'), status: tripFields.status.default('PLANNING') })
  .superRefine(tripDates);
export const updateTripSchema = z.object(tripFields).partial().superRefine(tripDates);
export const duplicateTripSchema = z.object({ name: text(120), startDate: isoDate });
export const tripRateSchema = z
  .object({ rate: rate.optional().describe('Units of base currency for 1 unit of local currency'), useMarketRate: z.boolean().default(false), locked: z.boolean() })
  .refine((v) => !(v.rate && v.useMarketRate), { path: ['rate'], message: 'Give a rate or use the market rate, not both' });

// ── Members ──────────────────────────────────────────────────────────────────────────────────────
const inviteRole = z.enum(['ADMIN', 'EDITOR', 'VIEWER']);
export const createInvitationSchema = z
  .object({ email: email.optional().describe('Leave out to create an open link'), role: inviteRole, maxUses: z.int().min(1).max(50).default(1), expiresInDays: z.int().min(1).max(30).default(7) })
  .refine((v) => v.email || v.role !== 'ADMIN', { path: ['role'], message: 'An open link can only grant Editor or Viewer' });
export const updateMemberSchema = z.object({ role: inviteRole });
export const transferOwnershipSchema = z.object({ memberId: uuid });

// ── Categories, payment methods, budgets ─────────────────────────────────────────────────────────
export const categorySchema = z.object({ name: text(60) });
export const paymentMethodSchema = z.object({ name: text(60), type: z.enum(PAYMENT_TYPES) });
export const createBudgetSchema = z
  .object({ scope: z.enum(BUDGET_SCOPES), categoryId: uuid.nullish(), amount: moneyOrZero, notes: optionalText(500) })
  .refine((v) => v.scope !== 'CATEGORY' || v.categoryId, { path: ['categoryId'], message: 'Choose a category' });
export const updateBudgetSchema = z.object({ amount: moneyOrZero.optional(), notes: optionalText(500).optional() });

// ── Expenses ─────────────────────────────────────────────────────────────────────────────────────
const participant = z.object({ memberId: uuid, amount: money.optional(), percentage: decimal(3, 2, 'a percentage').optional() });
const expenseFields = z.object({
  name: text(160),
  categoryId: uuid,
  expenseDate: isoDate,
  amount: money,
  currency,
  exchangeRate: rate.nullish().describe('Leave out to use the trip rate, or the market rate of the expense date'),
  paidBy: uuid.describe('Trip member id'),
  paymentMethodId: uuid,
  walletId: uuid.nullish().describe('Cash wallet to take the money from'),
  type: z.enum(EXPENSE_TYPES),
  splitMethod: z.enum(SPLIT_METHODS),
  participants: z.array(participant).max(100).default([]),
  notes: optionalText(2000),
  clientRequestId: requestId,
});
const splitRules = (v: { type: string; splitMethod: string; participants: unknown[] }, ctx: z.RefinementCtx) => {
  if (v.type === 'SHARED' && !v.participants.length) ctx.addIssue({ code: 'custom', path: ['participants'], message: 'Choose who shares this expense' });
};
export const createExpenseSchema = expenseFields.superRefine(inCurrency('amount')).superRefine(splitRules);
export const updateExpenseSchema = expenseFields.omit({ clientRequestId: true }).extend({ version: z.int().min(1).describe('Version you edited; a newer one on the server answers 409') }).superRefine(inCurrency('amount')).superRefine(splitRules);
export const voidExpenseSchema = z.object({ reason: text(300) });
export const refundExpenseSchema = z.object({ amount: money, expenseDate: isoDate, notes: optionalText(2000), clientRequestId: requestId });

const transport = { mode: z.enum(TRANSPORT_MODES), provider: optionalText(120), origin: optionalText(120), destination: optionalText(120) };
export const createTransportSchema = expenseFields.omit({ categoryId: true, name: true }).extend({ name: z.string().trim().max(160).optional(), ...transport }).superRefine(inCurrency('amount')).superRefine(splitRules);
export const updateTransportSchema = z.object(transport);

const page = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };
const scope = {
  from: isoDate.optional(), to: isoDate.optional(), memberId: uuid.optional().describe('Paid by'), categoryId: uuid.optional(), type: z.enum(EXPENSE_TYPES).optional(),
};
export const filterQuery = z.object(scope);
export const expenseQuery = z.object({
  ...scope, ...page,
  search: z.string().trim().max(100).optional(),
  paymentMethodId: uuid.optional(),
  status: z.enum(['ACTIVE', 'VOIDED']).optional(),
  sort: z.enum(['date', 'amount', 'name', 'created']).default('date'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export const pageQuery = z.object(page);
export const exportQuery = z.object({ ...scope, format: z.enum(EXPORT_FORMATS) });

// ── Settlements ──────────────────────────────────────────────────────────────────────────────────
export const createSettlementSchema = z
  .object({ fromMemberId: uuid, toMemberId: uuid, amount: money, currency, exchangeRate: rate.nullish(), settledOn: isoDate, paymentMethodId: uuid.nullish(), notes: optionalText(500), clientRequestId: requestId })
  .refine((v) => v.fromMemberId !== v.toMemberId, { path: ['toMemberId'], message: 'Choose two different travelers' })
  .superRefine(inCurrency('amount'));
export const settlementQuery = z.object({ status: z.enum(SETTLEMENT_STATUSES).optional() });

// ── Currency ─────────────────────────────────────────────────────────────────────────────────────
export const rateQuery = z.object({ from: currency, to: currency, date: isoDate.optional(), tripId: uuid.optional() }).refine((v) => v.from !== v.to, { path: ['to'], message: 'Choose two different currencies' });
export const rateHistoryQuery = rateQuery;
export const createRateSchema = z.object({ tripId: uuid, from: currency, to: currency, rate, date: isoDate }).refine((v) => v.from !== v.to, { path: ['to'], message: 'Choose two different currencies' });

// ── Cash wallet ──────────────────────────────────────────────────────────────────────────────────
export const createWalletSchema = z.object({ name: text(60), currency, initialBalance: moneyOrZero.default('0'), isShared: z.boolean().default(false), date: isoDate }).superRefine(inCurrency('initialBalance'));
export const updateWalletSchema = z.object({ name: text(60).optional(), isShared: z.boolean().optional() });
export const cashMovementSchema = z.object({ type: z.enum(['DEPOSIT', 'WITHDRAWAL']), amount: money, date: isoDate, notes: optionalText(500), clientRequestId: requestId });
export const cashExchangeSchema = z
  .object({
    toWalletId: uuid, toAmount: money.describe('Received, in the currency of the target wallet'),
    fromWalletId: uuid.nullish().describe('Leave out when the money came from outside the app'), fromCurrency: currency.optional(), fromAmount: money,
    date: isoDate, notes: optionalText(500), clientRequestId: requestId,
  })
  .refine((v) => v.fromWalletId || v.fromCurrency, { path: ['fromCurrency'], message: 'Choose the currency you paid with' })
  .refine((v) => v.fromWalletId !== v.toWalletId, { path: ['toWalletId'], message: 'Choose two different wallets' });

// ── Shopping ─────────────────────────────────────────────────────────────────────────────────────
export const shoppingItemSchema = z
  .object({
    productName: text(160), store: optionalText(120), quantity: z.int().min(1).max(999).default(1), unitPrice: money,
    discountType: z.enum(DISCOUNT_TYPES).default('NONE'), discountValue: moneyOrZero.default('0'), taxRate: decimal(3, 2, 'a tax rate').default('10'),
    priceIncludesTax: z.boolean().default(true), taxFree: z.boolean().default(false), currency, exchangeRate: rate.nullish(),
  })
  .superRefine(inCurrency('unitPrice'))
  .superRefine((v, ctx) => {
    if (v.discountType === 'PERCENT' && Number(v.discountValue) > 100) ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'At most 100%' });
    if (v.discountType === 'AMOUNT') inCurrency<typeof v>('discountValue')(v, ctx);
    if (Number(v.taxRate) > 100) ctx.addIssue({ code: 'custom', path: ['taxRate'], message: 'At most 100%' });
  });
export const purchaseItemSchema = z.object({ expenseDate: isoDate, paymentMethodId: uuid, walletId: uuid.nullish() });

export type RegisterInput = z.output<typeof registerSchema>;
export type LoginInput = z.output<typeof loginSchema>;
export type ForgotPasswordInput = z.output<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.output<typeof resetPasswordSchema>;
export type UpdateProfileInput = z.output<typeof updateProfileSchema>;
export type ChangePasswordInput = z.output<typeof changePasswordSchema>;
export type CreateTripInput = z.output<typeof createTripSchema>;
export type UpdateTripInput = z.output<typeof updateTripSchema>;
export type DuplicateTripInput = z.output<typeof duplicateTripSchema>;
export type TripRateInput = z.output<typeof tripRateSchema>;
export type CreateInvitationInput = z.output<typeof createInvitationSchema>;
export type UpdateMemberInput = z.output<typeof updateMemberSchema>;
export type TransferOwnershipInput = z.output<typeof transferOwnershipSchema>;
export type CategoryInput = z.output<typeof categorySchema>;
export type PaymentMethodInput = z.output<typeof paymentMethodSchema>;
export type CreateBudgetInput = z.output<typeof createBudgetSchema>;
export type UpdateBudgetInput = z.output<typeof updateBudgetSchema>;
export type CreateExpenseInput = z.output<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.output<typeof updateExpenseSchema>;
export type VoidExpenseInput = z.output<typeof voidExpenseSchema>;
export type RefundExpenseInput = z.output<typeof refundExpenseSchema>;
export type CreateTransportInput = z.output<typeof createTransportSchema>;
export type UpdateTransportInput = z.output<typeof updateTransportSchema>;
export type FilterQuery = z.output<typeof filterQuery>;
export type ExpenseQuery = z.output<typeof expenseQuery>;
export type PageQuery = z.output<typeof pageQuery>;
export type ExportQuery = z.output<typeof exportQuery>;
export type CreateSettlementInput = z.output<typeof createSettlementSchema>;
export type SettlementQuery = z.output<typeof settlementQuery>;
export type RateQuery = z.output<typeof rateQuery>;
export type CreateRateInput = z.output<typeof createRateSchema>;
export type CreateWalletInput = z.output<typeof createWalletSchema>;
export type UpdateWalletInput = z.output<typeof updateWalletSchema>;
export type CashMovementInput = z.output<typeof cashMovementSchema>;
export type CashExchangeInput = z.output<typeof cashExchangeSchema>;
export type ShoppingItemInput = z.output<typeof shoppingItemSchema>;
export type PurchaseItemInput = z.output<typeof purchaseItemSchema>;
