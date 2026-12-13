// File: frontend/src/api/stock.ts
// React Query hooks for Phase 6: stock-in / stock-out documents, attachments and inventory queries.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Schemas, unwrap } from './client';
import type { paths } from './schema';

export type StockDocument = Schemas['StockTransactionDto'];
export type StockDocumentDetail = Schemas['StockTransactionDetailDto'];
export type StockDocumentItem = Schemas['StockTransactionItemDto'];
export type Attachment = Schemas['AttachmentDto'];
export type InventoryBalance = Schemas['InventoryBalanceDto'];
export type LedgerEntry = Schemas['LedgerEntryDto'];
export type Availability = Schemas['AvailabilityDto'];
export type Requester = Schemas['RequesterDto'];
export type StockInBody = Schemas['CreateStockInDto'];
export type StockOutBody = Schemas['CreateStockOutDto'];
export type DocumentType = StockDocument['type'];
export type AttachmentMime = Schemas['AttachmentUploadRequestDto']['mimeType'];

export type DocumentListParams = NonNullable<paths['/api/v1/stock-transactions']['get']['parameters']['query']>;
export type BalanceListParams = NonNullable<paths['/api/v1/inventory/balances']['get']['parameters']['query']>;
export type LedgerListParams = NonNullable<paths['/api/v1/inventory/ledger']['get']['parameters']['query']>;

export const ATTACHMENT_TYPES: AttachmentMime[] = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

export const stockKeys = {
  documents: (params: DocumentListParams) => ['stock', 'documents', params] as const,
  document: (id: string) => ['stock', 'document', id] as const,
  balances: (params: BalanceListParams) => ['stock', 'balances', params] as const,
  ledger: (params: LedgerListParams) => ['stock', 'ledger', params] as const,
  availability: (productId: string, warehouseId: string, purpose: AvailabilityPurpose = 'issue') => ['stock', 'availability', productId, warehouseId, purpose] as const,
  requesters: (search: string) => ['stock', 'requesters', search] as const,
};

/** A fresh key per document form: re-submitting the same form (double click, retry) cannot post twice. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function useStockDocuments(params: DocumentListParams) {
  return useQuery({
    queryKey: stockKeys.documents(params),
    queryFn: () => unwrap(api.GET('/api/v1/stock-transactions', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useStockDocument(id: string) {
  return useQuery({
    queryKey: stockKeys.document(id),
    queryFn: () => unwrap(api.GET('/api/v1/stock-transactions/{id}', { params: { path: { id } } })),
    enabled: !!id,
  });
}

export function useInventoryBalances(params: BalanceListParams, enabled = true) {
  return useQuery({
    queryKey: stockKeys.balances(params),
    queryFn: () => unwrap(api.GET('/api/v1/inventory/balances', { params: { query: params } })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useLedger(params: LedgerListParams, enabled = true) {
  return useQuery({
    queryKey: stockKeys.ledger(params),
    queryFn: () => unwrap(api.GET('/api/v1/inventory/ledger', { params: { query: params } })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** issue: IN_STOCK assets (never DAMAGED) · transfer: also DAMAGED, REPAIRED and on-shelf assets in repair (moving those needs asset.override). */
export type AvailabilityPurpose = 'issue' | 'transfer';

export function useAvailability(productId: string | undefined, warehouseId: string | undefined, purpose: AvailabilityPurpose = 'issue') {
  return useQuery({
    queryKey: stockKeys.availability(productId ?? '', warehouseId ?? '', purpose),
    queryFn: () =>
      unwrap(api.GET('/api/v1/inventory/availability', { params: { query: { productId: productId!, warehouseId: warehouseId!, purpose } } })),
    enabled: !!productId && !!warehouseId,
    staleTime: 5_000,
  });
}

export function useRequesters(search: string, enabled: boolean) {
  return useQuery({
    queryKey: stockKeys.requesters(search),
    queryFn: () => unwrap(api.GET('/api/v1/stock-out/requesters', { params: { query: { search: search || undefined } } })),
    enabled,
    staleTime: 30_000,
  });
}

/** After posting: balances, ledgers, documents, product stock and warehouse statistics are stale. */
function useStockInvalidate() {
  const qc = useQueryClient();
  return (doc: StockDocumentDetail) => {
    qc.setQueryData(stockKeys.document(doc.id), doc);
    void qc.invalidateQueries({ queryKey: ['stock'], predicate: (q) => !(q.queryKey[1] === 'document' && q.queryKey[2] === doc.id) });
    void qc.invalidateQueries({ queryKey: ['products'] });
    void qc.invalidateQueries({ queryKey: ['warehouses'] });
    void qc.invalidateQueries({ queryKey: ['locations'] });
  };
}

export function usePostStockIn() {
  const invalidate = useStockInvalidate();
  return useMutation({
    mutationFn: ({ body, key }: { body: StockInBody; key: string }) =>
      unwrap(api.POST('/api/v1/stock-in', { params: { header: { 'Idempotency-Key': key } }, body })),
    onSuccess: invalidate,
  });
}

export function usePostStockOut() {
  const invalidate = useStockInvalidate();
  return useMutation({
    mutationFn: ({ body, key }: { body: StockOutBody; key: string }) =>
      unwrap(api.POST('/api/v1/stock-out', { params: { header: { 'Idempotency-Key': key } }, body })),
    onSuccess: invalidate,
  });
}

/** 1) ask the API for a signed URL, 2) PUT the file to Supabase Storage, 3) let the API verify and record it. */
export function useUploadAttachment(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, description }: { file: File; description?: string }) => {
      const ticket = await unwrap(
        api.POST('/api/v1/stock-transactions/{id}/attachments/upload-url', {
          params: { path: { id: documentId } },
          body: { fileName: file.name, mimeType: file.type as AttachmentMime, sizeBytes: file.size },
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
        api.POST('/api/v1/stock-transactions/{id}/attachments', {
          params: { path: { id: documentId } },
          body: { storagePath: ticket.storagePath, fileName: file.name, description: description || null },
        }),
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: stockKeys.document(documentId) }),
  });
}

export function useRemoveAttachment(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) =>
      unwrap(api.DELETE('/api/v1/stock-transactions/{id}/attachments/{attachmentId}', { params: { path: { id: documentId, attachmentId } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: stockKeys.document(documentId) }),
  });
}

/** Active slots of a warehouse (stock-in destinations), paging through the flat location list. */
export function useWarehouseSlots(warehouseId: string | undefined) {
  return useQuery({
    queryKey: ['locations', 'slots', warehouseId ?? ''] as const,
    queryFn: async () => {
      const all: Schemas['LocationDto'][] = [];
      for (let page = 1; ; page++) {
        const res = await unwrap(
          api.GET('/api/v1/warehouses/{warehouseId}/locations', {
            params: { path: { warehouseId: warehouseId! }, query: { page, pageSize: 100, level: 'SLOT', sort: 'fullCode:asc' } },
          }),
        );
        all.push(...res.data);
        if (page >= res.meta.totalPages) return all;
      }
    },
    enabled: !!warehouseId,
    staleTime: 60_000,
  });
}
