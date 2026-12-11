// File: frontend/src/i18n/financial-guard.test.ts
// V3 rule: no prices or monetary values anywhere in the UI. Every label comes from these messages,
// so a money word here means a money field on screen.
import { describe, expect, it } from 'vitest';
import { en, th } from './messages';

// "บาท" also appears inside "บทบาท" (role), hence the look-behind.
const THAI_MONEY = /(ราคา|ต้นทุน|มูลค่า|(?<!บท)บาท|฿|ค่าใช้จ่าย|ค่าซ่อม)/;
const ENGLISH_MONEY = /\b(price|prices|cost|costs|costing|valuation|value|values|currency|baht|expense)\b|฿/i;
const MONEY_KEY = /(price|cost|valu|money|currency)/i;
/** Not money: the value column of a product's specification (key / value pairs). */
const ALLOWED = ['product.specValue'];

describe('V3: no financial wording in the UI', () => {
  it('has no money words in Thai messages', () => {
    expect(Object.entries(th).filter(([key, text]) => !ALLOWED.includes(key) && THAI_MONEY.test(text))).toEqual([]);
  });
  it('has no money words in English messages', () => {
    expect(Object.entries(en).filter(([key, text]) => !ALLOWED.includes(key) && ENGLISH_MONEY.test(text))).toEqual([]);
  });
  it('has no message keys for money fields', () => {
    expect(Object.keys(th).filter((k) => !ALLOWED.includes(k) && MONEY_KEY.test(k))).toEqual([]);
  });
});
