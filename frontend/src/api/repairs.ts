// File: frontend/src/api/repairs.ts
// React Query hooks for V3 Repair Management: requests (list, stats, detail), the workflow
// (receive / assign / start / wait parts / complete / close / cancel), repair logs with parts and
// photos / files (BEFORE / AFTER) through the same signed-upload flow as stock documents.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Schemas, unwrap } from './client';
import type { paths } from './schema';
import type { AttachmentMime } from './stock';

export type RepairRequest = Schemas['RepairDto'];
export type RepairDetail = Schemas['RepairDetailDto'];
export type RepairSummary = Schemas['RepairSummaryDto'];
export type RepairLog = Schemas['RepairLogDto'];
export type RepairStats = Schemas['RepairStatsDto'];
export type Technician = Schemas['TechnicianDto'];
export type RepairStatus = RepairRequest['status'];
export type RepairPriority = RepairRequest['priority'];
export type RepairProblemType = RepairRequest['problemType'];
export type RepairOutcome = NonNullable<RepairRequest['outcome']>;
export type RepairActions = RepairDetail['actions'];
export type CreateRepairBody = Schemas['CreateRepairDto'];
export type StartRepairBody = Schemas['StartRepairDto'];
export type CompleteRepairBody = Schemas['CompleteRepairDto'];
export type RepairLogBody = Schemas['CreateRepairLogDto'];
export type IssuedPart = Schemas['IssuedPartDto'];
export type IssuePartsBody = Schemas['IssuePartsDto'];
export type ReturnPartsBody = Schemas['ReturnPartsDto'];
export type RepairAttachment = Schemas['AttachmentDto'];
export type AttachmentTag = NonNullable<RepairAttachment['tag']>;
export type RepairListParams = NonNullable<paths['/api/v1/repairs']['get']['parameters']['query']>;

export const REPAIR_STATUSES: RepairStatus[] = [
  'REPAIR_REQUESTED',
  'RECEIVED',
  'DIAGNOSING',
  'UNDER_REPAIR',
  'WAITING_PARTS',
  'COMPLETED',
  'UNREPAIRABLE',
  'CLOSED',
  'CANCELLED',
];
export const ACTIVE_REPAIR_STATUSES: RepairStatus[] = ['REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS'];
export const REPAIR_PRIORITIES: RepairPriority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];
export const REPAIR_PROBLEM_TYPES: RepairProblemType[] = [
  'POWER_FAILURE',
  'HARDWARE_FAILURE',
  'NETWORK_PROBLEM',
  'DISPLAY_PROBLEM',
  'SOFTWARE_PROBLEM',
  'PHYSICAL_DAMAGE',
  'OTHER',
];
export const REPAIR_OUTCOMES: RepairOutcome[] = ['REPAIRED', 'NOT_REPAIRED'];

/** Workflow steps with a plain remark body (the others have their own forms). */
export type SimpleRepairAction = 'receive' | 'diagnose' | 'wait-parts' | 'close';

export const repairKeys = {
  all: ['repairs'] as const,
  list: (params: RepairListParams) => ['repairs', 'list', params] as const,
  stats: (warehouseId: string) => ['repairs', 'stats', warehouseId] as const,
  detail: (id: string) => ['repairs', 'detail', id] as const,
  attachments: (id: string) => ['repairs', 'attachments', id] as const,
  technicians: (warehouseId: string) => ['repairs', 'technicians', warehouseId] as const,
};

export function useRepairRequests(params: RepairListParams) {
  return useQuery({
    queryKey: repairKeys.list(params),
    queryFn: () => unwrap(api.GET('/api/v1/repairs', { params: { query: params } })),
    placeholderData: keepPreviousData,
  });
}

export function useRepairStats(warehouseId?: string, enabled = true) {
  return useQuery({
    queryKey: repairKeys.stats(warehouseId ?? ''),
    queryFn: () => unwrap(api.GET('/api/v1/repairs/stats', { params: { query: { warehouseId: warehouseId || undefined } } })),
    staleTime: 15_000,
    enabled,
  });
}

export function useRepairRequest(id: string) {
  return useQuery({
    queryKey: repairKeys.detail(id),
    queryFn: () => unwrap(api.GET('/api/v1/repairs/{id}', { params: { path: { id } } })),
    enabled: !!id,
  });
}

export function useTechnicians(warehouseId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: repairKeys.technicians(warehouseId ?? ''),
    queryFn: () => unwrap(api.GET('/api/v1/repairs/technicians', { params: { query: { warehouseId: warehouseId || undefined } } })),
    enabled,
    staleTime: 60_000,
  });
}

export function useRepairAttachments(id: string) {
  return useQuery({
    queryKey: repairKeys.attachments(id),
    queryFn: () => unwrap(api.GET('/api/v1/repairs/{id}/attachments', { params: { path: { id } } })),
    enabled: !!id,
  });
}

