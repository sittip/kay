// File: frontend/src/pages/auth/LoginPage.tsx
import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { isSupabaseConfigured } from '@/lib/env';
import { EMAIL_PATTERN } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

export function LoginPage() {
  const { t } = useI18n();
  const { state } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [formError, setFormError] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState(false);

  const schema = useMemo(
    () =>
      z.object({
        email: z.string().trim().min(1, t('validation.required')).regex(EMAIL_PATTERN, t('validation.email')),
        password: mode === 'login' ? z.string().min(1, t('validation.required')) : z.string(),
      }),
    [t, mode],
  );
  const { register, handleSubmit, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  if (state.status === 'ready') return <Navigate to={from} replace />;

  const onSubmit = handleSubmit(async ({ email, password }) => {
    setFormError(null);
    if (mode === 'forgot') {
      await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/auth/set-password` });
      setResetSent(true); // same answer whether or not the address exists
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setFormError(error.status === 400 || error.code === 'invalid_credentials' ? t('login.invalid') : error.message);
      return;
    }
    navigate(from, { replace: true });
  });

  return (
    <AuthLayout title={mode === 'login' ? t('login.title') : t('login.forgot')} subtitle={mode === 'login' ? t('login.subtitle') : undefined}>
      {!isSupabaseConfigured() && <Alert variant="warning">{t('login.notConfigured')}</Alert>}
      {formError && <Alert variant="error">{formError}</Alert>}
      {resetSent && mode === 'forgot' && <Alert>{t('login.resetSent')}</Alert>}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <FormField id="email" label={t('login.email')} error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="username" autoFocus aria-invalid={Boolean(formState.errors.email)} {...register('email')} />
        </FormField>
        {mode === 'login' && (
          <FormField id="password" label={t('login.password')} error={formState.errors.password?.message}>
            <Input id="password" type="password" autoComplete="current-password" aria-invalid={Boolean(formState.errors.password)} {...register('password')} />
          </FormField>
        )}
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {mode === 'login' ? (formState.isSubmitting ? t('login.submitting') : t('login.submit')) : t('login.sendReset')}
        </Button>
      </form>
      <Button
        variant="link"
        className="w-full"
        onClick={() => {
          setMode(mode === 'login' ? 'forgot' : 'login');
          setFormError(null);
          setResetSent(false);
        }}
      >
        {mode === 'login' ? t('login.forgot') : t('login.backToLogin')}
      </Button>
    </AuthLayout>
  );
}
