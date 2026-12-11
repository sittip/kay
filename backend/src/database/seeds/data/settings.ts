// File: backend/src/database/seeds/data/settings.ts
export interface SettingSeed {
  key: string;
  value: unknown;
  valueType: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'JSON';
  description: string;
  isPublic: boolean;
}

export const SETTINGS: readonly SettingSeed[] = [
  { key: 'company.name', value: 'Demo Company Co., Ltd.', valueType: 'STRING', description: 'Company name (EN) for documents and PDF headers', isPublic: true },
  { key: 'company.name_th', value: 'บริษัท เดโม จำกัด', valueType: 'STRING', description: 'Company name (TH)', isPublic: true },
  { key: 'locale.default', value: 'th', valueType: 'STRING', description: 'Default UI language (th|en)', isPublic: true },
  { key: 'locale.calendar', value: 'BE', valueType: 'STRING', description: 'Displayed year: BE (พ.ศ.) or CE (ค.ศ.)', isPublic: true },
  { key: 'locale.timezone', value: 'Asia/Bangkok', valueType: 'STRING', description: 'Display timezone', isPublic: true },
  { key: 'stock.capacity_mode', value: 'BLOCK', valueType: 'STRING', description: 'Slot capacity check: BLOCK or WARN', isPublic: false },
  { key: 'stock.allow_backdate_days', value: 7, valueType: 'NUMBER', description: 'Max days a document date may be in the past', isPublic: false },
  { key: 'stock.employee_self_service', value: true, valueType: 'BOOLEAN', description: 'Employees may issue items to themselves', isPublic: true },
  { key: 'asset.warranty_alert_days', value: 60, valueType: 'NUMBER', description: 'Warn this many days before warranty ends', isPublic: false },
  {
    key: 'repair.sla_hours',
    value: { URGENT: 24, HIGH: 72, NORMAL: 168, LOW: 336 },
    valueType: 'JSON',
    description: 'Hours to finish a repair request, by priority (overdue after this)',
    isPublic: true,
  },
  { key: 'attachment.max_size_bytes', value: 20971520, valueType: 'NUMBER', description: 'Max upload size (20 MB)', isPublic: true },
];
