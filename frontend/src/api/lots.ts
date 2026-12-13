// File: frontend/src/api/lots.ts
// Lots (Phase 3): list, detail, editing descriptive fields and FIFO lot balances for pickers.
// Keys live under ['stock', ...] so posting any stock document refreshes them.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ifMatch, type Schemas, unwrap } from './client';
import type { paths } from './schema';

export type Lot = Schemas['LotDto'];
export type LotDetail = Schemas['LotDetailDto'];
export type LotBalance = Schemas['LotBalanceDto'];
export type UpdateLotBody = Schemas['UpdateLotDto'];
export type LotListParams = NonNullable<paths['/api/v1/lots']['get']['parameters']['query']>;

export const lotKeys = {
  list: (params: LotListParams) => ['stock', 'lots', params] as const,
  detail: (id: string) => ['stock', 'lot', id] as const,
  balances: (productId: string, warehouseId: string, locationId?: string) => ['stock', 'lot-balances', productId, warehouseId, locationId ?? ''] as const,
};

export function useLots(params: LotListParams, enabled = true) {
  return useQuery({
    queryKey: lotKeys.list(params),
    queryFn: () => unwrap(api.GET('/api/v1/lots', { params: { query: params } })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useLot(id: string) {
  return useQuery({ queryKey: lotKeys.detail(id), queryFn: () => unwrap(api.GET('/api/v1/lots/{id}', { params: { path: { id } } })) });
}

export function useLotBalances(productId: string | undefined, warehouseId: string | undefined, locationId?: string) {
  return useQuery({
    queryKey: lotKeys.balances(productId ?? '', warehouseId ?? '', locationId),
    queryFn: () =>
      unwrap(api.GET('/api/v1/inventory/lot-balances', { params: { query: { productId: productId!, warehouseId: warehouseId!, ...(locationId ? { locationId } : {}) } } })),
    enabled: !!productId && !!warehouseId,
  });
}

export function useUpdateLot(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, version }: { body: UpdateLotBody; version: string }) =>
      unwrap(api.PATCH('/api/v1/lots/{id}', { params: { path: { id }, header: ifMatch(version) }, body })),
    onSuccess: (lot) => {
      qc.setQueryData(lotKeys.detail(id), lot);
      void qc.invalidateQueries({ queryKey: ['stock', 'lots'] });
    },
  });
}
