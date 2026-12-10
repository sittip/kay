// File: frontend/src/api/movements.ts
// React Query hooks for Phase 8: transfers, returns, adjustments, reversals and stock counts.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Schemas, unwrap } from './client';
import type { paths } from './schema';
import { stockKeys, type StockDocumentDetail } from './stock';

export type TransferBody = Schemas['CreateTransferDto'];
export type ReturnBody = Schemas['CreateReturnDto'];
export type AdjustmentBody = Schemas['CreateAdjustmentDto'];
export type AdjustmentReasonCode = Schemas['AdjustmentReasonCode'];
export type ReturnableItem = Schemas['ReturnableItemDto'];
export type StockCount = Schemas['StockCountDto'];
export type StockCountDetail = Schemas['StockCountDetailDto'];
export type StockCountItem = Schemas['StockCountItemDto'];
export type StockCountStatus = Schemas['StockCountStatus'];
export type PostCountResult = Schemas['PostStockCountResultDto'];
export type ScanCountBody = Schemas['ScanCountDto'];

export type ReturnableParams = NonNullable<paths['/api/v1/returns/returnable']['get']['parameters']['query']>;
export type CountListParams = NonNullable<paths['/api/v1/stock-counts']['get']['parameters']['query']>;
export type CountItemsParams = NonNullable<paths['/api/v1/stock-counts/{id}/items']['get']['parameters']['query']>;

/** Manual adjustment reasons (COUNT_VARIANCE is reserved for posted stock counts). */
export const ADJUSTMENT_REASONS: AdjustmentReasonCode[] = ['DAMAGED', 'LOST', 'FOUND', 'DATA_CORRECTION', 'EXPIRED', 'OTHER'];
export const COUNT_STATUSES: StockCountStatus[] = ['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'];

export const movementKeys = {
  returnable: (params: ReturnableParams) => ['stock', 'returnable', params] as const,
  counts: (params: CountListParams) => ['stock', 'counts', params] as const,
  count: (id: string) => ['stock', 'count', id] as const,
  countItems: (id: string, params: CountItemsParams) => ['stock', 'count-items', id, params] as const,
};

/** A posted document changes balances, ledgers, documents, assets and warehouse statistics. */
function useDocumentPosted() {
  const qc = useQueryClient();
  return (doc: StockDocumentDetail) => {
    qc.setQueryData(stockKeys.document(doc.id), doc);
    void qc.invalidateQueries({ queryKey: ['stock'], predicate: (q) => !(q.queryKey[1] === 'document' && q.queryKey[2] === doc.id) });
    for (const key of ['products', 'warehouses', 'locations', 'assets']) void qc.invalidateQueries({ queryKey: [key] });
  };
}

const withKey = (key: string) => ({ header: { 'Idempotency-Key': key } });

export function usePostTransfer() {
  const posted = useDocumentPosted();
  return useMutation({
    mutationFn: ({ body, key }: { body: TransferBody; key: string }) => unwrap(api.POST('/api/v1/transfers', { params: withKey(key), body })),
    onSuccess: posted,
  });
}

export function usePostReturn() {
  const posted = useDocumentPosted();
  return useMutation({
    mutationFn: ({ body, key }: { body: ReturnBody; key: string }) => unwrap(api.POST('/api/v1/returns', { params: withKey(key), body })),
    onSuccess: posted,
  });
}

export function usePostAdjustment() {
  const posted = useDocumentPosted();
  return useMutation({
    mutationFn: ({ body, key }: { body: AdjustmentBody; key: string }) => unwrap(api.POST('/api/v1/adjustments', { params: withKey(key), body })),
    onSuccess: posted,
  });
}

export function useReverseDocument(id: string) {
  const posted = useDocumentPosted();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reason, transactionDate, key }: { reason: string; transactionDate?: string; key: string }) =>
      unwrap(api.POST('/api/v1/stock-transactions/{id}/reverse', { params: { path: { id }, ...withKey(key) }, body: { reason, transactionDate } })),
    onSuccess: (doc) => {
      posted(doc);
      void qc.invalidateQueries({ queryKey: stockKeys.document(id) });
    },
  });
}

