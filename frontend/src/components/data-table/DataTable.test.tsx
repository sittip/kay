import { act, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { DataTable, formatSort, nextSort, parseSort, useClientTable } from './DataTable';

interface Row {
  id: string;
  code: string;
  qty: number;
}
const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ id: String(i), code: `C${String(i).padStart(2, '0')}`, qty: 30 - i }));

describe('sort helpers', () => {
  it('parses and formats the API sort syntax', () => {
    expect(parseSort('name:desc', { field: 'sku', dir: 'asc' })).toEqual({ field: 'name', dir: 'desc' });
    expect(parseSort('name:sideways', { field: 'sku', dir: 'asc' })).toEqual({ field: 'sku', dir: 'asc' });
    expect(formatSort({ field: 'sku', dir: 'desc' })).toBe('sku:desc');
  });

  it('toggles direction on the same column and starts ascending on a new one', () => {
    expect(nextSort({ field: 'sku', dir: 'asc' }, 'sku')).toEqual({ field: 'sku', dir: 'desc' });
    expect(nextSort({ field: 'sku', dir: 'desc' }, 'sku')).toEqual({ field: 'sku', dir: 'asc' });
    expect(nextSort({ field: 'sku', dir: 'desc' }, 'name')).toEqual({ field: 'name', dir: 'asc' });
  });
});

describe('useClientTable', () => {
  const options = { search: '', searchText: (r: Row) => r.code, accessors: { code: (r: Row) => r.code, qty: (r: Row) => r.qty }, initialSort: { field: 'code', dir: 'asc' as const }, pageSize: 10 };

  it('sorts, pages and searches', () => {
    const { result, rerender } = renderHook((props: { search: string }) => useClientTable(rows, { ...options, ...props }), { initialProps: { search: '' } });
    expect(result.current.rows.map((r) => r.code).slice(0, 2)).toEqual(['C00', 'C01']);
    expect(result.current.pagination).toMatchObject({ page: 1, totalPages: 3, total: 30 });
    act(() => result.current.pagination.onPageChange(3));
    expect(result.current.rows[0].code).toBe('C20');
    act(() => result.current.setSort({ field: 'qty', dir: 'asc' }));
    expect(result.current.pagination.page).toBe(1);
    expect(result.current.rows[0].qty).toBe(1);
    rerender({ search: 'c1' });
    expect(result.current.pagination.total).toBe(10);
  });
});

describe('DataTable', () => {
  const columns = [
    { key: 'code', header: 'Code', sortField: 'code', cell: (r: Row) => r.code },
    { key: 'qty', header: 'Qty', cell: (r: Row) => r.qty },
  ];

  it('shows the empty message', () => {
    renderWithProviders(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} empty="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('reports sort changes from sortable headers only', async () => {
    const onSortChange = vi.fn();
    renderWithProviders(
      <DataTable columns={columns} rows={rows.slice(0, 2)} rowKey={(r) => r.id} sort={{ field: 'code', dir: 'asc' }} onSortChange={onSortChange} />,
      { locale: 'en' },
    );
    expect(screen.getByRole('columnheader', { name: /Code/ })).toHaveAttribute('aria-sort', 'ascending');
    await userEvent.click(screen.getByRole('button', { name: /Code/ }));
    expect(onSortChange).toHaveBeenCalledWith({ field: 'code', dir: 'desc' });
    expect(screen.queryByRole('button', { name: /Qty/ })).not.toBeInTheDocument();
  });

  it('pages with the pager buttons', async () => {
    const onPageChange = vi.fn();
    renderWithProviders(
      <DataTable columns={columns} rows={rows.slice(0, 2)} rowKey={(r) => r.id} pagination={{ page: 1, totalPages: 2, total: 30, onPageChange }} />,
      { locale: 'en' },
    );
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
