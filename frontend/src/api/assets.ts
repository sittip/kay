// File: frontend/src/api/assets.ts
// React Query hooks for Phase 7: assets (list, stats, lookup, detail, timeline) and their lifecycle
// (edit, repairs, IN_STOCK <-> DAMAGED, disposal).
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ifMatch, type Schemas, unwrap } from './client';
import type { paths } from './schema';
import { newIdempotencyKey } from './stock';

export type Asset = Schemas['AssetDto'];
export type AssetDetail = Schemas['AssetDetailDto'];
export type AssetHistoryEntry = Schemas['AssetHistoryDto'];
export type AssetAssignment = Schemas['AssetAssignmentDto'];
export type AssetStats = Schemas['AssetStatsDto'];
export type Repair = Schemas['RepairDto'];
export type AssetStatus = Asset['status'];
export type AssetCondition = Asset['condition'];
export type WarrantyState = Asset['warrantyState'];
export type RepairStatus = Repair['status'];
export type DisposalMethod = Schemas['DisposeAssetDto']['method'];
export type UpdateAssetBody = Schemas['UpdateAssetDto'];
export type SendToRepairBody = Schemas['SendToRepairDto'];
export type CompleteRepairBody = Schemas['CompleteRepairDto'];
export type ChangeStatusBody = Schemas['ChangeAssetStatusDto'];
export type DisposeBody = Schemas['DisposeAssetDto'];

export type AssetListParams = NonNullable<paths['/api/v1/assets']['get']['parameters']['query']>;
export type RepairListParams = NonNullable<paths['/api/v1/repairs']['get']['parameters']['query']>;

export const ASSET_STATUSES: AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED'];
export const ASSET_CONDITIONS: AssetCondition[] = ['NEW', 'GOOD', 'FAIR', 'DAMAGED', 'BROKEN'];
export const WARRANTY_STATES: WarrantyState[] = ['ACTIVE', 'EXPIRING', 'EXPIRED', 'NONE'];
export const DISPOSAL_METHODS: DisposalMethod[] = ['SOLD', 'SCRAPPED', 'DONATED', 'WRITTEN_OFF'];
export const REPAIR_STATUSES: RepairStatus[] = ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];

export const assetKeys = {
  list: (params: AssetListParams) => ['assets', 'list', params] as const,
  stats: (warehouseId: string) => ['assets', 'stats', warehouseId] as const,
  detail: (id: string) => ['assets', 'detail', id] as const,
  history: (id: string) => ['assets', 'history', id] as const,
  assignments: (id: string) => ['assets', 'assignments', id] as const,
  repairs: (id: string) => ['assets', 'repairs', id] as const,
  byIds: (ids: string[]) => ['assets', 'byIds', ids] as const,
  repairList: (params: RepairListParams) => ['repairs', params] as const,
};

