// File: frontend/src/api/catalog.ts
// React Query hooks for Phase 4: master data (categories, units, suppliers, departments) and products.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api, ifMatch, type Schemas, unwrap } from './client';
import type { paths } from './schema';
import { queryKeys } from './hooks';

export type ItemType = Schemas['CategoryDto']['itemType'];
export const ITEM_TYPES: ItemType[] = [
  'IT_EQUIPMENT',
  'ELECTRONIC_EQUIPMENT',
  'SPARE_PART',
  'OFFICE_SUPPLY',
  'CONSUMABLE',
  'TOOL_EQUIPMENT',
  'GENERAL_ASSET',
];
export type StockStatus = Schemas['ProductDto']['stockStatus'];
export const STOCK_STATUSES: StockStatus[] = ['OUT_OF_STOCK', 'LOW_STOCK', 'NORMAL'];

export type ProductListParams = NonNullable<paths['/api/v1/products']['get']['parameters']['query']>;

export const catalogKeys = {
  categories: (includeInactive: boolean) => ['categories', 'list', includeInactive] as const,
  categoryTree: (includeInactive: boolean) => ['categories', 'tree', includeInactive] as const,
  units: (includeInactive: boolean) => ['units', includeInactive] as const,
  suppliers: (params: object) => ['suppliers', params] as const,
  departments: (includeInactive: boolean) => ['departments', includeInactive] as const,
  products: (params: object) => ['products', 'list', params] as const,
  product: (id: string) => ['products', 'detail', id] as const,
  productStock: (id: string) => ['products', 'stock', id] as const,
  productMovements: (id: string, page: number) => ['products', 'movements', id, page] as const,
};

// --- master data -------------------------------------------------------------------------------

export function useCategories(includeInactive = false, enabled = true) {
  return useQuery({
    queryKey: catalogKeys.categories(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/categories', { params: { query: { includeInactive } } })),
    staleTime: 60_000,
    enabled,
  });
}

export function useCategoryTree(includeInactive = false) {
  return useQuery({
    queryKey: catalogKeys.categoryTree(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/categories/tree', { params: { query: { includeInactive } } })),
    staleTime: 60_000,
  });
}

export function useUnits(includeInactive = false, enabled = true) {
  return useQuery({
    queryKey: catalogKeys.units(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/units', { params: { query: { includeInactive } } })),
    staleTime: 60_000,
    enabled,
  });
}

export type SupplierListParams = { page: number; pageSize: number; search?: string; isActive?: boolean; sort?: string };

export function useSuppliers(params: SupplierListParams, enabled = true) {
  return useQuery({
    queryKey: catalogKeys.suppliers(params),
    queryFn: () => unwrap(api.GET('/api/v1/suppliers', { params: { query: params } })),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
  });
}

export function useAllDepartments(includeInactive: boolean) {
  return useQuery({
    queryKey: catalogKeys.departments(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/departments', { params: { query: { includeInactive } } })),
    staleTime: 60_000,
  });
}

type MasterResource = 'categories' | 'units' | 'suppliers' | 'departments';

/** Invalidates every cached list of a master-data resource (and products, whose rows embed them). */
function useInvalidate(resource: MasterResource) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: [resource] });
    if (resource === 'departments') void qc.invalidateQueries({ queryKey: queryKeys.departments });
    if (resource !== 'departments') void qc.invalidateQueries({ queryKey: ['products'] });
  };
}

export function useSaveCategory() {
  const invalidate = useInvalidate('categories');
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateCategoryDto'] }) =>
      id
        ? unwrap(api.PATCH('/api/v1/categories/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body }))
        : unwrap(api.POST('/api/v1/categories', { body })),
    onSuccess: invalidate,
  });
}

export function useSaveUnit() {
  const invalidate = useInvalidate('units');
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateUnitDto'] }) =>
      id
        ? unwrap(api.PATCH('/api/v1/units/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body }))
        : unwrap(api.POST('/api/v1/units', { body })),
    onSuccess: invalidate,
  });
}

export function useSaveSupplier() {
  const invalidate = useInvalidate('suppliers');
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateSupplierDto'] }) =>
      id
        ? unwrap(api.PATCH('/api/v1/suppliers/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body }))
        : unwrap(api.POST('/api/v1/suppliers', { body })),
    onSuccess: invalidate,
  });
}

export function useSaveDepartment() {
  const invalidate = useInvalidate('departments');
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateDepartmentDto'] }) =>
      id
        ? unwrap(api.PATCH('/api/v1/departments/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body }))
        : unwrap(api.POST('/api/v1/departments', { body })),
    onSuccess: invalidate,
  });
}

/** PATCH /{resource}/:id/status for any master-data resource. */
export function useSetMasterStatus(resource: MasterResource) {
  const invalidate = useInvalidate(resource);
  return useMutation({
    mutationFn: ({ id, version, isActive }: { id: string; version: string; isActive: boolean }): Promise<{ id: string; version: string }> => {
      const options = { params: { path: { id }, header: ifMatch(version) }, body: { isActive } };
      switch (resource) {
        case 'categories':
          return unwrap(api.PATCH('/api/v1/categories/{id}/status', options));
        case 'units':
          return unwrap(api.PATCH('/api/v1/units/{id}/status', options));
        case 'suppliers':
          return unwrap(api.PATCH('/api/v1/suppliers/{id}/status', options));
        case 'departments':
          return unwrap(api.PATCH('/api/v1/departments/{id}/status', options));
      }
    },
    onSuccess: invalidate,
  });
}

