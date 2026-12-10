// File: frontend/src/pages/users/WarehouseAccessEditor.test.ts
import { describe, expect, it } from 'vitest';
import { grantsFromUser, grantsToItems, toggleGrant, type Grant } from './WarehouseAccessEditor';

const none: Grant = { enabled: false, canOperate: false, canAdjust: false, isCustodian: false };

describe('warehouse grant rules', () => {
  it('adjust implies operate, and any flag implies view', () => {
    expect(toggleGrant(none, 'canAdjust', true)).toEqual({ enabled: true, canOperate: true, canAdjust: true, isCustodian: false });
    expect(toggleGrant(none, 'isCustodian', true)).toEqual({ ...none, enabled: true, isCustodian: true });
  });

  it('removing operate removes adjust; removing view removes everything', () => {
    const full = { enabled: true, canOperate: true, canAdjust: true, isCustodian: true };
    expect(toggleGrant(full, 'canOperate', false)).toEqual({ enabled: true, canOperate: false, canAdjust: false, isCustodian: true });
    expect(toggleGrant(full, 'enabled', false)).toEqual(none);
  });

  it('round-trips API access lists and drops disabled rows', () => {
    const grants = grantsFromUser([
      { warehouseId: 'a', warehouseCode: 'A', warehouseName: 'A', canView: true, canOperate: true, canAdjust: false, isCustodian: false },
    ]);
    grants.b = none;
    expect(grantsToItems(grants)).toEqual([{ warehouseId: 'a', canOperate: true, canAdjust: false, isCustodian: false }]);
  });
});
