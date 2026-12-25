// File: frontend/src/pages/users/UsersPage.tsx
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useRoles, useUsers } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { CreateUserDialog } from './CreateUserDialog';

const PAGE_SIZE = 20;

export function UsersPage() {
  const { t, pick, dateTime, locale } = useI18n();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const [creating, setCreating] = useState(false);
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = params.get('search') ?? '';
  const roleId = params.get('roleId') ?? '';
  const status = params.get('status') ?? 'active';
  const [searchInput, setSearchInput] = useState(search);

  // Quick changes build on each other: the router's params only catch up after its transition.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    latest.current = next;
    setParams(next, { replace: true });
  };

  // Debounced search box -> URL. Navigations run in a React transition, so this page can still be
  // mounted for a moment after leaving it: never rewrite the URL once the browser is elsewhere.
  useEffect(() => {
    const handle = setTimeout(() => {
      if (window.location.pathname !== pathname) return;
      if (searchInput.trim() !== (latest.current.get('search') ?? '')) update({ search: searchInput.trim() });
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const roles = useRoles();
  const users = useUsers({
    page,
    pageSize: PAGE_SIZE,
    search: search || undefined,
    roleId: roleId || undefined,
    isActive: status === 'all' ? undefined : status === 'active',
    sort: locale === 'th' ? 'fullNameTh:asc' : 'fullName:asc',
  });
  const totalPages = users.data?.meta.totalPages ?? 1;

  return (
    <>
      <PageHeader
        title={t('users.title')}
        description={t('users.subtitle')}
        actions={
          can('user.manage') && (
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t('users.create')}
            </Button>
          )
        }
      />
      <Card>
        <div className="flex flex-col gap-3 border-b p-4 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={t('users.searchPlaceholder')}
              className="pl-9"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <Select aria-label={t('user.role')} className="md:w-56" value={roleId} onChange={(e) => update({ roleId: e.target.value })}>
            <option value="">
              {t('user.role')}: {t('common.all')}
            </option>
            {roles.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {pick(r.name, r.nameTh)}
              </option>
            ))}
          </Select>
          <Select aria-label={t('user.status')} className="md:w-44" value={status} onChange={(e) => update({ status: e.target.value })}>
            <option value="active">{t('common.active')}</option>
            <option value="inactive">{t('common.inactive')}</option>
            <option value="all">{t('common.all')}</option>
          </Select>
        </div>

        {users.error ? (
          <div className="p-4">
            <Alert variant="error">{(users.error as Error).message}</Alert>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('user.name')}</TableHead>
                <TableHead>{t('user.employeeCode')}</TableHead>
                <TableHead>{t('user.role')}</TableHead>
                <TableHead>{t('user.department')}</TableHead>
                <TableHead>{t('user.login')}</TableHead>
                <TableHead>{t('user.status')}</TableHead>
                <TableHead>{t('user.lastLogin')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.isPending &&
                Array.from({ length: 5 }, (_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={7}>
                      <Skeleton className="h-6" />
                    </TableCell>
                  </TableRow>
                ))}
              {users.data?.data.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                    {t('users.empty')}
                  </TableCell>
                </TableRow>
              )}
              {users.data?.data.map((u) => (
                <TableRow key={u.id} className="hover:bg-muted/50">
                  <TableCell>
                    <Link to={`/users/${u.id}`} className="font-medium text-navy-700 hover:underline">
                      {pick(u.fullName, u.fullNameTh)}
                    </Link>
                    <p className="text-xs text-muted-foreground">{u.email ?? '—'}</p>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{u.employeeCode ?? '—'}</TableCell>
                  <TableCell>
                    <Badge>{pick(u.role.name, u.role.nameTh)}</Badge>
                  </TableCell>
                  <TableCell>{u.department ? pick(u.department.name, u.department.nameTh) : '—'}</TableCell>
                  <TableCell>{u.isLinked ? <Badge variant="success">{t('user.linked')}</Badge> : <Badge variant="muted">{t('user.notLinked')}</Badge>}</TableCell>
                  <TableCell>{u.isActive ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="destructive">{t('common.inactive')}</Badge>}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{dateTime(u.lastLoginAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        <div className="flex items-center justify-between border-t p-3 text-sm text-muted-foreground">
          <span>{t('common.results', { count: users.data?.meta.total ?? 0 })}</span>
          <div className="flex items-center gap-2">
            <span>{t('common.page', { page, total: Math.max(1, totalPages) })}</span>
            <Button variant="outline" size="icon" aria-label={t('common.previous')} disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
              <ChevronLeft />
            </Button>
            <Button variant="outline" size="icon" aria-label={t('common.next')} disabled={page >= totalPages} onClick={() => update({ page: String(page + 1) })}>
              <ChevronRight />
            </Button>
          </div>
        </div>
      </Card>
      {can('user.manage') && <CreateUserDialog open={creating} onOpenChange={setCreating} />}
    </>
  );
}
