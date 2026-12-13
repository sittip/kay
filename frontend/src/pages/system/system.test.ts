// File: frontend/src/pages/system/system.test.ts
import { describe, expect, it } from 'vitest';
import { ROLE_CODE_PATTERN } from '../roles/RolesPage';
import { parseSettingInput, settingToText } from './SettingsPage';

describe('system settings form', () => {
  it('turns text into a value of the setting type', () => {
    expect(parseSettingInput('NUMBER', ' 14 ')).toEqual({ value: 14 });
    expect(parseSettingInput('NUMBER', '1.5')).toEqual({ error: 'validation.integer' });
    expect(parseSettingInput('NUMBER', 'abc')).toEqual({ error: 'validation.integer' });
    expect(parseSettingInput('BOOLEAN', 'false')).toEqual({ value: false });
    expect(parseSettingInput('STRING', '  Demo ')).toEqual({ value: 'Demo' });
    expect(parseSettingInput('STRING', '  ')).toEqual({ error: 'validation.required' });
    expect(parseSettingInput('JSON', '{"URGENT": 4}')).toEqual({ value: { URGENT: 4 } });
    expect(parseSettingInput('JSON', '[1]')).toEqual({ error: 'settings.jsonObject' });
    expect(parseSettingInput('JSON', '{oops')).toEqual({ error: 'settings.jsonObject' });
  });

  it('shows JSON settings pretty-printed and others as text', () => {
    const base = { key: 'x.y', valueType: 'NUMBER' as const, description: null, isPublic: false, editable: true, updatedAt: '', updatedByName: null, version: '1' };
    expect(settingToText({ ...base, value: 7 })).toBe('7');
    expect(settingToText({ ...base, valueType: 'JSON' as const, value: { A: 1 } })).toBe('{\n  "A": 1\n}');
  });
});

describe('custom role code', () => {
  it('matches the API rule', () => {
    expect(ROLE_CODE_PATTERN.test('STORE_SUPERVISOR')).toBe(true);
    expect(ROLE_CODE_PATTERN.test('A')).toBe(false);
    expect(ROLE_CODE_PATTERN.test('1ROLE')).toBe(false);
    expect(ROLE_CODE_PATTERN.test('store')).toBe(false);
  });
});
