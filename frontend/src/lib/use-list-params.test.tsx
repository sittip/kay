// Quick successive changes (a tab click, then a search) must build on each other: the router's search params
// only catch up after its transition, so a handler from an older render still has to see the latest request.
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { useListParams } from './use-list-params';

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={['/x?tab=units&search=drum&page=2']}>{children}</MemoryRouter>;

describe('useListParams', () => {
  it('keeps an earlier change when the next one comes from the same (older) render', () => {
    const { result } = renderHook(() => ({ list: useListParams(), url: useLocation().search }), { wrapper });
    const { update } = result.current.list;
    act(() => {
      update({ tab: 'suppliers', search: undefined });
      update({ search: 'netlink' });
    });
    expect(result.current.url).toBe('?tab=suppliers&search=netlink');
  });
});
