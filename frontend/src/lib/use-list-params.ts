// File: frontend/src/lib/use-list-params.ts
// List state (page, search, filters, sort) kept in the URL so lists survive reloads and links,
// with a debounced search box.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';

export function useListParams() {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = params.get('search') ?? '';
  const [searchInput, setSearchInput] = useState(search);

  // The debounced search runs from an older render and must not drop changes made in the meantime (a tab
  // click, a filter). The router's own functional update only sees the params of that render, so the
  // latest requested params are kept here.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    latest.current = next;
    setParams(next, { replace: true });
  };

  // Navigations run in a React transition, so this page can still be mounted for a moment after
  // leaving it: never rewrite the URL once the browser is elsewhere.
  useEffect(() => {
    const handle = setTimeout(() => {
      if (window.location.pathname !== pathname) return;
      if (searchInput.trim() !== (latest.current.get('search') ?? '')) update({ search: searchInput.trim() });
    }, 300);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  return {
    page,
    search,
    searchInput,
    setSearchInput,
    get: (key: string) => params.get(key) ?? '',
    update,
    setPage: (p: number) => update({ page: p > 1 ? String(p) : undefined }),
  };
}
