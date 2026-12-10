// File: frontend/src/auth/guards.test.tsx
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import { renderWithProviders } from '@/test/render';
import type { AuthState } from './AuthProvider';
import { RequireAuth, RequirePermission } from './guards';

let state: AuthState = { status: 'loading' };
const permissions = new Set<string>();
vi.mock('./AuthProvider', () => ({
  useAuth: () => ({ state, signOut: vi.fn(), can: (...p: string[]) => p.some((x) => permissions.has(x)) }),
}));

function renderRoutes() {
  return renderWithProviders(
    <Routes>
      <Route path="/login" element={<p>login page</p>} />
      <Route element={<RequireAuth />}>
        <Route
          path="/"
          element={
            <RequirePermission any={['user.read']}>
              <p>users page</p>
            </RequirePermission>
          }
        />
      </Route>
    </Routes>,
  );
}

describe('route guards', () => {
  it('redirects signed-out visitors to /login', () => {
    state = { status: 'signedOut' };
    renderRoutes();
    expect(screen.getByText('login page')).toBeInTheDocument();
  });

  it('explains why a valid login without an IAMS user cannot enter', () => {
    state = { status: 'error', error: new ApiError({ statusCode: 403, code: 'USER_NOT_PROVISIONED', message: 'x', requestId: 'req-9' }) };
    renderRoutes();
    expect(screen.getByText('ยังไม่มีสิทธิ์เข้าใช้งาน')).toBeInTheDocument();
    expect(screen.getByText('รหัสอ้างอิง: req-9')).toBeInTheDocument();
  });

  it('shows "access denied" without the permission and the page with it', () => {
    state = { status: 'ready', me: {} as never };
    const { unmount } = renderRoutes();
    expect(screen.getByText('ไม่มีสิทธิ์เข้าถึง')).toBeInTheDocument();
    unmount();
    permissions.add('user.read');
    renderRoutes();
    expect(screen.getByText('users page')).toBeInTheDocument();
  });
});
