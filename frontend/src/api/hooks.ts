// File: frontend/src/api/hooks.ts
// React Query hooks for the Phase 3 endpoints.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ifMatch, type Schemas, unwrap } from './client';

export type UserListParams = {
  page: number;
  pageSize: number;
  search?: string;
  roleId?: string;
  departmentId?: string;
  isActive?: boolean;
  sort?: string;
};

export const queryKeys = {
  users: (params: UserListParams) => ['users', 'list', params] as const,
  user: (id: string) => ['users', 'detail', id] as const,
  roles: ['roles'] as const,
  permissions: ['roles', 'permissions'] as const,
  departments: ['departments'] as const,
  warehouses: (includeInactive: boolean) => ['warehouses', includeInactive] as const,
};

export function useUsers(params: UserListParams) {
  return useQuery({
    queryKey: queryKeys.users(params),
    queryFn: () => unwrap(api.GET('/api/v1/users', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useUser(id: string) {
  return useQuery({ queryKey: queryKeys.user(id), queryFn: () => unwrap(api.GET('/api/v1/users/{id}', { params: { path: { id } } })) });
}

export function useRoles(enabled = true) {
  return useQuery({ queryKey: queryKeys.roles, queryFn: () => unwrap(api.GET('/api/v1/roles')), staleTime: 60_000, enabled });
}

export function usePermissionCatalog() {
  return useQuery({ queryKey: queryKeys.permissions, queryFn: () => unwrap(api.GET('/api/v1/roles/permissions')), staleTime: Infinity });
}

export function useDepartments(enabled = true) {
  return useQuery({ queryKey: queryKeys.departments, queryFn: () => unwrap(api.GET('/api/v1/departments')), staleTime: 300_000, enabled });
}

export function useWarehouses(includeInactive = false, enabled = true) {
  return useQuery({
    queryKey: queryKeys.warehouses(includeInactive),
    queryFn: () => unwrap(api.GET('/api/v1/warehouses', { params: { query: { includeInactive } } })),
    staleTime: 300_000,
    enabled,
  });
}

export function useCreateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas['CreateUserDto']) => unwrap(api.POST('/api/v1/users', { body })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUser(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, version }: { body: Schemas['UpdateUserDto']; version: string }) =>
      unwrap(api.PATCH('/api/v1/users/{id}', { params: { path: { id }, header: ifMatch(version) }, body })),
    onSuccess: (user) => {
      qc.setQueryData(queryKeys.user(id), user);
      void qc.invalidateQueries({ queryKey: ['users', 'list'] });
      void qc.invalidateQueries({ queryKey: queryKeys.roles });
    },
  });
}

export function useReplaceWarehouseAccess(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ items, version }: { items: Schemas['WarehouseAccessItemDto'][]; version: string }) =>
      unwrap(api.PUT('/api/v1/users/{id}/warehouse-access', { params: { path: { id }, header: ifMatch(version) }, body: { items } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.user(id) }),
  });
}

export function useInviteUser(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/users/{id}/invite', { params: { path: { id } } })),
    onSuccess: (user) => {
      qc.setQueryData(queryKeys.user(id), user);
      void qc.invalidateQueries({ queryKey: ['users', 'list'] });
    },
  });
}

export function useUpdateRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body, version }: { id: string; body: Schemas['UpdateRoleDto']; version: string }) =>
      unwrap(api.PATCH('/api/v1/roles/{id}', { params: { path: { id }, header: ifMatch(version) }, body })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.roles }),
  });
}

export function useCreateRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas['CreateRoleDto']) => unwrap(api.POST('/api/v1/roles', { body })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.roles }),
  });
}

export function useDeleteRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, version }: { id: string; version: string }) =>
      unwrap(api.DELETE('/api/v1/roles/{id}', { params: { path: { id }, header: ifMatch(version) } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.roles }),
  });
}

export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas['UpdateMeDto']) => unwrap(api.PATCH('/api/v1/auth/me', { body })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth', 'me'] }),
  });
}
