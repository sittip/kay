// File: frontend/src/pages/auth/SetPasswordPage.tsx
// Landing page of invitation and password-recovery e-mails (Supabase puts the session in the URL).
import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Alert, Spinner } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

const MIN_PASSWORD = 8;

export function SetPasswordPage() {
  const { t } = useI18n();
  const { session, state } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z
        .object({
          password: z.string().min(MIN_PASSWORD, t('validation.passwordMin', { min: MIN_PASSWORD })),
          confirm: z.string(),
        })
        .refine((v) => v.password === v.confirm, { path: ['confirm'], message: t('validation.passwordMatch') }),
    [t],
  );
  const { register, handleSubmit, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { password: '', confirm: '' } });

  const onSubmit = handleSubmit(async ({ password }) => {
    setError(null);
    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) {
      setError(updateError.message);
      return;
    }
    toast.success(t('setPassword.success'));
    navigate('/', { replace: true });
  });

  return (
    <AuthLayout title={t('setPassword.title')} subtitle={t('setPassword.subtitle')}>
      {state.status === 'loading' && !session ? (
        <Spinner label={t('common.loading')} />
      ) : !session ? (
        <>
          <Alert variant="error">{t('setPassword.invalidLink')}</Alert>
          <Button asChild variant="outline" className="w-full">
            <Link to="/login">{t('login.backToLogin')}</Link>
          </Button>
        </>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {error && <Alert variant="error">{error}</Alert>}
          <p className="text-sm text-muted-foreground">{session.user.email}</p>
          <FormField id="password" label={t('setPassword.password')} error={formState.errors.password?.message}>
            <Input id="password" type="password" autoComplete="new-password" aria-invalid={Boolean(formState.errors.password)} {...register('password')} />
          </FormField>
          <FormField id="confirm" label={t('setPassword.confirm')} error={formState.errors.confirm?.message}>
            <Input id="confirm" type="password" autoComplete="new-password" aria-invalid={Boolean(formState.errors.confirm)} {...register('confirm')} />
          </FormField>
          <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? t('common.saving') : t('setPassword.submit')}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
