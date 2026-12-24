export const TRIP_STATUSES = ['PLANNING', 'ACTIVE', 'COMPLETED', 'ARCHIVED'] as const;
export const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'VIEWER'] as const;
export const BUDGET_SCOPES = ['CATEGORY', 'SHARED', 'INDIVIDUAL'] as const;
export const EXPENSE_TYPES = ['PERSONAL', 'SHARED'] as const;
export const SPLIT_METHODS = ['EQUAL', 'CUSTOM', 'PERCENTAGE', 'INDIVIDUAL'] as const;
export const PAYMENT_TYPES = ['CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'IC_CARD', 'QR_PAYMENT', 'BANK_TRANSFER', 'OTHER'] as const;
export const SETTLEMENT_STATUSES = ['PENDING', 'COMPLETED', 'CANCELLED'] as const;
export const DISCOUNT_TYPES = ['NONE', 'AMOUNT', 'PERCENT'] as const;
export const TRANSPORT_MODES = ['JR_TRAIN', 'SHINKANSEN', 'METRO', 'AIRPORT_TRANSFER', 'BUS', 'TAXI', 'CAR_RENTAL', 'FUEL', 'TOLL', 'PARKING'] as const;
export const REPORT_TYPES = ['summary', 'daily', 'categories', 'members', 'shared', 'budget', 'settlements', 'cash-flow', 'currency'] as const;
export const EXPORT_FORMATS = ['pdf', 'xlsx', 'csv'] as const;

export type TripStatus = (typeof TRIP_STATUSES)[number];
export type Role = (typeof ROLES)[number];
export type BudgetScope = (typeof BUDGET_SCOPES)[number];
export type ExpenseType = (typeof EXPENSE_TYPES)[number];
export type SplitMethod = (typeof SPLIT_METHODS)[number];
export type PaymentType = (typeof PAYMENT_TYPES)[number];
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export type DiscountType = (typeof DISCOUNT_TYPES)[number];
export type TransportMode = (typeof TRANSPORT_MODES)[number];
export type ReportType = (typeof REPORT_TYPES)[number];
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export type RateSource = 'BASE' | 'TRIP' | 'MANUAL' | 'API';
export type CashTxType = 'INITIAL' | 'DEPOSIT' | 'WITHDRAWAL' | 'EXCHANGE_IN' | 'EXCHANGE_OUT' | 'EXPENSE' | 'REFUND';

/** Mirrors jtrip.currencies (an integration test keeps the two equal). */
export const CURRENCIES = {
  JPY: { name: 'Japanese Yen', symbol: '¥', minorUnits: 0 },
  THB: { name: 'Thai Baht', symbol: '฿', minorUnits: 2 },
  USD: { name: 'US Dollar', symbol: '$', minorUnits: 2 },
  EUR: { name: 'Euro', symbol: '€', minorUnits: 2 },
  GBP: { name: 'British Pound', symbol: '£', minorUnits: 2 },
  SGD: { name: 'Singapore Dollar', symbol: 'S$', minorUnits: 2 },
  KRW: { name: 'South Korean Won', symbol: '₩', minorUnits: 0 },
  CNY: { name: 'Chinese Yuan', symbol: 'CN¥', minorUnits: 2 },
  HKD: { name: 'Hong Kong Dollar', symbol: 'HK$', minorUnits: 2 },
  AUD: { name: 'Australian Dollar', symbol: 'A$', minorUnits: 2 },
} as const;
export type Currency = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as [Currency, ...Currency[]];

const RANK: Record<Role, number> = { OWNER: 3, ADMIN: 2, EDITOR: 1, VIEWER: 0 };
export const hasRole = (role: Role, min: Role): boolean => RANK[role] >= RANK[min];

/** Money and rates travel as decimal strings; they are never JSON numbers. */
export type Money = string;

export interface ApiError { statusCode: number; code: string; message: string; details?: { path: string; message: string }[] }
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }

export interface Profile { id: string; email: string; displayName: string; preferredCurrency: Currency }
export interface Session { accessToken: string; expiresAt: number; user: Profile }

export interface Trip {
  id: string; name: string; destination: string; country: string; startDate: string; endDate: string; days: number; nights: number;
  baseCurrency: Currency; localCurrency: Currency; totalBudget: Money; exchangeRate: string | null; rateLocked: boolean; rateLockedAt: string | null;
  description: string | null; hasCover: boolean; status: TripStatus; myRole: Role; myMemberId: string; memberCount: number; spent: Money; updatedAt: string;
}
export interface Member { id: string; userId: string; displayName: string; email: string; role: Role; status: 'ACTIVE' | 'REMOVED'; joinedAt: string }
export interface Invitation { id: string; email: string | null; role: Role; status: string; expired: boolean; maxUses: number; useCount: number; expiresAt: string; createdAt: string }
export interface CreatedInvitation extends Invitation { token: string; url: string; emailSent: boolean }
export interface InvitationPreview { id: string; tripName: string; destination: string; startDate: string; endDate: string; role: Role; invitedBy: string; expiresAt: string }

export interface Category { id: string; tripId: string | null; code: string | null; name: string; icon: string }
export interface PaymentMethod { id: string; tripId: string | null; type: PaymentType; name: string }

