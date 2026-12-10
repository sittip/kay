// File: frontend/src/api/warehouses.ts
// React Query hooks for Phase 5: warehouses and the location tree (ZONE > RACK > SHELF > SLOT).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ifMatch, type Schemas, unwrap } from './client';

export type Warehouse = Schemas['WarehouseDto'];
export type LocationNode = Schemas['LocationTreeNodeDto'];
export type LocationDetail = Schemas['LocationDetailDto'];
export type LocationLevel = LocationDetail['level'];
export const LOCATION_LEVELS: LocationLevel[] = ['ZONE', 'RACK', 'SHELF', 'SLOT'];

export const warehouseKeys = {
  // ['warehouses', includeInactive] is also used by the Phase 3 hook (hooks.ts): same data.
  list: (includeInactive: boolean) => ['warehouses', includeInactive] as const,
  detail: (id: string) => ['warehouses', 'detail', id] as const,
  tree: (warehouseId: string, includeInactive: boolean) => ['locations', 'tree', warehouseId, includeInactive] as const,
  location: (id: string) => ['locations', 'detail', id] as const,
  contents: (id: string, includeChildren: boolean) => ['locations', 'contents', id, includeChildren] as const,
  labels: (warehouseId: string, rootId: string | undefined) => ['locations', 'labels', warehouseId, rootId ?? ''] as const,
};

/** The level a new child gets (null: a slot cannot have children). */
export function childLevel(level: LocationLevel | null): LocationLevel | null {
  if (level === null) return 'ZONE';
  const i = LOCATION_LEVELS.indexOf(level);
  return LOCATION_LEVELS[i + 1] ?? null;
}

// --- warehouses --------------------------------------------------------------------------------

