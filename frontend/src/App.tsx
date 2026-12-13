// File: frontend/src/App.tsx
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth, RequirePermission } from '@/auth/guards';
import { AppShell } from '@/components/layout/AppShell';
import { COMING_SOON, DOCUMENT_READERS } from '@/components/layout/nav';
import { AssetDetailPage } from '@/pages/assets/AssetDetailPage';
import { AssetLabelsPage } from '@/pages/assets/AssetLabelsPage';
import { AssetsPage } from '@/pages/assets/AssetsPage';
import { NewRepairPage } from '@/pages/repairs/NewRepairPage';
import { RepairDetailPage } from '@/pages/repairs/RepairDetailPage';
import { RepairsPage } from '@/pages/repairs/RepairsPage';
import { LoginPage } from '@/pages/auth/LoginPage';
import { LotDetailPage } from '@/pages/lots/LotDetailPage';
import { LotsPage } from '@/pages/lots/LotsPage';
import { SetPasswordPage } from '@/pages/auth/SetPasswordPage';
import { MasterDataPage } from '@/pages/master-data/MasterDataPage';
import { ProductDetailPage } from '@/pages/products/ProductDetailPage';
import { ProductFormPage } from '@/pages/products/ProductFormPage';
import { ProductsPage } from '@/pages/products/ProductsPage';
import { ProfilePage } from '@/pages/ProfilePage';
import { RolesPage } from '@/pages/roles/RolesPage';
import { DashboardPage } from '@/pages/dashboard/DashboardPage';
import { ReportsPage } from '@/pages/reports/ReportsPage';
import { ComingSoonPage, NotFoundPage } from '@/pages/SimplePages';
import { AdjustmentPage } from '@/pages/stock/AdjustmentPage';
import { InventoryPage } from '@/pages/stock/InventoryPage';
import { ReturnPage } from '@/pages/stock/ReturnPage';
import { StockCountPage } from '@/pages/stock/StockCountPage';
import { StockCountsPage } from '@/pages/stock/StockCountsPage';
import { StockDocumentPage } from '@/pages/stock/StockDocumentPage';
import { StockDocumentPrintPage } from '@/pages/stock/StockDocumentPrintPage';
import { StockDocumentsPage } from '@/pages/stock/StockDocumentsPage';
import { StockInPage } from '@/pages/stock/StockInPage';
import { StockOutPage } from '@/pages/stock/StockOutPage';
import { TransferPage } from '@/pages/stock/TransferPage';
import { AuditLogsPage } from '@/pages/system/AuditLogsPage';
import { SettingsPage } from '@/pages/system/SettingsPage';
import { UserDetailPage } from '@/pages/users/UserDetailPage';
import { UsersPage } from '@/pages/users/UsersPage';
import { LabelsPage } from '@/pages/warehouses/LabelsPage';
import { WarehouseDetailPage } from '@/pages/warehouses/WarehouseDetailPage';
import { WarehousesPage } from '@/pages/warehouses/WarehousesPage';

/** Anyone who reports, reads or works on repairs. */
const REPAIR_PERMISSIONS = ['repair.read', 'repair.request', 'repair.manage', 'repair.assign', 'repair.close'];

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
        <Route
          path="assets/labels"
          element={
            <RequirePermission any={['asset.read']}>
              <AssetLabelsPage />
            </RequirePermission>
          }
        />
        <Route
          path="stock-transactions/:id/print"
          element={
            <RequirePermission any={DOCUMENT_READERS}>
              <StockDocumentPrintPage />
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
            path="inventory"
            element={
              <RequirePermission any={['inventory.read']}>
                <InventoryPage />
              </RequirePermission>
            }
          />
          <Route
            path="lots"
            element={
              <RequirePermission any={['inventory.read']}>
                <LotsPage />
              </RequirePermission>
            }
          />
          <Route
            path="lots/:id"
            element={
              <RequirePermission any={['inventory.read']}>
                <LotDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-in"
            element={
              <RequirePermission any={['stock.in.create']}>
                <StockInPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-out"
            element={
              <RequirePermission any={['stock.out.create', 'stock.out.self', 'asset.issue']}>
                <StockOutPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-transactions"
            element={
              <RequirePermission any={DOCUMENT_READERS}>
                <StockDocumentsPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-transactions/:id"
            element={
              <RequirePermission any={DOCUMENT_READERS}>
                <StockDocumentPage />
              </RequirePermission>
            }
          />
          <Route
            path="transfers"
            element={
              <RequirePermission any={['stock.transfer.create', 'asset.issue']}>
                <TransferPage />
              </RequirePermission>
            }
          />
          <Route
            path="returns"
            element={
              <RequirePermission any={['stock.return.create', 'asset.issue']}>
                <ReturnPage />
              </RequirePermission>
            }
          />
          <Route
            path="adjustments"
            element={
              <RequirePermission any={['stock.adjust.create']}>
                <AdjustmentPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-counts"
            element={
              <RequirePermission any={['stock.count.manage', 'stock.count.post', 'inventory.read']}>
                <StockCountsPage />
              </RequirePermission>
            }
          />
          <Route
            path="stock-counts/:id"
            element={
              <RequirePermission any={['stock.count.manage', 'stock.count.post', 'inventory.read']}>
                <StockCountPage />
              </RequirePermission>
            }
          />
          <Route
            path="assets"
            element={
              <RequirePermission any={['asset.read', 'asset.read.own']}>
                <AssetsPage />
              </RequirePermission>
            }
          />
          <Route
            path="assets/:id"
            element={
              <RequirePermission any={['asset.read', 'asset.read.own']}>
                <AssetDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="repairs"
            element={
              <RequirePermission any={REPAIR_PERMISSIONS}>
                <RepairsPage />
              </RequirePermission>
            }
          />
          <Route
            path="repairs/new"
            element={
              <RequirePermission any={['repair.request']}>
                <NewRepairPage />
              </RequirePermission>
            }
          />
          <Route
            path="repairs/:id"
            element={
              <RequirePermission any={REPAIR_PERMISSIONS}>
                <RepairDetailPage />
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
          <Route
            path="audit-logs"
            element={
              <RequirePermission any={['audit.read']}>
                <AuditLogsPage />
              </RequirePermission>
            }
          />
          <Route
            path="settings"
            element={
              <RequirePermission any={['settings.manage']}>
                <SettingsPage />
              </RequirePermission>
            }
          />
          <Route
            path="reports"
            element={
              <RequirePermission any={['report.read', 'stock.out.self']}>
                <ReportsPage />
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
