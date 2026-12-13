// File: backend/src/modules/system/setting-rules.spec.ts
import { SETTINGS } from '../../database/seeds/data/settings';
import { isEditableSetting, SETTING_RULES, settingValueError } from './setting-rules';

describe('setting rules', () => {
  it('covers every bootstrap setting, with the same value type, and accepts the defaults', () => {
    for (const s of SETTINGS) {
      expect(isEditableSetting(s.key)).toBe(true);
      expect(SETTING_RULES[s.key].type).toBe(s.valueType);
      expect(settingValueError(s.key, s.value)).toBeNull();
    }
  });

  it('applies the same bounds as the readers', () => {
    expect(settingValueError('stock.allow_backdate_days', 366)).toBeNull();
    expect(settingValueError('stock.allow_backdate_days', 367)).toMatch(/0 to 366/);
    expect(settingValueError('stock.allow_backdate_days', 1.5)).not.toBeNull();
    expect(settingValueError('stock.allow_backdate_days', '7')).not.toBeNull();
    expect(settingValueError('stock.capacity_mode', 'OFF')).toBeNull();
    expect(settingValueError('stock.capacity_mode', 'off')).not.toBeNull();
    expect(settingValueError('stock.employee_self_service', 'yes')).not.toBeNull();
    expect(settingValueError('attachment.max_size_bytes', 60 * 1024 * 1024)).not.toBeNull();
    expect(settingValueError('locale.timezone', 'Asia/Bangkok')).toBeNull();
    expect(settingValueError('locale.timezone', 'Mars/Olympus')).not.toBeNull();
    expect(settingValueError('company.name', '   ')).not.toBeNull();
  });

  it('validates the repair SLA object', () => {
    expect(settingValueError('repair.sla_hours', { URGENT: 4, HIGH: 24, NORMAL: 72, LOW: 168 })).toBeNull();
    expect(settingValueError('repair.sla_hours', { URGENT: 4, HIGH: 24, NORMAL: 72 })).toMatch(/exactly the keys/);
    expect(settingValueError('repair.sla_hours', { URGENT: 0, HIGH: 24, NORMAL: 72, LOW: 1 })).toMatch(/URGENT/);
    expect(settingValueError('repair.sla_hours', [1, 2, 3, 4])).not.toBeNull();
  });

  it('refuses unknown keys', () => {
    expect(isEditableSetting('security.disable_auth')).toBe(false);
    expect(settingValueError('security.disable_auth', true)).toBe('this setting cannot be edited');
  });
});
