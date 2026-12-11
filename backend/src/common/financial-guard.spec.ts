// File: backend/src/common/financial-guard.spec.ts
// V3 rule: the published API (openapi.json) carries no prices or monetary values.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MONEY = /(price|cost|valuation|monetary|currency|ต้นทุน|มูลค่า|ราคา|บาท)/i;
/** Property names containing "value" that are not money. */
const ALLOWED_VALUE_KEYS = ['value', 'valueType', 'oldValues', 'newValues'];

function walk(node: unknown, path: string, hits: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${path}[${i}]`, hits));
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      const here = `${path}.${key}`;
      if (MONEY.test(key) || (/value/i.test(key) && !ALLOWED_VALUE_KEYS.includes(key))) hits.push(here);
      walk(value, here, hits);
    }
    return;
  }
  if (typeof node === 'string' && MONEY.test(node)) hits.push(`${path} = ${node.slice(0, 80)}`);
}

describe('V3: no financial data in the API', () => {
  it('openapi.json has no price / cost / value fields, enums or descriptions', () => {
    const spec: unknown = JSON.parse(readFileSync(resolve(__dirname, '..', '..', 'openapi.json'), 'utf8'));
    const hits: string[] = [];
    walk(spec, '$', hits);
    expect(hits).toEqual([]);
  });
});
