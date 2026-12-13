// File: backend/src/modules/products/product-rules.ts
// Business rules for a product's final state, shared by the API (create / update) and the Excel
// import so both reject exactly the same data. Database CHECK constraints back these up.
import Decimal from 'decimal.js';
import type { TrackingType } from './dto/product.dto';

export interface ProductRuleState {
  trackingType: TrackingType;
  isAsset: boolean;
  /** Item type of the product's category. */
  itemType: string;
  repairEnabled: boolean;
  unitAllowDecimal: boolean;
  minStock: string;
  maxStock: string | null;
  reorderPoint: string | null;
  specifications: unknown;
}

export interface RuleViolation {
  field: string;
  message: string;
}

/** Business rules 13/14: only serialized electronic equipment may be enabled for repair (DB: chk_products_repair_enabled). */
export const REPAIRABLE_ITEM_TYPES: readonly string[] = ['IT_EQUIPMENT', 'ELECTRONIC_EQUIPMENT'];

export const SPEC_MAX_KEYS = 50;
export const SPEC_MAX_KEY_LENGTH = 100;
export const SPEC_MAX_VALUE_LENGTH = 500;

/** Canonical decimal text, identical to PostgreSQL trim_scale(x)::text for NUMERIC(18,4). */
export function normalizeDecimal(value: string): string {
  return new Decimal(value).toFixed();
}

function isWhole(value: string | null): boolean {
  return value === null || new Decimal(value).isInteger();
}

export function specificationErrors(specs: unknown): string[] {
  if (specs === null || typeof specs !== 'object' || Array.isArray(specs)) return ['specifications must be an object'];
  const errors: string[] = [];
  const entries = Object.entries(specs as Record<string, unknown>);
  if (entries.length > SPEC_MAX_KEYS) errors.push(`specifications may have at most ${SPEC_MAX_KEYS} attributes`);
  for (const [key, value] of entries) {
    if (key.trim() === '' || key.length > SPEC_MAX_KEY_LENGTH) errors.push(`specification name "${key.slice(0, 20)}" must be 1-${SPEC_MAX_KEY_LENGTH} characters`);
    const okType = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
    if (!okType) errors.push(`specification "${key}" must be text, a number or true/false`);
    else if (typeof value === 'string' && value.length > SPEC_MAX_VALUE_LENGTH) errors.push(`specification "${key}" is longer than ${SPEC_MAX_VALUE_LENGTH} characters`);
  }
  return errors;
}

export function productRuleViolations(s: ProductRuleState): RuleViolation[] {
  const out: RuleViolation[] = [];
  if (s.isAsset && s.trackingType !== 'SERIALIZED') {
    out.push({ field: 'isAsset', message: 'an asset product must use trackingType SERIALIZED' });
  }
  if (s.repairEnabled && (s.trackingType !== 'SERIALIZED' || !REPAIRABLE_ITEM_TYPES.includes(s.itemType))) {
    out.push({ field: 'repairEnabled', message: 'repair can only be enabled for SERIALIZED IT or electronic equipment' });
  }
  if (s.trackingType === 'SERIALIZED' && s.unitAllowDecimal) {
    out.push({ field: 'unitId', message: 'a SERIALIZED product needs a unit that does not allow decimals' });
  }
  if (!s.unitAllowDecimal) {
    for (const [field, value] of [
      ['minStock', s.minStock],
      ['maxStock', s.maxStock],
      ['reorderPoint', s.reorderPoint],
    ] as const) {
      if (!isWhole(value)) out.push({ field, message: `${field} must be a whole number for this unit` });
    }
  }
  if (s.maxStock !== null && new Decimal(s.maxStock).lessThan(s.minStock)) {
    out.push({ field: 'maxStock', message: 'maxStock must be greater than or equal to minStock' });
  }
  for (const message of specificationErrors(s.specifications)) out.push({ field: 'specifications', message });
  return out;
}