/** A repair change also changes the asset (status, condition, timeline) and the notification list. */
function useRepairInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: repairKeys.all });
    void qc.invalidateQueries({ queryKey: ['assets'] });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function useCreateRepair() {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: (body: CreateRepairBody) => unwrap(api.POST('/api/v1/repairs', { body })),
    onSuccess: invalidate,
  });
}

export function useSimpleRepairAction(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: ({ action, remark, technicianId }: { action: SimpleRepairAction; remark?: string; technicianId?: string }) => {
      const body = { remark: remark?.trim() || null };
      if (action === 'receive') {
        return unwrap(api.POST('/api/v1/repairs/{id}/receive', { params: { path: { id } }, body: { ...body, technicianId: technicianId || undefined } }));
      }
      if (action === 'diagnose') return unwrap(api.POST('/api/v1/repairs/{id}/diagnose', { params: { path: { id } }, body }));
      if (action === 'wait-parts') return unwrap(api.POST('/api/v1/repairs/{id}/wait-parts', { params: { path: { id } }, body }));
      return unwrap(api.POST('/api/v1/repairs/{id}/close', { params: { path: { id } }, body }));
    },
    onSuccess: invalidate,
  });
}

export function useAssignRepair(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: ({ technicianId, remark }: { technicianId: string; remark?: string }) =>
      unwrap(api.POST('/api/v1/repairs/{id}/assign', { params: { path: { id } }, body: { technicianId, remark: remark?.trim() || null } })),
    onSuccess: invalidate,
  });
}

export function useStartRepair(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: (body: StartRepairBody) => unwrap(api.POST('/api/v1/repairs/{id}/start', { params: { path: { id } }, body })),
    onSuccess: invalidate,
  });
}

export function useCompleteRepair(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: (body: CompleteRepairBody) => unwrap(api.POST('/api/v1/repairs/{id}/complete', { params: { path: { id } }, body })),
    onSuccess: invalidate,
  });
}

export function useCancelRepair(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: (reason: string) => unwrap(api.POST('/api/v1/repairs/{id}/cancel', { params: { path: { id } }, body: { reason } })),
    onSuccess: invalidate,
  });
}

/** Spare parts change stock too: balances, lots, documents and availability. */
function usePartsInvalidate() {
  const qc = useQueryClient();
  const repair = useRepairInvalidate();
  return () => {
    repair();
    void qc.invalidateQueries({ queryKey: ['stock'] }); // balances, lots, documents, availability
  };
}

/** Issue spare parts (STOCK_OUT linked to the request): one Idempotency-Key per dialog, kept across retries. */
export function useIssueRepairParts(id: string) {
  const invalidate = usePartsInvalidate();
  return useMutation({
    mutationFn: ({ key, body }: { key: string; body: IssuePartsBody }) =>
      unwrap(api.POST('/api/v1/repairs/{id}/parts', { params: { path: { id }, header: { 'Idempotency-Key': key } }, body })),
    onSuccess: invalidate,
  });
}

/** Return unused spare parts (RETURN of the issued lines). */
export function useReturnRepairParts(id: string) {
  const invalidate = usePartsInvalidate();
  return useMutation({
    mutationFn: ({ key, body }: { key: string; body: ReturnPartsBody }) =>
      unwrap(api.POST('/api/v1/repairs/{id}/parts/return', { params: { path: { id }, header: { 'Idempotency-Key': key } }, body })),
    onSuccess: invalidate,
  });
}

export function useAddRepairLog(id: string) {
  const invalidate = useRepairInvalidate();
  return useMutation({
    mutationFn: (body: RepairLogBody) => unwrap(api.POST('/api/v1/repairs/{id}/logs', { params: { path: { id } }, body })),
    onSuccess: invalidate,
  });
}

/** 1) signed upload URL, 2) PUT to Storage, 3) the API verifies and records it with its tag. */
export function useUploadRepairAttachment(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, tag }: { file: File; tag?: AttachmentTag | null }) => {
      const ticket = await unwrap(
        api.POST('/api/v1/repairs/{id}/attachments/upload-url', {
          params: { path: { id } },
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
        api.POST('/api/v1/repairs/{id}/attachments', {
          params: { path: { id } },
          body: { storagePath: ticket.storagePath, fileName: file.name, description: null, tag: tag ?? null },
        }),
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: repairKeys.attachments(id) }),
  });
}

export function useRemoveRepairAttachment(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) =>
      unwrap(api.DELETE('/api/v1/repairs/{id}/attachments/{attachmentId}', { params: { path: { id, attachmentId } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: repairKeys.attachments(id) }),
  });
}
