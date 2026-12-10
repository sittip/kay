// File: frontend/src/pages/users/CreateUserDialog.tsx
import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useCreateUser, useDepartments, useRoles } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import { applyFieldErrors, toastError } from '@/lib/errors';
import { emptyUserForm, formToBody, USER_FORM_FIELDS, UserFormFields, userFormSchema } from './UserFormFields';

export function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const { me } = useAuth();
  const navigate = useNavigate();
  const roles = useRoles(open);
  const departments = useDepartments(open);
  const create = useCreateUser();
  const [sendInvite, setSendInvite] = useState(true);
  const schema = useMemo(() => userFormSchema(t), [t]);
  const { register, handleSubmit, formState, setError, reset, watch } = useForm({ resolver: zodResolver(schema), defaultValues: emptyUserForm });
  const hasEmail = watch('email').trim() !== '';

  const onSubmit = handleSubmit(async (values) => {
    try {
      const result = await create.mutateAsync({ ...formToBody(values), sendInvite: sendInvite && hasEmail });
      if (result.invite.status === 'FAILED') {
        toast.warning(t('users.inviteFailed', { code: result.invite.errorCode ?? '' }));
      } else {
        toast.success(result.invite.status === 'SENT' ? `${t('users.created')} · ${t('users.inviteSent')}` : t('users.created'));
      }
      reset(emptyUserForm);
      onOpenChange(false);
      navigate(`/users/${result.user.id}`);
    } catch (err) {
      if (!applyFieldErrors(err, setError, USER_FORM_FIELDS)) toastError(err, (id) => t('common.requestId', { id }));
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('users.create')} closeLabel={t('common.close')}>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          <UserFormFields
            register={register}
            errors={formState.errors}
            roles={roles.data ?? []}
            departments={departments.data ?? []}
            allowSuperAdmin={me?.role.code === 'SUPER_ADMIN'}
          />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={sendInvite && hasEmail} disabled={!hasEmail} onChange={(e) => setSendInvite(e.target.checked)} />
            {t('user.sendInvite')}
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={formState.isSubmitting}>
              {formState.isSubmitting ? t('common.saving') : t('common.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
