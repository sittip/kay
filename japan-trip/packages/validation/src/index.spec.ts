import { describe, expect, it } from 'vitest';
import { cashExchangeSchema, createExpenseSchema, createInvitationSchema, createTripSchema, money, registerSchema } from './index.js';

const id = '3f2b8c1e-8a55-4d0e-9d6d-2f1f0f7c9a11';
const expense = { name: 'Ramen', categoryId: id, expenseDate: '2027-01-05', amount: '1200', currency: 'JPY', paidBy: id, paymentMethodId: id, type: 'SHARED', splitMethod: 'EQUAL', participants: [{ memberId: id }] };

describe('validation', () => {
  it.each(['0', '-5', '1e5', '1,000', 'NaN', '12.345', ' '])('rejects money %s', (v) => expect(money.safeParse(v).success).toBe(false));
  it('rejects JPY fractions', () => {
    expect(createExpenseSchema.safeParse(expense).success).toBe(true);
    expect(createExpenseSchema.safeParse({ ...expense, amount: '1200.5' }).success).toBe(false);
    expect(createExpenseSchema.safeParse({ ...expense, amount: '1200.5', currency: 'THB' }).success).toBe(true);
  });
  it('a shared expense needs participants', () => expect(createExpenseSchema.safeParse({ ...expense, participants: [] }).success).toBe(false));
  it('trip dates must be ordered; defaults suit a Thai traveler in Japan', () => {
    const trip = { name: 'Tokyo', destination: 'Tokyo', startDate: '2027-01-05', endDate: '2027-01-10' };
    expect(createTripSchema.parse(trip)).toMatchObject({ baseCurrency: 'THB', localCurrency: 'JPY', country: 'Japan' });
    expect(createTripSchema.safeParse({ ...trip, endDate: '2027-01-01' }).success).toBe(false);
  });
  it('an open link cannot grant Admin', () => {
    expect(createInvitationSchema.safeParse({ role: 'ADMIN' }).success).toBe(false);
    expect(createInvitationSchema.safeParse({ role: 'ADMIN', email: 'a@b.co' }).success).toBe(true);
  });
  it('normalises email', () => expect(registerSchema.parse({ email: ' A@B.co ', password: 'longenough', displayName: 'A' }).email).toBe('a@b.co'));
  it('exchange needs a source', () => expect(cashExchangeSchema.safeParse({ toWalletId: id, toAmount: '100', fromAmount: '20', date: '2027-01-01' }).success).toBe(false));
});
