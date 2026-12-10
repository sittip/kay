// File: frontend/src/pages/auth/LoginPage.test.tsx
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { LoginPage } from './LoginPage';

const signInWithPassword = vi.fn();
const resetPasswordForEmail = vi.fn();

vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { signInWithPassword: (...a: unknown[]) => signInWithPassword(...a), resetPasswordForEmail: (...a: unknown[]) => resetPasswordForEmail(...a) } },
}));
vi.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ state: { status: 'signedOut' } }) }));

describe('LoginPage', () => {
  beforeEach(() => {
    signInWithPassword.mockReset();
    resetPasswordForEmail.mockReset();
  });

  it('validates the form in Thai before calling Supabase', async () => {
    renderWithProviders(<LoginPage />, { route: '/login' });
    await userEvent.type(screen.getByLabelText('อีเมล'), 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'เข้าสู่ระบบ' }));
    expect(await screen.findByText('รูปแบบอีเมลไม่ถูกต้อง')).toBeInTheDocument();
    expect(screen.getByText('กรุณากรอกข้อมูล')).toBeInTheDocument();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('signs in with Supabase and shows a friendly message for bad credentials', async () => {
    signInWithPassword.mockResolvedValue({ data: {}, error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' } });
    renderWithProviders(<LoginPage />, { route: '/login', locale: 'en' });
    await userEvent.type(screen.getByLabelText('E-mail'), ' Admin@Example.com ');
    await userEvent.type(screen.getByLabelText('Password'), 'secret');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(signInWithPassword).toHaveBeenCalledWith({ email: 'Admin@Example.com', password: 'secret' }));
    expect(await screen.findByText('Invalid e-mail or password')).toBeInTheDocument();
  });

  it('sends a reset link without revealing whether the address exists', async () => {
    resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    renderWithProviders(<LoginPage />, { route: '/login', locale: 'en' });
    await userEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    await userEvent.type(screen.getByLabelText('E-mail'), 'someone@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    await waitFor(() =>
      expect(resetPasswordForEmail).toHaveBeenCalledWith('someone@example.com', { redirectTo: `${window.location.origin}/auth/set-password` }),
    );
    expect(await screen.findByText(/If this e-mail is registered/)).toBeInTheDocument();
  });
});
