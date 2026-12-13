// File: frontend/src/api/system.ts
// Super Admin tools: audit trail (read-only) and system settings.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ifMatch, type Schemas, unwrap } from './client';
import type { paths } from './schema';

export type AuditLog = Schemas['AuditLogDto'];
export type SystemSetting = Schemas['SystemSettingDto'];
export type AuditLogParams = NonNullable<paths['/api/v1/audit-logs']['get']['parameters']['query']>;

export function useAuditLogs(params: AuditLogParams) {
  return useQuery({
    queryKey: ['audit-logs', params],
    queryFn: () => unwrap(api.GET('/api/v1/audit-logs', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useAuditFacets() {
  return useQuery({ queryKey: ['audit-logs', 'facets'], queryFn: () => unwrap(api.GET('/api/v1/audit-logs/facets')), staleTime: 60_000 });
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => unwrap(api.GET('/api/v1/settings')) });
}

export function useUpdateSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value, version }: { key: string; value: SystemSetting['value']; version: string }) =>
      unwrap(api.PATCH('/api/v1/settings/{key}', { params: { path: { key }, header: ifMatch(version) }, body: { value } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
}
