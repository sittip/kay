import { describe, expect, it } from 'vitest';
import { format, MESSAGES, type MessageKey } from '@/i18n/messages';
import { emptyProductForm, formToProductBody, productFormSchema, type ProductFormValues } from './product-form';

const t = (key: MessageKey, params?: Record<string, string | number>) => format(MESSAGES.en[key], params);
const units: Record<string, { allowDecimal: boolean }> = { pcs: { allowDecimal: false }, m: { allowDecimal: true } };
const itemTypes: Record<string, string> = { cat: 'IT_EQUIPMENT', tools: 'TOOL_EQUIPMENT' };
const schema = productFormSchema(t, (id) => units[id], (id) => itemTypes[id]);

const valid: ProductFormValues = { ...emptyProductForm, sku: 'nb-001', name: 'Notebook', categoryId: 'cat', unitId: 'pcs' };

function issues(values: Partial<ProductFormValues>) {
  const result = schema.safeParse({ ...valid, ...values });
  return result.success ? {} : Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('product form rules (mirror the API)', () => {
  it('accepts a minimal product', () => {
    expect(issues({})).toEqual({});
  });

  it('checks SKU, barcode and decimals', () => {
    expect(issues({ sku: 'มี space' })).toHaveProperty('sku', MESSAGES.en['validation.sku']);
    expect(issues({ barcode: '885 000' })).toHaveProperty('barcode', MESSAGES.en['validation.barcode']);
    expect(issues({ minStock: '-1' })).toHaveProperty('minStock', MESSAGES.en['validation.decimal']);
    expect(issues({ minStock: '' })).toHaveProperty('minStock', MESSAGES.en['validation.required']);
    expect(issues({ maxStock: '1.23456', unitId: 'm' })).toHaveProperty('maxStock', MESSAGES.en['validation.decimal']);
    expect(issues({ warrantyMonths: '1.5' })).toHaveProperty('warrantyMonths');
    expect(issues({ warrantyMonths: '601' })).toHaveProperty('warrantyMonths');
  });

  it('requires an asset to be serialized and a serialized product to use a whole unit', () => {
    expect(issues({ isAsset: true })).toHaveProperty('isAsset', MESSAGES.en['validation.assetSerialized']);
    expect(issues({ isAsset: true, trackingType: 'SERIALIZED' })).toEqual({});
    expect(issues({ trackingType: 'SERIALIZED', unitId: 'm' })).toHaveProperty('unitId', MESSAGES.en['validation.serializedUnit']);
  });

  it('enables repair only for serialized IT / electronic equipment (business rules 13/14)', () => {
    expect(issues({ repairEnabled: true, trackingType: 'SERIALIZED' })).toEqual({});
    expect(issues({ repairEnabled: true })).toHaveProperty('repairEnabled', MESSAGES.en['validation.repairEnabled']);
    expect(issues({ repairEnabled: true, trackingType: 'SERIALIZED', categoryId: 'tools' })).toHaveProperty('repairEnabled');
    expect(formToProductBody({ ...valid, repairEnabled: true, trackingType: 'SERIALIZED' }).repairEnabled).toBe(true);
  });

  it('requires whole stock levels for whole units and max >= min (exactly)', () => {
    expect(issues({ minStock: '1.5' })).toHaveProperty('minStock', MESSAGES.en['validation.wholeForUnit']);
    expect(issues({ minStock: '1.5', unitId: 'm' })).toEqual({});
    expect(issues({ minStock: '10', maxStock: '9' })).toHaveProperty('maxStock', MESSAGES.en['validation.maxGteMin']);
    expect(issues({ unitId: 'm', minStock: '0.3', maxStock: '0.30' })).toEqual({});
  });

  it('rejects blank or duplicate specification names but ignores empty rows', () => {
    expect(issues({ specifications: [{ key: '', value: '' }] })).toEqual({});
    expect(issues({ specifications: [{ key: '', value: '16GB' }] })).toHaveProperty('specifications.0.key');
    expect(issues({ specifications: [{ key: 'RAM', value: '8' }, { key: 'ram', value: '16' }] })).toHaveProperty('specifications.1.key', MESSAGES.en['product.specDuplicate']);
  });

  it('maps the form to the API body', () => {
    const body = formToProductBody({
      ...valid,
      barcode: ' ',
      maxStock: '20',
      warrantyMonths: '12',
      specifications: [
        { key: ' RAM ', value: ' 16GB ' },
        { key: '', value: '' },
      ],
    });
    expect(body).toMatchObject({
      sku: 'NB-001',
      barcode: null,
      maxStock: '20',
      reorderPoint: null,
      warrantyMonths: 12,
      defaultSupplierId: null,
      specifications: { RAM: '16GB' },
    });
  });
});