export function useReturnable(params: ReturnableParams, enabled = true) {
  return useQuery({
    queryKey: movementKeys.returnable(params),
    queryFn: () => unwrap(api.GET('/api/v1/returns/returnable', { params: { query: params } })),
    enabled,
    placeholderData: keepPreviousData,
  });
}

// ------------------------------------------------------------------------------------------ stock counts

export function useStockCounts(params: CountListParams) {
  return useQuery({
    queryKey: movementKeys.counts(params),
    queryFn: () => unwrap(api.GET('/api/v1/stock-counts', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useStockCount(id: string) {
  return useQuery({
    queryKey: movementKeys.count(id),
    queryFn: () => unwrap(api.GET('/api/v1/stock-counts/{id}', { params: { path: { id } } })),
    enabled: !!id,
  });
}

export function useStockCountItems(id: string, params: CountItemsParams, enabled = true) {
  return useQuery({
    queryKey: movementKeys.countItems(id, params),
    queryFn: () => unwrap(api.GET('/api/v1/stock-counts/{id}/items', { params: { path: { id }, query: params } })),
    enabled: !!id && enabled,
    placeholderData: keepPreviousData,
  });
}

/** Header and lines of a count change together: refresh both (and the list). */
function useCountChanged(id: string) {
  const qc = useQueryClient();
  return (count?: StockCountDetail) => {
    if (count) qc.setQueryData(movementKeys.count(id), count);
    void qc.invalidateQueries({ queryKey: ['stock', 'count', id] });
    void qc.invalidateQueries({ queryKey: ['stock', 'count-items', id] });
    void qc.invalidateQueries({ queryKey: ['stock', 'counts'] });
  };
}

export function useCreateStockCount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas['CreateStockCountDto']) => unwrap(api.POST('/api/v1/stock-counts', { body })),
    onSuccess: (count) => {
      qc.setQueryData(movementKeys.count(count.id), count);
      void qc.invalidateQueries({ queryKey: ['stock', 'counts'] });
    },
  });
}

type CountAction = 'start' | 'complete' | 'reopen';

export function useCountAction(id: string) {
  const changed = useCountChanged(id);
  return useMutation({
    mutationFn: (action: CountAction) => {
      const params = { params: { path: { id } } };
      if (action === 'start') return unwrap(api.POST('/api/v1/stock-counts/{id}/start', params));
      if (action === 'complete') return unwrap(api.POST('/api/v1/stock-counts/{id}/complete', params));
      return unwrap(api.POST('/api/v1/stock-counts/{id}/reopen', params));
    },
    onSuccess: changed,
  });
}

export function useCancelStockCount(id: string) {
  const changed = useCountChanged(id);
  return useMutation({
    mutationFn: (reason: string) => unwrap(api.POST('/api/v1/stock-counts/{id}/cancel', { params: { path: { id } }, body: { reason } })),
    onSuccess: changed,
  });
}

export function useRecordCounts(id: string) {
  const changed = useCountChanged(id);
  return useMutation({
    mutationFn: (items: Schemas['CountUpdateDto'][]) => unwrap(api.PATCH('/api/v1/stock-counts/{id}/items', { params: { path: { id } }, body: { items } })),
    onSuccess: () => changed(),
  });
}

export function useScanCount(id: string) {
  const changed = useCountChanged(id);
  return useMutation({
    mutationFn: (body: ScanCountBody) => unwrap(api.POST('/api/v1/stock-counts/{id}/items/scan', { params: { path: { id } }, body })),
    onSuccess: () => changed(),
  });
}

export function usePostStockCount(id: string) {
  const changed = useCountChanged(id);
  const qc = useQueryClient();
  return useMutation({
    // No Idempotency-Key: the count's own status makes a second post fail (409 COUNT_INVALID_STATUS).
    mutationFn: () => unwrap(api.POST('/api/v1/stock-counts/{id}/post', { params: { path: { id } } })),
    onSuccess: (result) => {
      changed(result.count);
      void qc.invalidateQueries({ queryKey: ['stock'] });
      for (const key of ['products', 'warehouses', 'locations', 'assets']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
