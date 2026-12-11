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
  LayoutDashboard,
  Laptop,
  Package,
  ShieldCheck,
  SlidersHorizontal,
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

export interface NavSection {
  label?: MessageKey;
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
];

export const NAV: NavSection[] = [
  { items: [{ to: '/', label: 'nav.dashboard', icon: LayoutDashboard, permissions: [] }] },
  {
    label: 'nav.section.inventory',
    items: [
      { to: '/products', label: 'nav.products', icon: Package, permissions: ['product.read'] },
      { to: '/warehouses', label: 'nav.warehouses', icon: Warehouse, permissions: ['warehouse.read'] },
      { to: '/inventory', label: 'nav.inventory', icon: Boxes, permissions: ['inventory.read'] },
      { to: '/stock-in', label: 'nav.stockIn', icon: ArrowDownToLine, permissions: ['stock.in.create'] },
      { to: '/stock-out', label: 'nav.stockOut', icon: ArrowUpFromLine, permissions: ['stock.out.create', 'stock.out.self'] },
      { to: '/stock-transactions', label: 'nav.stockDocuments', icon: FileText, permissions: DOCUMENT_READERS },
      { to: '/transfers', label: 'nav.transfers', icon: ArrowLeftRight, permissions: ['stock.transfer.create'] },
      { to: '/returns', label: 'nav.returns', icon: CornerDownLeft, permissions: ['stock.return.create'] },
      { to: '/adjustments', label: 'nav.adjustments', icon: SlidersHorizontal, permissions: ['stock.adjust.create'] },
      { to: '/assets', label: 'nav.assets', icon: Laptop, permissions: ['asset.read', 'asset.read.own'] },
      { to: '/repairs', label: 'nav.repairs', icon: Wrench, permissions: ['asset.read'] },
      { to: '/stock-counts', label: 'nav.stockCounts', icon: ClipboardCheck, permissions: ['stock.count.manage', 'stock.count.post'] },
      { to: '/reports', label: 'nav.reports', icon: BarChart3, permissions: ['report.read', 'stock.out.self'] },
    ],
  },
  {
    label: 'nav.section.admin',
    items: [
      // Every role may read master data (forms need it), but the page is for back-office staff.
      { to: '/master-data', label: 'nav.masterData', icon: Database, permissions: ['master.manage', 'warehouse.read'] },
      { to: '/users', label: 'nav.users', icon: Users, permissions: ['user.read'] },
      { to: '/roles', label: 'nav.roles', icon: ShieldCheck, permissions: ['user.read', 'role.manage'] },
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