export function useAssets(params: AssetListParams, enabled = true) {
  return useQuery({
    queryKey: assetKeys.list(params),
    queryFn: () => unwrap(api.GET('/api/v1/assets', { params: { query: params } })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useAssetStats(warehouseId?: string) {
  return useQuery({
    queryKey: assetKeys.stats(warehouseId ?? ''),
    queryFn: () => unwrap(api.GET('/api/v1/assets/stats', { params: { query: { warehouseId: warehouseId || undefined } } })),
    staleTime: 15_000,
  });
}

export function useAsset(id: string) {
  return useQuery({
    queryKey: assetKeys.detail(id),
    queryFn: () => unwrap(api.GET('/api/v1/assets/{id}', { params: { path: { id } } })),
    enabled: !!id,
  });
}

export function useAssetHistory(id: string) {
  return useQuery({
    queryKey: assetKeys.history(id),
    queryFn: () => unwrap(api.GET('/api/v1/assets/{id}/history', { params: { path: { id }, query: { limit: 200 } } })),
    enabled: !!id,
  });
}

export function useAssetAssignments(id: string, enabled = true) {
  return useQuery({
    queryKey: assetKeys.assignments(id),
    queryFn: () => unwrap(api.GET('/api/v1/assets/{id}/assignments', { params: { path: { id } } })),
    enabled: !!id && enabled,
  });
}

export function useAssetRepairs(id: string, enabled = true) {
  return useQuery({
    queryKey: assetKeys.repairs(id),
    queryFn: () => unwrap(api.GET('/api/v1/assets/{id}/repairs', { params: { path: { id } } })),
    enabled: !!id && enabled,
  });
}

/** Several assets by id (label sheet): one detail request each, at most 60 at a time. */
export function useAssetsByIds(ids: string[]) {
  return useQuery({
    queryKey: assetKeys.byIds(ids),
    queryFn: () => Promise.all(ids.slice(0, 60).map((id) => unwrap(api.GET('/api/v1/assets/{id}', { params: { path: { id } } })))),
    enabled: ids.length > 0,
  });
}

export function useRepairs(params: RepairListParams) {
  return useQuery({
    queryKey: assetKeys.repairList(params),
    queryFn: () => unwrap(api.GET('/api/v1/repairs', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function lookupAsset(code: string) {
  return unwrap(api.GET('/api/v1/assets/lookup', { params: { query: { code } } }));
}

/** Any asset change: lists, stats, timelines and (for disposals) stock data are stale. */
function useAssetInvalidate() {
  const qc = useQueryClient();
  return (stock = false) => {
    void qc.invalidateQueries({ queryKey: ['assets'] });
    void qc.invalidateQueries({ queryKey: ['repairs'] });
    if (stock) {
      void qc.invalidateQueries({ queryKey: ['stock'] });
      void qc.invalidateQueries({ queryKey: ['products'] });
      void qc.invalidateQueries({ queryKey: ['warehouses'] });
      void qc.invalidateQueries({ queryKey: ['locations'] });
    }
  };
}

export function useUpdateAsset(id: string) {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: ({ body, version }: { body: UpdateAssetBody; version: string }) =>
      unwrap(api.PATCH('/api/v1/assets/{id}', { params: { path: { id }, header: ifMatch(version) }, body })),
    onSuccess: () => invalidate(),
  });
}

export function useSendToRepair(id: string) {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: (body: SendToRepairBody) => unwrap(api.POST('/api/v1/assets/{id}/repairs', { params: { path: { id } }, body })),
    onSuccess: () => invalidate(true),
  });
}

export function useCompleteRepair() {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: ({ repairId, body }: { repairId: string; body: CompleteRepairBody }) =>
      unwrap(api.PATCH('/api/v1/repairs/{id}/complete', { params: { path: { id: repairId } }, body })),
    onSuccess: () => invalidate(true),
  });
}

export function useCancelRepair() {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: ({ repairId, reason }: { repairId: string; reason: string }) =>
      unwrap(api.PATCH('/api/v1/repairs/{id}/cancel', { params: { path: { id: repairId } }, body: { reason } })),
    onSuccess: () => invalidate(true),
  });
}

export function useChangeAssetStatus(id: string) {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: (body: ChangeStatusBody) => unwrap(api.POST('/api/v1/assets/{id}/status', { params: { path: { id } }, body })),
    onSuccess: () => invalidate(true),
  });
}

/** Disposal posts an ADJUSTMENT document: one Idempotency-Key per dialog, kept across retries. */
export function useDisposeAsset(id: string) {
  const invalidate = useAssetInvalidate();
  return useMutation({
    mutationFn: ({ body, key }: { body: DisposeBody; key: string }) =>
      unwrap(api.POST('/api/v1/assets/{id}/dispose', { params: { path: { id }, header: { 'Idempotency-Key': key } }, body })),
    onSuccess: () => invalidate(true),
  });
}

export { newIdempotencyKey };
