// Product form schema and mapping. The rules mirror the API's product-rules.ts so most mistakes
// are caught before saving; the API stays the authority (and reports anything missed per field).
import { z } from 'zod';
import type { Schemas } from '@/api/client';
import type { I18n } from '@/i18n/I18nProvider';
import { compareDecimal, DECIMAL_PATTERN, isWholeDecimal } from '@/lib/number';

export const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
export const BARCODE_PATTERN = /^[\x21-\x7E]+$/;
export const SPEC_MAX_KEYS = 50;
export const TRACKING_TYPES = ['QUANTITY', 'SERIALIZED'] as const;
/** Business rules 13/14 (API product-rules.ts): only serialized IT / electronic equipment can be repaired. */
export const REPAIRABLE_ITEM_TYPES: readonly string[] = ['IT_EQUIPMENT', 'ELECTRONIC_EQUIPMENT'];

type Product = Schemas['ProductDetailDto'];

export interface UnitInfo {
  allowDecimal: boolean;
}

export function productFormSchema(
  t: I18n['t'],
  unitOf: (id: string) => UnitInfo | undefined,
  itemTypeOf: (categoryId: string) => string | undefined = () => undefined,
) {
  const decimal = (required: boolean) =>
    z
      .string()
      .trim()
      .superRefine((v, ctx) => {
        if (v === '' && required) ctx.addIssue({ code: 'custom', message: t('validation.required') });
        else if (v !== '' && !DECIMAL_PATTERN.test(v)) ctx.addIssue({ code: 'custom', message: t('validation.decimal') });
      });

  return z
    .object({
      sku: z.string().trim().min(1, t('validation.required')).max(50).regex(SKU_PATTERN, t('validation.sku')),
      barcode: z
        .string()
        .trim()
        .max(64)
        .refine((v) => v === '' || BARCODE_PATTERN.test(v), t('validation.barcode')),
      name: z.string().trim().min(1, t('validation.required')).max(200),
      nameTh: z.string().trim().max(200),
      description: z.string().trim().max(2000),
      categoryId: z.string().min(1, t('validation.required')),
      unitId: z.string().min(1, t('validation.required')),
      trackingType: z.enum(TRACKING_TYPES),
      brand: z.string().trim().max(100),
      model: z.string().trim().max(100),
      specifications: z
        .array(z.object({ key: z.string().trim().max(100), value: z.string().trim().max(500) }))
        .max(SPEC_MAX_KEYS),
      minStock: decimal(true),
      maxStock: decimal(false),
      reorderPoint: decimal(false),
      defaultSupplierId: z.string(),
      warrantyMonths: z
        .string()
        .trim()
        .refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) <= 600), t('validation.integer')),
      isAsset: z.boolean(),
      repairEnabled: z.boolean(),
    })
    .superRefine((v, ctx) => {
      if (v.isAsset && v.trackingType !== 'SERIALIZED') {
        ctx.addIssue({ code: 'custom', path: ['isAsset'], message: t('validation.assetSerialized') });
      }
      if (v.repairEnabled) {
        const itemType = itemTypeOf(v.categoryId);
        if (v.trackingType !== 'SERIALIZED' || (itemType !== undefined && !REPAIRABLE_ITEM_TYPES.includes(itemType))) {
          ctx.addIssue({ code: 'custom', path: ['repairEnabled'], message: t('validation.repairEnabled') });
        }
      }
      const unit = unitOf(v.unitId);
      if (unit && v.trackingType === 'SERIALIZED' && unit.allowDecimal) {
        ctx.addIssue({ code: 'custom', path: ['unitId'], message: t('validation.serializedUnit') });
      }
      if (unit && !unit.allowDecimal) {
        for (const field of ['minStock', 'maxStock', 'reorderPoint'] as const) {
          const value = v[field];
          if (value !== '' && DECIMAL_PATTERN.test(value) && !isWholeDecimal(value)) {
            ctx.addIssue({ code: 'custom', path: [field], message: t('validation.wholeForUnit') });
          }
        }
      }
      if (v.maxStock !== '' && DECIMAL_PATTERN.test(v.maxStock) && DECIMAL_PATTERN.test(v.minStock) && compareDecimal(v.maxStock, v.minStock) < 0) {
        ctx.addIssue({ code: 'custom', path: ['maxStock'], message: t('validation.maxGteMin') });
      }
      const seen = new Set<string>();
      v.specifications.forEach((spec, i) => {
        if (spec.key === '' && spec.value === '') return; // blank rows are dropped
        if (spec.key === '') ctx.addIssue({ code: 'custom', path: ['specifications', i, 'key'], message: t('validation.required') });
        const k = spec.key.toLocaleLowerCase();
        if (spec.key !== '' && seen.has(k)) ctx.addIssue({ code: 'custom', path: ['specifications', i, 'key'], message: t('product.specDuplicate') });
        seen.add(k);
      });
    });
}

