// File: frontend/src/App.tsx
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth, RequirePermission } from '@/auth/guards';
import { AppShell } from '@/components/layout/AppShell';
import { COMING_SOON } from '@/components/layout/nav';
import { LoginPage } from '@/pages/auth/LoginPage';
import { SetPasswordPage } from '@/pages/auth/SetPasswordPage';
import { MasterDataPage } from '@/pages/master-data/MasterDataPage';
import { ProductDetailPage } from '@/pages/products/ProductDetailPage';
import { ProductFormPage } from '@/pages/products/ProductFormPage';
import { ProductsPage } from '@/pages/products/ProductsPage';
import { ProfilePage } from '@/pages/ProfilePage';
import { RolesPage } from '@/pages/roles/RolesPage';
import { ComingSoonPage, DashboardPage, NotFoundPage } from '@/pages/SimplePages';
import { UserDetailPage } from '@/pages/users/UserDetailPage';
import { UsersPage } from '@/pages/users/UsersPage';
import { LabelsPage } from '@/pages/warehouses/LabelsPage';
import { WarehouseDetailPage } from '@/pages/warehouses/WarehouseDetailPage';
import { WarehousesPage } from '@/pages/warehouses/WarehousesPage';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/auth/set-password" element={<SetPasswordPage />} />
      <Route element={<RequireAuth />}>
        {/* Printable sheet: outside the app shell so only the labels are printed. */}
        <Route
          path="warehouses/:id/labels"
          element={
            <RequirePermission any={['warehouse.read']}>
              <LabelsPage />
            </RequirePermission>
          }
        />
        <Route element={<AppShell />}>
          <Route index element={<DashboardPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route
            path="products"
            element={
              <RequirePermission any={['product.read']}>
                <ProductsPage />
              </RequirePermission>
            }
          />
          <Route
            path="products/new"
            element={
              <RequirePermission any={['product.manage']}>
                <ProductFormPage />
              </RequirePermission>
            }
          />
          <Route
            path="products/:id"
            element={
              <RequirePermission any={['product.read']}>
                <ProductDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="products/:id/edit"
            element={
              <RequirePermission any={['product.manage']}>
                <ProductFormPage />
              </RequirePermission>
            }
          />
          <Route
            path="warehouses"
            element={
              <RequirePermission any={['warehouse.read']}>
                <WarehousesPage />
              </RequirePermission>
            }
          />
          <Route
            path="warehouses/:id"
            element={
              <RequirePermission any={['warehouse.read']}>
                <WarehouseDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="master-data"
            element={
              <RequirePermission any={['master.read']}>
                <MasterDataPage />
              </RequirePermission>
            }
          />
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
