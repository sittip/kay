// /products/new and /products/:id/edit
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Lock, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { useCategories, useProduct, useSaveProduct, useSuppliers, useUnits } from '@/api/catalog';
import { isApiError, type Schemas } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { applyFieldErrors, toastError } from '@/lib/errors';
import { pathOptions } from '@/pages/master-data/tree';
import {
  emptyProductForm,
  formToProductBody,
  LOCKED_AFTER_MOVEMENT,
  PRODUCT_FORM_FIELDS,
  productFormSchema,
  productToForm,
  SPEC_MAX_KEYS,
  TRACKING_TYPES,
} from './product-form';

export function ProductFormPage() {
  const { id } = useParams();
  if (id) return <EditProduct id={id} />;
  return <ProductForm />;
}

function EditProduct({ id }: { id: string }) {
  const product = useProduct(id);
  if (product.isPending) return <Skeleton className="h-96" />;
  if (product.error || !product.data) return <Alert variant="error">{(product.error as Error | null)?.message}</Alert>;
  return <ProductForm product={product.data} onConflict={() => void product.refetch()} />;
}

function ProductForm({ product, onConflict }: { product?: Schemas['ProductDetailDto']; onConflict?: () => void }) {
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const categories = useCategories(true);
  const units = useUnits(true);
  const suppliers = useSuppliers({ page: 1, pageSize: 100, isActive: true, sort: 'name:asc' });
  const save = useSaveProduct();

  const unitById = useMemo(() => new Map((units.data ?? []).map((u) => [u.id, u])), [units.data]);
  const categoryById = useMemo(() => new Map((categories.data ?? []).map((c) => [c.id, c])), [categories.data]);
  const schema = useMemo(
    () => productFormSchema(t, (unitId) => unitById.get(unitId), (categoryId) => categoryById.get(categoryId)?.itemType),
    [t, unitById, categoryById],
  );
  const defaults = useMemo(() => (product ? productToForm(product) : emptyProductForm), [product]);
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset, control, watch, setValue } = form;
  const specs = useFieldArray({ control, name: 'specifications' });
  const errors = formState.errors;

  useEffect(() => reset(defaults), [defaults, reset]);

  const locked = !!product?.hasMovements;
  const isLocked = (field: (typeof LOCKED_AFTER_MOVEMENT)[number]) => locked && LOCKED_AFTER_MOVEMENT.includes(field);

  // An asset is always serialized: ticking "asset" switches tracking for the user.
  const isAsset = watch('isAsset');
  useEffect(() => {
    if (isAsset && !locked) setValue('trackingType', 'SERIALIZED', { shouldValidate: formState.isSubmitted });
  }, [isAsset, locked, setValue, formState.isSubmitted]);

  // Inactive references stay selectable only when the product already uses them.
  const categoryOptions = useMemo(
    () => pathOptions(categories.data ?? [], (c) => pick(c.name, c.nameTh)).filter((o) => o.item.isActive || o.id === defaults.categoryId),
    [categories.data, pick, defaults.categoryId],
  );
  const unitOptions = (units.data ?? []).filter((u) => u.isActive || u.id === defaults.unitId);
  const supplierOptions = useMemo(() => {
    const list = [...(suppliers.data?.data ?? [])];
    const current = product?.defaultSupplier;
    if (current && !list.some((s) => s.id === current.id)) list.unshift({ ...current } as unknown as (typeof list)[number]);
    return list;
  }, [suppliers.data, product]);

  const selectedCategory = categories.data?.find((c) => c.id === watch('categoryId'));
  const backTo = product ? `/products/${product.id}` : '/products';

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await save.mutateAsync({ id: product?.id, version: product?.version, body: formToProductBody(values) });
      toast.success(product ? t('common.saved') : t('product.created'));
      navigate(`/products/${saved.id}`);
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) {
        toast.warning(t('common.conflict'));
        onConflict?.();
      } else if (!applyFieldErrors(err, form.setError, PRODUCT_FORM_FIELDS)) {
        toastError(err, (rid) => t('common.requestId', { id: rid }));
      }
    }
  });

  return (
    <>
      <Link to={backTo} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('common.back')}
      </Link>
      <PageHeader title={product ? t('products.edit') : t('products.create')} description={product ? `${product.sku} · ${pick(product.name, product.nameTh)}` : undefined} />
      <form onSubmit={onSubmit} noValidate className="space-y-6">
        {locked && (
          <Alert variant="info" title={t('product.lockedHint')}>
            <span className="inline-flex items-center gap-1 text-xs">
              <Lock className="size-3" /> {t('product.trackingType')} · {t('product.unit')} · {t('product.asset')}
            </span>
          </Alert>
        )}
        <Card>
          <CardHeader>
            <CardTitle>{t('product.general')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <FormField id="p-sku" label={t('product.sku')} error={errors.sku?.message} required>
              <Input id="p-sku" className="font-mono uppercase" autoComplete="off" aria-invalid={!!errors.sku} {...register('sku')} />
            </FormField>
            <FormField id="p-barcode" label={t('product.barcode')} error={errors.barcode?.message}>
              <Input id="p-barcode" className="font-mono" autoComplete="off" aria-invalid={!!errors.barcode} {...register('barcode')} />
            </FormField>
            <FormField id="p-name" label={t('product.name')} error={errors.name?.message} required>
              <Input id="p-name" aria-invalid={!!errors.name} {...register('name')} />
            </FormField>
            <FormField id="p-nameTh" label={t('product.nameTh')} error={errors.nameTh?.message}>
              <Input id="p-nameTh" {...register('nameTh')} />
            </FormField>
            <FormField
              id="p-category"
              label={t('product.category')}
              error={errors.categoryId?.message}
              hint={selectedCategory ? `${t('category.itemType')}: ${t(`itemType.${selectedCategory.itemType}`)}` : undefined}
              required
            >
              <Select id="p-category" aria-invalid={!!errors.categoryId} {...register('categoryId')}>
                <option value="">{t('common.noneOption')}</option>
                {categoryOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="p-unit" label={t('product.unit')} error={errors.unitId?.message} required>
              <Select id="p-unit" disabled={isLocked('unitId')} aria-invalid={!!errors.unitId} {...register('unitId')}>
                <option value="">{t('common.noneOption')}</option>
                {unitOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} · {pick(u.name, u.nameTh)}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="p-tracking" label={t('product.trackingType')} error={errors.trackingType?.message} required>
              <Select id="p-tracking" disabled={isLocked('trackingType') || isAsset} aria-invalid={!!errors.trackingType} {...register('trackingType')}>
                {TRACKING_TYPES.map((tt) => (
                  <option key={tt} value={tt}>
                    {t(`tracking.${tt}`)}
                  </option>
                ))}
              </Select>
            </FormField>
            <div className="space-y-1 self-end pb-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox disabled={isLocked('isAsset')} {...register('isAsset')} />
                {t('product.isAsset')}
              </label>
              {errors.isAsset && (
                <p role="alert" className="text-xs text-destructive">
                  {errors.isAsset.message}
                </p>
              )}
              <label className="flex items-center gap-2 text-sm">
                <Checkbox {...register('repairEnabled')} />
                {t('product.repairEnabled')}
              </label>
              {errors.repairEnabled && (
                <p role="alert" className="text-xs text-destructive">
                  {errors.repairEnabled.message}
                </p>
              )}
            </div>
            <FormField id="p-brand" label={t('product.brand')} error={errors.brand?.message}>
              <Input id="p-brand" {...register('brand')} />
            </FormField>
            <FormField id="p-model" label={t('product.model')} error={errors.model?.message}>
              <Input id="p-model" {...register('model')} />
            </FormField>
            <FormField id="p-description" label={t('product.description')} error={errors.description?.message} className="md:col-span-2">
              <Textarea id="p-description" rows={3} {...register('description')} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('product.stockControl')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-3">
            <FormField id="p-min" label={t('product.minStock')} error={errors.minStock?.message} hint={t('product.minStockHint')} required>
              <Input id="p-min" inputMode="decimal" className="text-right tabular-nums" aria-invalid={!!errors.minStock} {...register('minStock')} />
            </FormField>
            <FormField id="p-max" label={t('product.maxStock')} error={errors.maxStock?.message}>
              <Input id="p-max" inputMode="decimal" className="text-right tabular-nums" aria-invalid={!!errors.maxStock} {...register('maxStock')} />
            </FormField>
            <FormField id="p-reorder" label={t('product.reorderPoint')} error={errors.reorderPoint?.message}>
              <Input id="p-reorder" inputMode="decimal" className="text-right tabular-nums" aria-invalid={!!errors.reorderPoint} {...register('reorderPoint')} />
            </FormField>
            <FormField id="p-supplier" label={t('product.supplier')} error={errors.defaultSupplierId?.message}>
              <Select id="p-supplier" aria-invalid={!!errors.defaultSupplierId} {...register('defaultSupplierId')}>
                <option value="">{t('common.noneOption')}</option>
                {supplierOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="p-warranty" label={t('product.warranty')} error={errors.warrantyMonths?.message}>
              <Input id="p-warranty" inputMode="numeric" className="text-right tabular-nums" aria-invalid={!!errors.warrantyMonths} {...register('warrantyMonths')} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('product.specifications')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {specs.fields.length === 0 && <p className="text-sm text-muted-foreground">—</p>}
            {specs.fields.map((field, i) => (
              <div key={field.id} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2">
                <div>
                  <Input
                    aria-label={`${t('product.specKey')} ${i + 1}`}
                    placeholder={t('product.specKey')}
                    aria-invalid={!!errors.specifications?.[i]?.key}
                    {...register(`specifications.${i}.key`)}
                  />
                  {errors.specifications?.[i]?.key && (
                    <p role="alert" className="mt-1 text-xs text-destructive">
                      {errors.specifications[i]?.key?.message}
                    </p>
                  )}
                </div>
                <Input aria-label={`${t('product.specValue')} ${i + 1}`} placeholder={t('product.specValue')} {...register(`specifications.${i}.value`)} />
                <Button type="button" variant="ghost" size="icon" aria-label={`${t('common.remove')} ${i + 1}`} onClick={() => specs.remove(i)}>
                  <Trash2 />
                </Button>
              </div>
            ))}
            {errors.specifications?.message && (
              <p role="alert" className="text-xs text-destructive">
                {errors.specifications.message}
              </p>
            )}
            <Button type="button" variant="outline" size="sm" disabled={specs.fields.length >= SPEC_MAX_KEYS} onClick={() => specs.append({ key: '', value: '' })}>
              <Plus />
              {t('product.addSpec')}
            </Button>
          </CardContent>
          <CardFooter>
            <Button type="button" variant="outline" onClick={() => navigate(backTo)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={formState.isSubmitting}>
              {formState.isSubmitting ? t('common.saving') : product ? t('common.save') : t('common.create')}
            </Button>
          </CardFooter>
        </Card>
      </form>
    </>
  );
}
