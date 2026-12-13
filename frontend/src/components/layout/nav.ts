// File: frontend/src/components/layout/nav.ts
// Sidebar entries. `permissions`: shown when the user holds ANY of them. `phase`: not built yet.
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  BarChart3,
  Boxes,
  ClipboardCheck,
  CornerDownLeft,
  Database,
  FileText,
  History,
  Layers,
  LayoutDashboard,
  Laptop,
  Package,
  ShieldCheck,
  SlidersHorizontal,
  Settings,
  Users,
  Warehouse,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';

export interface NavItem {
  to: string;
  label: MessageKey;
  icon: LucideIcon;
  permissions: string[];
  /** Phase in which the page is delivered; undefined = available now. */
  phase?: number;
}

/**
 * One of the 6 main menus (V3). A `single` menu is one link (its only item); the others expand to
 * their items. Warehouses and locations are not a main menu: they open from Inventory and Settings.
 */
export interface NavSection {
  key: string;
  label: MessageKey;
  icon: LucideIcon;
  single?: boolean;
  items: NavItem[];
}

/** Who may open the stock documents (same list as the API's document readers). */
export const DOCUMENT_READERS = [
  'inventory.read',
  'stock.in.create',
  'stock.out.create',
  'stock.out.self',
  'stock.transfer.create',
  'stock.return.create',
  'stock.adjust.create',
  'stock.reverse',
  'stock.count.post',
  'asset.issue',
];

export const NAV: NavSection[] = [
  {
    key: 'dashboard',
    label: 'nav.dashboard',
    icon: LayoutDashboard,
    single: true,
    items: [{ to: '/', label: 'nav.dashboard', icon: LayoutDashboard, permissions: [] }],
  },
  {
    key: 'inventory',
    label: 'nav.main.inventory',
    icon: Boxes,
    items: [
      { to: '/products', label: 'nav.products', icon: Package, permissions: ['product.read'] },
      { to: '/inventory', label: 'nav.inventory', icon: Boxes, permissions: ['inventory.read'] },
      { to: '/lots', label: 'nav.lots', icon: Layers, permissions: ['inventory.read'] },
      { to: '/stock-in', label: 'nav.stockIn', icon: ArrowDownToLine, permissions: ['stock.in.create'] },
      { to: '/stock-out', label: 'nav.stockOut', icon: ArrowUpFromLine, permissions: ['stock.out.create', 'stock.out.self', 'asset.issue'] },
      { to: '/transfers', label: 'nav.transfers', icon: ArrowLeftRight, permissions: ['stock.transfer.create', 'asset.issue'] },
      { to: '/returns', label: 'nav.returns', icon: CornerDownLeft, permissions: ['stock.return.create', 'asset.issue'] },
      { to: '/adjustments', label: 'nav.adjustments', icon: SlidersHorizontal, permissions: ['stock.adjust.create'] },
      { to: '/stock-counts', label: 'nav.stockCounts', icon: ClipboardCheck, permissions: ['stock.count.manage', 'stock.count.post'] },
      { to: '/stock-transactions', label: 'nav.stockDocuments', icon: FileText, permissions: DOCUMENT_READERS },
    ],
  },
  {
    key: 'assets',
    label: 'nav.main.assets',
    icon: Laptop,
    single: true,
    items: [{ to: '/assets', label: 'nav.main.assets', icon: Laptop, permissions: ['asset.read', 'asset.read.own'] }],
  },
  {
    key: 'repairs',
    label: 'nav.main.repairs',
    icon: Wrench,
    single: true,
    items: [{ to: '/repairs', label: 'nav.main.repairs', icon: Wrench, permissions: ['repair.read', 'repair.request', 'repair.manage', 'repair.assign', 'repair.close'] }],
  },
  {
    key: 'reports',
    label: 'nav.reports',
    icon: BarChart3,
    single: true,
    items: [{ to: '/reports', label: 'nav.reports', icon: BarChart3, permissions: ['report.read', 'stock.out.self'] }],
  },
  {
    key: 'settings',
    label: 'nav.main.settings',
    icon: Settings,
    items: [
      { to: '/users', label: 'nav.users', icon: Users, permissions: ['user.read'] },
      { to: '/roles', label: 'nav.roles', icon: ShieldCheck, permissions: ['user.read', 'role.manage'] },
      // Every role may read master data (forms need it), but the page is for back-office staff.
      { to: '/master-data', label: 'nav.masterData', icon: Database, permissions: ['master.manage', 'warehouse.read'] },
      { to: '/warehouses', label: 'nav.warehouses', icon: Warehouse, permissions: ['warehouse.read'] },
      { to: '/audit-logs', label: 'nav.auditLogs', icon: History, permissions: ['audit.read'] },
      { to: '/settings', label: 'nav.settings', icon: Settings, permissions: ['settings.manage'] },
    ],
  },
];

/** Sections and items visible to a user with the given permission check. */
export function visibleNav(can: (...permissions: string[]) => boolean): NavSection[] {
  return NAV.map((s) => ({ ...s, items: s.items.filter((i) => can(...i.permissions)) })).filter((s) => s.items.length > 0);
}

/**
 * The sidebar entry a path belongs to (longest matching prefix), with its section — used for the header
 * breadcrumb. '/' only matches the dashboard itself.
 */
export function activeNav(pathname: string): { section?: NavSection; item: NavItem } | undefined {
  let best: { section?: NavSection; item: NavItem } | undefined;
  for (const section of NAV) {
    for (const item of section.items) {
      const hit = item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`);
      if (hit && (!best || item.to.length > best.item.to.length)) best = { section, item };
    }
  }
  return best;
}

export const COMING_SOON: NavItem[] = NAV.flatMap((s) => s.items).filter((i) => i.phase !== undefined);
