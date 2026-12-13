// File: backend/src/modules/system/setting-rules.ts
// Validation of system_settings values edited through the API. Each known key has a rule with the
// same bounds the readers apply (stock-rules.ts, asset-rules.ts, repair-rules.ts), so a value that
// is accepted here is also used as-is by the system instead of silently falling back to a default.
// Unknown keys cannot be edited (settings are created by the bootstrap only).

export type SettingValueType = 'STRING' | 'NUMBER' | 'BOOLEAN' | 'JSON';

interface SettingRule {
  type: SettingValueType;
  /** Returns an error message, or null when the value is valid. */
  validate(value: unknown): string | null;
}

const ATTACHMENT_HARD_LIMIT = 50 * 1024 * 1024;
const REPAIR_PRIORITIES = ['URGENT', 'HIGH', 'NORMAL', 'LOW'] as const;

const text = (max: number): SettingRule => ({
  type: 'STRING',
  validate: (v) => (typeof v === 'string' && v.trim().length >= 1 && v.length <= max ? null : `must be text of 1-${max} characters`),
});
const oneOf = (...values: string[]): SettingRule => ({
  type: 'STRING',
  validate: (v) => (typeof v === 'string' && values.includes(v) ? null : `must be one of: ${values.join(', ')}`),
});
const integer = (min: number, max: number): SettingRule => ({
  type: 'NUMBER',
  validate: (v) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? null : `must be a whole number from ${min} to ${max}`),
});
const bool: SettingRule = { type: 'BOOLEAN', validate: (v) => (typeof v === 'boolean' ? null : 'must be true or false') };

function isTimeZone(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export const SETTING_RULES: Readonly<Record<string, SettingRule>> = {
  'company.name': text(200),
  'company.name_th': text(200),
  'locale.default': oneOf('th', 'en'),
  'locale.calendar': oneOf('BE', 'CE'),
  'locale.timezone': { type: 'STRING', validate: (v) => (isTimeZone(v) ? null : 'must be an IANA time zone, e.g. Asia/Bangkok') },
  'stock.capacity_mode': oneOf('BLOCK', 'WARN', 'OFF'),
  'stock.allow_backdate_days': integer(0, 366),
  'stock.employee_self_service': bool,
  'asset.warranty_alert_days': integer(0, 3650),
  'repair.sla_hours': {
    type: 'JSON',
    validate: (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return 'must be an object with URGENT, HIGH, NORMAL and LOW hours';
      const keys = Object.keys(v);
      if (keys.length !== REPAIR_PRIORITIES.length || !REPAIR_PRIORITIES.every((p) => keys.includes(p))) {
        return 'must have exactly the keys URGENT, HIGH, NORMAL and LOW';
      }
      for (const p of REPAIR_PRIORITIES) {
        const h = (v as Record<string, unknown>)[p];
        if (typeof h !== 'number' || !Number.isInteger(h) || h <= 0 || h > 24 * 365) return `${p} must be a whole number of hours from 1 to 8760`;
      }
      return null;
    },
  },
  'attachment.max_size_bytes': integer(1024, ATTACHMENT_HARD_LIMIT),
};

export function isEditableSetting(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SETTING_RULES, key);
}

/** Error message for an invalid value of an editable key; null when valid. */
export function settingValueError(key: string, value: unknown): string | null {
  const rule = SETTING_RULES[key];
  if (!rule) return 'this setting cannot be edited';
  return rule.validate(value);
}