// --- products ----------------------------------------------------------------------------------

export function useProducts(params: ProductListParams) {
  return useQuery({
    queryKey: catalogKeys.products(params ?? {}),
    queryFn: () => unwrap(api.GET('/api/v1/products', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useProduct(id: string, enabled = true) {
  return useQuery({
    queryKey: catalogKeys.product(id),
    queryFn: () => unwrap(api.GET('/api/v1/products/{id}', { params: { path: { id } } })),
    enabled: enabled && id !== '',
    // The signed image URL expires after an hour.
    staleTime: 5 * 60_000,
  });
}

export function useProductStock(id: string, enabled: boolean) {
  return useQuery({
    queryKey: catalogKeys.productStock(id),
    queryFn: () => unwrap(api.GET('/api/v1/products/{id}/stock', { params: { path: { id } } })),
    enabled,
  });
}

export function useProductMovements(id: string, page: number, enabled: boolean) {
  return useQuery({
    queryKey: catalogKeys.productMovements(id, page),
    queryFn: () => unwrap(api.GET('/api/v1/products/{id}/movements', { params: { path: { id }, query: { page, pageSize: 10 } } })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

function useProductCache() {
  const qc = useQueryClient();
  return (product: Schemas['ProductDetailDto']) => {
    qc.setQueryData(catalogKeys.product(product.id), product);
    void qc.invalidateQueries({ queryKey: ['products', 'list'] });
  };
}

export function useSaveProduct() {
  const cache = useProductCache();
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateProductDto'] }) =>
      id
        ? unwrap(api.PATCH('/api/v1/products/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body }))
        : unwrap(api.POST('/api/v1/products', { body })),
    onSuccess: cache,
  });
}

export function useSetProductStatus(id: string) {
  const cache = useProductCache();
  return useMutation({
    mutationFn: ({ version, isActive }: { version: string; isActive: boolean }) =>
      unwrap(api.PATCH('/api/v1/products/{id}/status', { params: { path: { id }, header: ifMatch(version) }, body: { isActive } })),
    onSuccess: cache,
  });
}

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** 1) ask the API for a signed URL, 2) PUT the file to Supabase Storage, 3) let the API verify it. */
export function useUploadProductImage(id: string) {
  const cache = useProductCache();
  return useMutation({
    mutationFn: async ({ file, version }: { file: File; version: string }) => {
      const ticket = await unwrap(
        api.POST('/api/v1/products/{id}/image/upload-url', {
          params: { path: { id } },
          body: { fileName: file.name, mimeType: file.type as (typeof IMAGE_TYPES)[number], sizeBytes: file.size },
        }),
      );
      let put: Response;
      try {
        put = await fetch(ticket.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type, 'x-upsert': 'false' } });
      } catch (err) {
        throw new ApiError({ statusCode: 0, code: 'NETWORK_ERROR', message: (err as Error).message });
      }
      if (!put.ok) throw new ApiError({ statusCode: put.status, code: 'STORAGE_ERROR', message: `Upload failed (${put.status})` });
      return unwrap(
        api.PUT('/api/v1/products/{id}/image', {
          params: { path: { id }, header: ifMatch(version) },
          body: { storagePath: ticket.storagePath, fileName: file.name },
        }),
      );
    },
    onSuccess: cache,
  });
}

export function useRemoveProductImage(id: string) {
  const cache = useProductCache();
  return useMutation({
    mutationFn: ({ version }: { version: string }) =>
      unwrap(api.DELETE('/api/v1/products/{id}/image', { params: { path: { id }, header: ifMatch(version) } })),
    onSuccess: cache,
  });
}

/** Downloads a binary endpoint with the user's token. */
export async function downloadFile(
  path: '/api/v1/products/export' | '/api/v1/products/import/template',
  query?: ProductListParams,
): Promise<{ blob: Blob; response: Response }> {
  const result =
    path === '/api/v1/products/export'
      ? await api.GET(path, { params: { query }, parseAs: 'blob' })
      : await api.GET(path, { parseAs: 'blob' });
  if (!result.response.ok) {
    // Error bodies are JSON even for binary endpoints.
    const body = (await (result.error as Blob | undefined)?.text?.().then((t) => JSON.parse(t)).catch(() => undefined)) as
      | { code?: string; message?: string; requestId?: string }
      | undefined;
    throw new ApiError({
      statusCode: result.response.status,
      code: body?.code ?? `HTTP_${result.response.status}`,
      message: body?.message ?? result.response.statusText,
      requestId: body?.requestId,
    });
  }
  return { blob: result.data as Blob, response: result.response };
}

export function useImportProducts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, dryRun, mode }: { file: File; dryRun: boolean; mode: 'create' | 'upsert' }) => {
      const form = new FormData();
      form.append('file', file);
      return unwrap(
        api.POST('/api/v1/products/import', {
          params: { query: { dryRun, mode } },
          body: form as unknown as { file: string },
          bodySerializer: (b) => b as unknown as FormData,
        }),
      );
    },
    onSuccess: (result) => {
      if (result.committed) void qc.invalidateQueries({ queryKey: ['products'] });
    },
  });
}