export interface Budget { id: string; scope: BudgetScope; categoryId: string | null; categoryName: string | null; amount: Money; actual: Money; remaining: Money; utilization: string | null; notes: string | null }
export interface BudgetOverview {
  overall: { planned: Money; actual: Money; remaining: Money; utilization: string | null };
  allocated: Money;
  budgets: Budget[];
  categories: { categoryId: string; name: string; icon: string; budgetId: string | null; planned: Money; actual: Money; remaining: Money; utilization: string | null }[];
}

export interface Split { memberId: string; displayName: string; percentage: string | null; amount: Money; baseAmount: Money }
export interface Attachment { id: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string }
export interface Expense {
  id: string; tripId: string; kind: 'EXPENSE' | 'REFUND'; refundOfId: string | null; name: string; categoryId: string; categoryName: string; categoryIcon: string;
  expenseDate: string; amount: Money; currency: Currency; exchangeRate: string; rateSource: RateSource; baseAmount: Money; localAmount: Money;
  paidBy: string; paidByName: string; paymentMethodId: string; paymentMethodName: string; walletId: string | null; type: ExpenseType; splitMethod: SplitMethod;
  notes: string | null; status: 'ACTIVE' | 'VOIDED'; voidReason: string | null; version: number; createdBy: string; createdByName: string; createdAt: string; updatedAt: string;
  myShare: Money; refundedAmount: Money; attachmentCount: number; canEdit: boolean;
}
export interface ExpenseDetail extends Expense {
  splits: Split[]; attachments: Attachment[]; refunds: { id: string; name: string; amount: Money; expenseDate: string; status: string }[];
  transport: { id: string; mode: TransportMode; provider: string | null; origin: string | null; destination: string | null } | null;
}

export interface Balance { memberId: string; displayName: string; active: boolean; paid: Money; share: Money; settledOut: Money; settledIn: Money; net: Money; owes: Money; receivable: Money }
export interface Transfer { fromMemberId: string; toMemberId: string; amount: Money }
export interface Settlement {
  id: string; fromMemberId: string; fromName: string; toMemberId: string; toName: string; amount: Money; currency: Currency; exchangeRate: string; baseAmount: Money;
  settledOn: string; status: SettlementStatus; notes: string | null; createdByName: string; createdAt: string; canConfirm: boolean; canCancel: boolean;
}
export interface SettlementOverview { currency: Currency; balances: Balance[]; suggestions: Transfer[]; history: Settlement[]; outstanding: Money }

export interface RateQuote { from: Currency; to: Currency; rate: string; date: string; source: RateSource }
export interface RateRow extends RateQuote { id: string; createdAt: string; createdByName: string | null }

export interface Wallet { id: string; name: string; currency: Currency; isShared: boolean; ownerMemberId: string; ownerName: string; isMine: boolean; balance: Money; baseBalance: Money | null }
export interface CashTransaction {
  id: string; walletId: string; type: CashTxType; amount: Money; description: string; expenseId: string | null; counterCurrency: Currency | null; counterAmount: Money | null;
  exchangeRate: string | null; transactionDate: string; notes: string | null; createdAt: string; balanceAfter: Money; canDelete: boolean;
}

export interface ShoppingItem {
  id: string; productName: string; store: string | null; quantity: number; unitPrice: Money; discountType: DiscountType; discountValue: string; taxRate: string;
  priceIncludesTax: boolean; taxFree: boolean; productTotal: Money; discountTotal: Money; taxAmount: Money; finalPrice: Money; currency: Currency; exchangeRate: string;
  baseAmount: Money; status: 'PLANNED' | 'PURCHASED'; expenseId: string | null;
}
export interface ShoppingOverview {
  items: ShoppingItem[];
  totals: { currency: Currency; productTotal: Money; discountTotal: Money; taxAmount: Money; finalPrice: Money }[];
  budget: { planned: Money; spent: Money; remaining: Money; listed: Money; remainingAfterList: Money } | null;
  listedBase: Money;
}
export interface TransportOverview { totalBase: Money; totalLocal: Money; byMode: { mode: TransportMode; count: number; baseAmount: Money }[]; items: (Expense & { transport: NonNullable<ExpenseDetail['transport']> })[] }

export interface Dashboard {
  baseCurrency: Currency; localCurrency: Currency;
  cards: { totalBudget: Money; totalExpenses: Money; remainingBudget: Money; utilization: string | null; totalLocal: Money; dailyAverage: Money; averageDays: number; cashRemaining: Money; transactionCount: number; outstandingSettlement: Money };
  byCategory: { categoryId: string; name: string; amount: Money }[];
  /** Every day of the trip, or of the chosen range; what falls outside is in outsideDaily. */
  daily: { date: string; amount: Money }[];
  outsideDaily: Money;
  plannedVsActual: { categoryId: string; name: string; planned: Money; actual: Money }[];
  byMember: { memberId: string; name: string; paid: Money; share: Money }[];
  byPaymentMethod: { type: PaymentType; name: string; amount: Money }[];
}

export interface ReportColumn { key: string; label: string; type: 'text' | 'money' | 'number' | 'date' | 'percent' }
export interface Report { type: ReportType; title: string; tripName: string; currency: Currency; columns: ReportColumn[]; rows: Record<string, string | number | null>[]; totals: Record<string, string | number | null> | null; note: string | null }

export interface Notification { id: string; tripId: string | null; type: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string }
export interface AuditEntry { id: string; actorName: string | null; action: 'INSERT' | 'UPDATE' | 'DELETE'; entityType: string; entityId: string; summary: string; changes: { field: string; from: string | null; to: string | null }[]; createdAt: string }
