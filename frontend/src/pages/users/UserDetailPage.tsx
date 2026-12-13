// File: frontend/src/pages/users/UserDetailPage.tsx
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Mail, Power } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { useDepartments, useInviteUser, useRoles, useUpdateUser, useUser } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { applyFieldErrors, toastError } from '@/lib/errors';
import { formToBody, USER_FORM_FIELDS, UserFormFields, userFormSchema, userToForm } from './UserFormFields';
import { WarehouseAccessEditor } from './WarehouseAccessEditor';

export function UserDetailPage() {
  const { id = '' } = useParams();
  const { t, pick, dateTime } = useI18n();
  const { me, can } = useAuth();
  const user = useUser(id);
  const roles = useRoles();
  const departments = useDepartments();
  const update = useUpdateUser(id);
  const invite = useInviteUser(id);
  const schema = useMemo(() => userFormSchema(t), [t]);
  const form = useForm({ resolver: zodResolver(schema), defaultValues: user.data ? userToForm(user.data) : undefined });
  const { reset } = form;

  useEffect(() => {
    if (user.data) reset(userToForm(user.data));
  }, [user.data, reset]);

  if (user.isPending) return <Skeleton className="h-64" />;
  if (user.error || !user.data) return <Alert variant="error">{(user.error as Error | null)?.message}</Alert>;

  const u = user.data;
  const isSelf = me?.id === u.id;
  const actorIsSuperAdmin = me?.role.code === 'SUPER_ADMIN';
  const canManage = can('user.manage') && (u.role.code !== 'SUPER_ADMIN' || actorIsSuperAdmin);
  const scope = roles.data?.find((r) => r.id === u.role.id)?.warehouseScope;
  const scopeLabel = scope && scope !== 'ASSIGNED' ? t(`profile.scope.${scope}` as MessageKey) : null;

  const handleError = (err: unknown) => {
    if (isApiError(err, 'PRECONDITION_FAILED')) {
      toast.warning(t('common.conflict'));
      void user.refetch();
    } else if (!applyFieldErrors(err, form.setError, USER_FORM_FIELDS)) {
      toastError(err, (rid) => t('common.requestId', { id: rid }));
    }
  };

  const onSave = form.handleSubmit(async (values) => {
    try {
      await update.mutateAsync({ body: formToBody(values), version: u.version });
      toast.success(t('common.saved'));
    } catch (err) {
      handleError(err);
    }
  });

  const toggleActive = async () => {
    try {
      await update.mutateAsync({ body: { isActive: !u.isActive }, version: u.version });
      toast.success(t('common.saved'));
    } catch (err) {
      handleError(err);
    }
  };

  const sendInvite = async () => {
    try {
      await invite.mutateAsync();
      toast.success(t('users.inviteSent'));
    } catch (err) {
      handleError(err);
    }
  };

  return (
    <div className="space-y-6">
      <Button asChild variant="link">
        <Link to="/users">
          <ArrowLeft />
          {t('common.back')}
        </Link>
      </Button>
      <PageHeader
        title={pick(u.fullName, u.fullNameTh)}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge>{pick(u.role.name, u.role.nameTh)}</Badge>
            {u.isActive ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="destructive">{t('common.inactive')}</Badge>}
            {u.isLinked ? <Badge variant="success">{t('user.linked')}</Badge> : <Badge variant="muted">{t('user.notLinked')}</Badge>}
            <span>
              {t('user.lastLogin')}: {dateTime(u.lastLoginAt)}
            </span>
            {can('audit.read') && (
              <Link className="text-primary underline-offset-2 hover:underline" to={`/audit-logs?view=signins&actorId=${u.id}`}>
                {t('user.signInHistory')}
              </Link>
            )}
          </span>
        }
        actions={
          canManage && (
            <>
              {!u.isLinked && u.email && u.isActive && (
                <Button variant="outline" disabled={invite.isPending} onClick={() => void sendInvite()}>
                  <Mail />
                  {t('users.invite')}
                </Button>
              )}
              {!isSelf && (
                <Button variant={u.isActive ? 'destructive' : 'secondary'} disabled={update.isPending} onClick={() => void toggleActive()}>
                  <Power />
                  {u.isActive ? t('users.deactivate') : t('users.activate')}
                </Button>
              )}
            </>
          )
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('users.profile')}</CardTitle>
        </CardHeader>
        <form onSubmit={onSave} noValidate>
          <CardContent>
            {!canManage && <p className="mb-4 text-sm text-muted-foreground">{t('common.readOnly')}</p>}
            <UserFormFields
              register={form.register}
              errors={form.formState.errors}
              roles={roles.data ?? []}
              departments={departments.data ?? []}
              disabled={!canManage}
              lockEmail={u.isLinked}
              lockRole={isSelf}
              allowSuperAdmin={actorIsSuperAdmin}
            />
          </CardContent>
          {canManage && (
            <CardFooter>
              <Button variant="outline" disabled={!form.formState.isDirty} onClick={() => reset(userToForm(u))}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={!form.formState.isDirty || update.isPending}>
                {update.isPending ? t('common.saving') : t('common.save')}
              </Button>
            </CardFooter>
          )}
        </form>
      </Card>

      <WarehouseAccessEditor user={u} canManage={canManage} scopeLabel={scopeLabel} onConflict={() => void user.refetch()} />
    </div>
  );
}
