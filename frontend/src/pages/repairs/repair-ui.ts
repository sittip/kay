// File: frontend/src/pages/repairs/repair-ui.ts
// Pure helpers of the repair pages (mirroring the API rules): who can be reported, the status an asset
// returns to, the part rows of a repair log.
import type { AssetCondition, AssetStatus } from '@/api/assets';
import type { RepairPartBody } from '@/api/repairs';

/** An asset can be reported for repair while it is in service (on the shelf, damaged on the shelf or with a holder). */
export const REPORTABLE_STATUSES: readonly AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'DAMAGED'];
export const canReport = (status: AssetStatus) => REPORTABLE_STATUSES.includes(status);

/** Where the asset goes when the request is closed or cancelled: back to its holder, else the shelf (DAMAGED when broken). */
export const serviceStatus = (holderId: string | null | undefined, condition: AssetCondition): 'ASSIGNED' | 'IN_STOCK' | 'DAMAGED' =>
  holderId ? 'ASSIGNED' : condition === 'DAMAGED' || condition === 'BROKEN' ? 'DAMAGED' : 'IN_STOCK';

const POSITIVE = /^(?!0+(\.0+)?$)\d{1,14}(\.\d{1,4})?$/;

export interface PartRow {
  partName: string;
  quantity: string;
  unit: string;
}

export const emptyPart = (): PartRow => ({ partName: '', quantity: '1', unit: '' });

/** Part rows of the log form: blank rows dropped; errors per row index (name / quantity). */
export function cleanParts(rows: readonly PartRow[]): { parts: RepairPartBody[]; errors: Record<number, 'name' | 'quantity'> } {
  const parts: RepairPartBody[] = [];
  const errors: Record<number, 'name' | 'quantity'> = {};
  rows.forEach((row, i) => {
    const name = row.partName.trim();
    const qty = row.quantity.trim();
    if (!name && (!qty || qty === '1') && !row.unit.trim()) return; // untouched row
    if (!name) errors[i] = 'name';
    else if (!POSITIVE.test(qty)) errors[i] = 'quantity';
    else parts.push({ partName: name, quantity: qty, unit: row.unit.trim() || null });
  });
  return { parts, errors };
}
