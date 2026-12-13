// File: frontend/src/pages/repairs/repair-ui.ts
// Pure helpers of the repair pages (mirroring the API rules): who can be reported, the status an asset
// returns to, the spare parts that can still be returned.
import type { AssetCondition, AssetStatus } from '@/api/assets';
import type { IssuedPart } from '@/api/repairs';

/** An asset can be reported for repair while it is in service (on the shelf, damaged on the shelf or with a holder). */
export const REPORTABLE_STATUSES: readonly AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'DAMAGED'];
export const canReport = (status: AssetStatus) => REPORTABLE_STATUSES.includes(status);

/** Where the asset goes when the request is closed or cancelled: back to its holder, else the shelf (DAMAGED when broken). */
export const serviceStatus = (holderId: string | null | undefined, condition: AssetCondition): 'ASSIGNED' | 'IN_STOCK' | 'DAMAGED' =>
  holderId ? 'ASSIGNED' : condition === 'DAMAGED' || condition === 'BROKEN' ? 'DAMAGED' : 'IN_STOCK';

const POSITIVE = /^(?!0+(\.0+)?$)\d{1,14}(\.\d{1,4})?$/;

/** A quantity string (up to 4 decimals) as an integer number of 1/10000 units. */
const scaled = (q: string): bigint => {
  const [whole, frac = ''] = q.trim().split('.');
  return BigInt(whole || '0') * 10000n + BigInt((frac + '0000').slice(0, 4));
};

/** Issued parts that can still come back: lines of a posted issue with some quantity not yet returned. */
export const returnableParts = (parts: readonly IssuedPart[]): IssuedPart[] =>
  parts.filter((p) => p.documentStatus === 'POSTED' && scaled(p.usedQuantity) > 0n);

/** Return quantity check: positive, at most 4 decimals and no more than what is still out. */
export function returnQtyError(value: string, max: string): 'quantity' | 'tooMany' | null {
  const q = value.trim();
  if (!POSITIVE.test(q)) return 'quantity';
  return scaled(q) > scaled(max) ? 'tooMany' : null;
}

/** Issue quantity check (the API checks the stock): positive, at most 4 decimals. */
export const isPositiveQty = (value: string) => POSITIVE.test(value.trim());