export function useWarehouseList(includeInactive: boolean) {
  return useQuery({
    queryKey: warehouseKeys.list(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/warehouses', { params: { query: { includeInactive } } })),
  });
}

export function useWarehouse(id: string) {
  return useQuery({
    queryKey: warehouseKeys.detail(id),
    queryFn: () => unwrap(api.GET('/api/v1/warehouses/{id}', { params: { path: { id } } })),
  });
}

function useWarehouseCache() {
  const qc = useQueryClient();
  return (w: Warehouse) => {
    qc.setQueryData(warehouseKeys.detail(w.id), w);
    void qc.invalidateQueries({ queryKey: ['warehouses'], predicate: (q) => q.queryKey[1] !== 'detail' });
  };
}

export function useSaveWarehouse() {
  const cache = useWarehouseCache();
  return useMutation({
    mutationFn: ({ id, version, body }: { id?: string; version?: string; body: Schemas['CreateWarehouseDto'] }) => {
      if (!id) return unwrap(api.POST('/api/v1/warehouses', { body }));
      // The code never changes once created (the API rejects it in an update).
      const { code: _code, ...update } = body;
      return unwrap(api.PATCH('/api/v1/warehouses/{id}', { params: { path: { id }, header: version ? ifMatch(version) : undefined }, body: update }));
    },
    onSuccess: cache,
  });
}

export function useSetWarehouseStatus() {
  const cache = useWarehouseCache();
  return useMutation({
    mutationFn: ({ id, version, isActive }: { id: string; version: string; isActive: boolean }) =>
      unwrap(api.PATCH('/api/v1/warehouses/{id}/status', { params: { path: { id }, header: ifMatch(version) }, body: { isActive } })),
    onSuccess: cache,
  });
}

// --- locations ---------------------------------------------------------------------------------

export function useLocationTree(warehouseId: string, includeInactive: boolean) {
  return useQuery({
    queryKey: warehouseKeys.tree(warehouseId, includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/warehouses/{warehouseId}/locations/tree', { params: { path: { warehouseId }, query: { includeInactive } } })),
    enabled: !!warehouseId,
  });
}

export function useLocation(id: string | undefined) {
  return useQuery({
    queryKey: warehouseKeys.location(id ?? ''),
    queryFn: () => unwrap(api.GET('/api/v1/locations/{id}', { params: { path: { id: id! } } })),
    enabled: !!id,
  });
}

export function useLocationContents(id: string | undefined, includeChildren: boolean, enabled: boolean) {
  return useQuery({
    queryKey: warehouseKeys.contents(id ?? '', includeChildren),
    queryFn: () => unwrap(api.GET('/api/v1/locations/{id}/contents', { params: { path: { id: id! }, query: { includeChildren } } })),
    enabled: !!id && enabled,
  });
}

/** Every location of a warehouse (or of a subtree), for printing labels. Pages through the flat list. */
export function useLocationsForLabels(warehouseId: string, rootId: string | undefined) {
  return useQuery({
    queryKey: warehouseKeys.labels(warehouseId, rootId),
    queryFn: async () => {
      const all: Schemas['LocationDto'][] = [];
      for (let page = 1; ; page++) {
        const res = await unwrap(
          api.GET('/api/v1/warehouses/{warehouseId}/locations', {
            params: { path: { warehouseId }, query: { page, pageSize: 100, withinId: rootId, sort: 'fullCode:asc' } },
          }),
        );
        all.push(...res.data);
        if (page >= res.meta.totalPages) return all;
      }
    },
    enabled: !!warehouseId,
  });
}

/** After any change to the tree: the tree, the location details and the warehouse statistics are stale. */
function useLocationInvalidate() {
  const qc = useQueryClient();
  return (location?: LocationDetail) => {
    if (location) qc.setQueryData(warehouseKeys.location(location.id), location);
    void qc.invalidateQueries({ queryKey: ['locations'], predicate: (q) => !(location && q.queryKey[1] === 'detail' && q.queryKey[2] === location.id) });
    void qc.invalidateQueries({ queryKey: ['warehouses'] });
  };
}

export function useCreateLocation(warehouseId: string) {
  const invalidate = useLocationInvalidate();
  return useMutation({
    mutationFn: (body: Schemas['CreateLocationDto']) =>
      unwrap(api.POST('/api/v1/warehouses/{warehouseId}/locations', { params: { path: { warehouseId } }, body })),
    onSuccess: invalidate,
  });
}

export function useUpdateLocation() {
  const invalidate = useLocationInvalidate();
  return useMutation({
    mutationFn: ({ id, version, body }: { id: string; version: string; body: Schemas['UpdateLocationDto'] }) =>
      unwrap(api.PATCH('/api/v1/locations/{id}', { params: { path: { id }, header: ifMatch(version) }, body })),
    onSuccess: invalidate,
  });
}

export function useSetLocationStatus() {
  const invalidate = useLocationInvalidate();
  return useMutation({
    mutationFn: ({ id, version, isActive }: { id: string; version: string; isActive: boolean }) =>
      unwrap(api.PATCH('/api/v1/locations/{id}/status', { params: { path: { id }, header: ifMatch(version) }, body: { isActive } })),
    onSuccess: invalidate,
  });
}

export function useBulkCreateLocations(warehouseId: string) {
  const invalidate = useLocationInvalidate();
  return useMutation({
    mutationFn: (body: Schemas['BulkCreateLocationsDto']) =>
      unwrap(api.POST('/api/v1/warehouses/{warehouseId}/locations/bulk', { params: { path: { warehouseId } }, body })),
    onSuccess: () => invalidate(),
  });
}

/** Scanner: a location QR payload ("LOC:<warehouse>:<full code>"). */
export function lookupLocation(code: string, warehouseId?: string) {
  return unwrap(api.GET('/api/v1/locations/lookup', { params: { query: { code, warehouseId } } }));
}

/** Scanner: a product SKU / barcode. */
export function lookupProduct(code: string) {
  return unwrap(api.GET('/api/v1/products/lookup', { params: { query: { code } } }));
}