export type ProductFormValues = z.infer<ReturnType<typeof productFormSchema>>;

export const PRODUCT_FORM_FIELDS = [
  'sku',
  'barcode',
  'name',
  'nameTh',
  'description',
  'categoryId',
  'unitId',
  'trackingType',
  'brand',
  'model',
  'specifications',
  'minStock',
  'maxStock',
  'reorderPoint',
  'defaultSupplierId',
  'warrantyMonths',
  'isAsset',
  'repairEnabled',
] as const;

export const emptyProductForm: ProductFormValues = {
  sku: '',
  barcode: '',
  name: '',
  nameTh: '',
  description: '',
  categoryId: '',
  unitId: '',
  trackingType: 'QUANTITY',
  brand: '',
  model: '',
  specifications: [],
  minStock: '0',
  maxStock: '',
  reorderPoint: '',
  defaultSupplierId: '',
  warrantyMonths: '',
  isAsset: false,
  repairEnabled: false,
};

export function productToForm(p: Product): ProductFormValues {
  return {
    sku: p.sku,
    barcode: p.barcode ?? '',
    name: p.name,
    nameTh: p.nameTh ?? '',
    description: p.description ?? '',
    categoryId: p.category.id,
    unitId: p.unit.id,
    trackingType: p.trackingType,
    brand: p.brand ?? '',
    model: p.model ?? '',
    specifications: Object.entries(p.specifications ?? {}).map(([key, value]) => ({ key, value: String(value) })),
    minStock: p.minStock,
    maxStock: p.maxStock ?? '',
    reorderPoint: p.reorderPoint ?? '',
    defaultSupplierId: p.defaultSupplier?.id ?? '',
    warrantyMonths: p.warrantyMonths === null ? '' : String(p.warrantyMonths),
    isAsset: p.isAsset,
    repairEnabled: p.repairEnabled,
  };
}

/** Form values -> API body: empty optional text becomes null, blank spec rows are dropped. */
export function formToProductBody(v: ProductFormValues): Schemas['CreateProductDto'] {
  const orNull = (s: string) => (s.trim() === '' ? null : s.trim());
  const specifications: Record<string, string> = {};
  for (const { key, value } of v.specifications) {
    if (key.trim() !== '') specifications[key.trim()] = value.trim();
  }
  return {
    sku: v.sku.trim().toUpperCase(),
    barcode: orNull(v.barcode),
    name: v.name.trim(),
    nameTh: orNull(v.nameTh),
    description: orNull(v.description),
    categoryId: v.categoryId,
    unitId: v.unitId,
    trackingType: v.trackingType,
    brand: orNull(v.brand),
    model: orNull(v.model),
    specifications,
    minStock: v.minStock.trim(),
    maxStock: orNull(v.maxStock),
    reorderPoint: orNull(v.reorderPoint),
    defaultSupplierId: orNull(v.defaultSupplierId),
    warrantyMonths: v.warrantyMonths.trim() === '' ? null : Number(v.warrantyMonths),
    isAsset: v.isAsset,
    repairEnabled: v.repairEnabled,
  };
}

/** Fields the API refuses to change once a product has stock movements. */
export const LOCKED_AFTER_MOVEMENT = ['trackingType', 'unitId', 'isAsset'] as const;
