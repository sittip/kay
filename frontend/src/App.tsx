// File: frontend/src/App.tsx
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth, RequirePermission } from '@/auth/guards';
import { AppShell } from '@/components/layout/AppShell';
import { COMING_SOON } from '@/components/layout/nav';
import { LoginPage } from '@/pages/auth/LoginPage';
import { SetPasswordPage } from '@/pages/auth/SetPasswordPage';
import { ProfilePage } from '@/pages/ProfilePage';
import { RolesPage } from '@/pages/roles/RolesPage';
import { ComingSoonPage, DashboardPage, NotFoundPage } from '@/pages/SimplePages';
import { UserDetailPage } from '@/pages/users/UserDetailPage';
import { UsersPage } from '@/pages/users/UsersPage';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/auth/set-password" element={<SetPasswordPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route index element={<DashboardPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route
            path="users"
            element={
              <RequirePermission any={['user.read']}>
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="users/:id"
            element={
              <RequirePermission any={['user.read']}>
                <UserDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="roles"
            element={
              <RequirePermission any={['user.read', 'role.manage']}>
                <RolesPage />
              </RequirePermission>
            }
          />
          {COMING_SOON.map((item) => (
            <Route
              key={item.to}
              path={item.to.slice(1)}
              element={
                <RequirePermission any={item.permissions}>
                  <ComingSoonPage phase={item.phase!} />
                </RequirePermission>
              }
            />
          ))}
          <Route path="dashboard" element={<Navigate to="/" replace />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
