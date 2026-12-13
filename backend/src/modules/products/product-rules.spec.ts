// File: backend/src/modules/products/product-rules.spec.ts
import { sameValue } from '../../common/crud/changes';
import { buildTree } from '../categories/categories.service';
import type { CategoryDto } from '../categories/dto/category.dto';
import { normalizeDecimal, productRuleViolations, ProductRuleState, specificationErrors } from './product-rules';
import { sanitizeFileName, sniffImageMime } from './products.service';

const base: ProductRuleState = {
  trackingType: 'QUANTITY',
  isAsset: false,
  itemType: 'CONSUMABLE',
  repairEnabled: false,
  unitAllowDecimal: false,
  minStock: '0',
  maxStock: null,
  reorderPoint: null,
  specifications: {},
};
const fields = (s: Partial<ProductRuleState>) => productRuleViolations({ ...base, ...s }).map((v) => v.field);

describe('product rules', () => {
  it('accepts a plain quantity product', () => {
    expect(fields({})).toEqual([]);
  });

  it('requires SERIALIZED for assets and a whole-number unit for SERIALIZED', () => {
    expect(fields({ isAsset: true })).toEqual(['isAsset']);
    expect(fields({ isAsset: true, trackingType: 'SERIALIZED' })).toEqual([]);
    expect(fields({ trackingType: 'SERIALIZED', unitAllowDecimal: true })).toEqual(['unitId']);
  });

  it('enables repair only for serialized IT / electronic equipment (business rules 13/14)', () => {
    const serial = { trackingType: 'SERIALIZED' as const, repairEnabled: true };
    expect(fields({ ...serial, itemType: 'IT_EQUIPMENT' })).toEqual([]);
    expect(fields({ ...serial, itemType: 'ELECTRONIC_EQUIPMENT' })).toEqual([]);
    expect(fields({ ...serial, itemType: 'TOOL_EQUIPMENT' })).toEqual(['repairEnabled']);
    expect(fields({ ...serial, itemType: 'GENERAL_ASSET' })).toEqual(['repairEnabled']);
    expect(fields({ repairEnabled: true, itemType: 'IT_EQUIPMENT' })).toEqual(['repairEnabled']); // QUANTITY
  });

  it('allows fractions only for decimal units and keeps max >= min (exact decimal compare)', () => {
    expect(fields({ minStock: '1.5', reorderPoint: '0.25' })).toEqual(['minStock', 'reorderPoint']);
    expect(fields({ unitAllowDecimal: true, minStock: '1.5', reorderPoint: '0.25' })).toEqual([]);
    expect(fields({ minStock: '10', maxStock: '9' })).toEqual(['maxStock']);
    expect(fields({ unitAllowDecimal: true, minStock: '0.3', maxStock: '0.2999' })).toEqual(['maxStock']);
    expect(fields({ minStock: '10', maxStock: '10' })).toEqual([]);
  });

  it('validates specifications', () => {
    expect(specificationErrors({ cpu: 'i5', ram: 16, wifi: true })).toEqual([]);
    expect(specificationErrors([])).toHaveLength(1);
    expect(specificationErrors({ nested: { a: 1 } })).toHaveLength(1);
    expect(specificationErrors({ x: 'y'.repeat(501) })).toHaveLength(1);
    expect(specificationErrors(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i])))).toHaveLength(1);
  });

  it('normalises decimals like PostgreSQL trim_scale', () => {
    expect(['10.0000', '0.5000', '0', '00012.3400', '99999999999999.9999'].map(normalizeDecimal)).toEqual([
      '10',
      '0.5',
      '0',
      '12.34',
      '99999999999999.9999',
    ]);
  });
});

describe('change detection', () => {
  it('treats equal numbers, decimal strings and reordered objects as unchanged', () => {
    expect(sameValue('10', 10)).toBe(true);
    expect(sameValue({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 })).toBe(true);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue('A', 'a')).toBe(false); // codes/SKUs keep their case
    expect(sameValue(null, '')).toBe(false);
    expect(sameValue(false, null)).toBe(false);
  });
});

describe('category tree', () => {
  const cat = (id: string, code: string, parentId: string | null) => ({ id, code, parentId }) as CategoryDto;
  it('nests children under parents, sorted by code; orphans become roots', () => {
    const tree = buildTree([cat('3', 'B-2', '2'), cat('1', 'A', null), cat('2', 'B', null), cat('4', 'B-1', '2'), cat('5', 'X', 'missing')]);
    expect(tree.map((n) => n.code)).toEqual(['A', 'B', 'X']);
    expect(tree[1].children.map((n) => n.code)).toEqual(['B-1', 'B-2']);
  });
});

describe('image helpers', () => {
  it('detects real image types from magic bytes', () => {
    expect(sniffImageMime(Buffer.from('ffd8ffe000104a464946', 'hex'))).toBe('image/jpeg');
    expect(sniffImageMime(Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe('image/png');
    expect(sniffImageMime(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))).toBe('image/webp');
    expect(sniffImageMime(Buffer.from('GIF89a'))).toBeNull();
    expect(sniffImageMime(Buffer.from('<svg/>'))).toBeNull();
  });

  it('sanitises file names', () => {
    expect(sanitizeFileName('C:\\Users\\me\\photo.png')).toBe('photo.png');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('a<b>:"c"|?*.png')).toBe('a_b___c____.png');
    expect(sanitizeFileName('   ')).toBe('file');
    expect(sanitizeFileName(`${'x'.repeat(300)}.png`)).toHaveLength(200);
  });
});
