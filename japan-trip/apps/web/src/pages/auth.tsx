import type { Session } from '@jtrip/shared-types';
import { forgotPasswordSchema, loginSchema, password, registerSchema } from '@jtrip/validation';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { FormError, Input } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useOnline } from '@/lib/connection';
import { useForm } from '@/lib/form';

function Shell({ title, children, footer }: { title: string; children: ReactNode; footer: ReactNode }) {
  const online = useOnline();
  return (
    <main className="grid min-h-dvh max-lg:grid-rows-[auto_1fr] lg:grid-cols-[1.1fr_1fr]">
      <div className="relative flex flex-col justify-between overflow-hidden bg-navy-900 px-6 py-5 text-white lg:p-14">
        <p className="flex items-center gap-3 font-display font-bold"><img src="/favicon.svg" alt="" className="size-10 rounded-lg ring-1 ring-white/25" />Japan Trip Expenses</p>
        <div className="hidden lg:block">
          <Specimen />
          <p className="mt-10 max-w-[22ch] font-display text-4xl leading-tight font-black">Yen in your pocket, baht in your budget.</p>
          <p className="mt-4 max-w-[46ch] text-navy-100">Plan the trip, record what everyone pays, and see who owes whom. Each expense keeps the exchange rate of the day it happened.</p>
        </div>
        <span className="hidden lg:block" />
      </div>
      <div className="flex justify-center px-5 py-8 lg:items-center">
        <div className="w-full max-w-sm">
          <h1 className="mb-5 text-3xl font-black">{title}</h1>
          {!online && <p role="status" className="mb-4 rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">You are offline. Connect to the internet to continue.</p>}
          {children}
          <p className="mt-6 text-muted">{footer}</p>
        </div>
      </div>
    </main>
  );
}
/** A rail ticket, the form every trip takes in the app. */
const Specimen = () => (
  <div aria-hidden className="max-w-md">
    <div className="ticket grid grid-cols-[7rem_1fr] bg-white text-navy-900">
      <div className="grid place-items-center border-r border-dashed border-navy-200"><span className="size-14 rounded-full bg-hinomaru" /></div>
      <div className="p-5"><p className="font-display text-2xl font-black">Bangkok to Tokyo</p><p className="mt-1 text-muted">Pay in yen, budget in baht, split with everyone</p></div>
    </div>
  </div>
);
const link = 'font-medium text-navy-900 underline underline-offset-4';

export function Login() {
  const { signIn } = useAuth();
  const { search, hash } = useLocation();
  const f = useForm(loginSchema, { email: '', password: '' });
  const back = new URLSearchParams(hash.slice(1));
  return (
    <Shell title="Sign in" footer={<>New here? <Link className={link} to={`/register${search}`}>Create an account</Link></>}>
      {back.has('error_description') && <div className="mb-4"><FormError>{back.get('error_description')}</FormError></div>}
      {back.has('access_token') && <p role="status" className="mb-4 rounded-md bg-good-soft px-3 py-2 text-good">Your email address is confirmed. Sign in to start.</p>}
      <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => signIn(await api<Session>('/auth/login', { method: 'POST', body: v, anonymous: true })))}>
        <Input label="Email" type="email" autoComplete="email" {...f.field('email')} />
        <Input label="Password" type="password" autoComplete="current-password" {...f.field('password')} />
        <FormError>{f.failure}</FormError>
        <Button type="submit" write busy={f.busy} className="w-full">Sign in</Button>
        <p><Link className={link} to="/forgot-password">Forgot your password?</Link></p>
      </form>
    </Shell>
  );
}

export function Register() {
  const { signIn } = useAuth();
  const { search } = useLocation();
  const [sent, setSent] = useState<string | null>(null);
  const f = useForm(registerSchema, { displayName: '', email: '', password: '' });
  const footer = <>Already have an account? <Link className={link} to={`/login${search}`}>Sign in</Link></>;
  if (sent) return <Shell title="Check your email" footer={footer}><p>We sent a link to <strong>{sent}</strong>. Open it to confirm your address, then sign in.</p></Shell>;
  return (
    <Shell title="Create an account" footer={footer}>
      <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => {
        const { session } = await api<{ session: Session | null }>('/auth/register', { method: 'POST', body: v, anonymous: true });
        if (session) signIn(session);
        else setSent(v.email);
      })}>
        <Input label="Your name" autoComplete="name" hint="Shown to the people you travel with" {...f.field('displayName')} />
        <Input label="Email" type="email" autoComplete="email" {...f.field('email')} />
        <Input label="Password" type="password" autoComplete="new-password" hint="At least 8 characters" {...f.field('password')} />
        <FormError>{f.failure}</FormError>
        <Button type="submit" write busy={f.busy} className="w-full">Create account</Button>
      </form>
    </Shell>
  );
}

export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const f = useForm(forgotPasswordSchema, { email: '' });
  return (
    <Shell title="Reset your password" footer={<Link className={link} to="/login">Back to sign in</Link>}>
      {sent ? <p role="status">If an account exists for <strong>{f.values.email}</strong>, a reset link is on its way. The link works once.</p> : (
        <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await api('/auth/forgot-password', { method: 'POST', body: v, anonymous: true }); setSent(true); })}>
          <Input label="Email" type="email" autoComplete="email" {...f.field('email')} />
          <FormError>{f.failure}</FormError>
          <Button type="submit" write busy={f.busy} className="w-full">Send reset link</Button>
        </form>
      )}
    </Shell>
  );
}

const resetForm = z.object({ password, repeat: z.string() }).refine((v) => v.password === v.repeat, { path: ['repeat'], message: 'The passwords are different' });
export function ResetPassword() {
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('access_token'));
  const [done, setDone] = useState(false);
  const f = useForm(resetForm, { password: '', repeat: '' });
  // Keep the token out of the address bar and the history.
  useEffect(() => history.replaceState(history.state, '', location.pathname), []);
  const footer = <Link className={link} to="/login">Back to sign in</Link>;
  if (done) return <Shell title="Password changed" footer={footer}><p>Sign in with your new password.</p></Shell>;
  if (!token) return <Shell title="This link does not work" footer={footer}><p>Reset links work once and expire after a while. <Link className={link} to="/forgot-password">Request a new link</Link>.</p></Shell>;
  return (
    <Shell title="Choose a new password" footer={footer}>
      <form noValidate className="space-y-4" onSubmit={f.submit(async (v) => { await api('/auth/reset-password', { method: 'POST', body: { accessToken: token, password: v.password }, anonymous: true }); setDone(true); })}>
        <Input label="New password" type="password" autoComplete="new-password" hint="At least 8 characters" {...f.field('password')} />
        <Input label="Repeat the password" type="password" autoComplete="new-password" {...f.field('repeat')} />
        <FormError>{f.failure}</FormError>
        <Button type="submit" write busy={f.busy} className="w-full">Save password</Button>
      </form>
    </Shell>
  );
}
