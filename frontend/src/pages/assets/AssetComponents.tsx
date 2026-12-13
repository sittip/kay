// File: frontend/src/pages/assets/AssetComponents.tsx
// Badges shared by the asset pages.
import { ShieldAlert, ShieldCheck, ShieldOff, ShieldX } from 'lucide-react';
import type { AssetCondition, AssetStatus, WarrantyState } from '@/api/assets';
import type { RepairPriority, RepairStatus } from '@/api/repairs';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/I18nProvider';
import { isBadCondition, STATUS_VARIANT, WARRANTY_VARIANT } from './asset-ui';

export function AssetStatusBadge({ status }: { status: AssetStatus }) {
  const { t } = useI18n();
  return <Badge variant={STATUS_VARIANT[status]}>{t(`assetStatus.${status}`)}</Badge>;
}

export function ConditionBadge({ condition }: { condition: AssetCondition }) {
  const { t } = useI18n();
  return <Badge variant={isBadCondition(condition) ? 'destructive' : 'outline'}>{t(`condition.${condition}`)}</Badge>;
}

const WARRANTY_ICON = { ACTIVE: ShieldCheck, EXPIRING: ShieldAlert, EXPIRED: ShieldX, NONE: ShieldOff } as const;

export function WarrantyBadge({ state, daysLeft }: { state: WarrantyState; daysLeft: number | null }) {
  const { t } = useI18n();
  const Icon = WARRANTY_ICON[state];
  const text =
    state === 'EXPIRING' && daysLeft !== null
      ? t('warranty.daysLeft', { days: daysLeft })
      : state === 'EXPIRED' && daysLeft !== null
        ? t('warranty.expiredAgo', { days: -daysLeft })
        : t(`warranty.${state}`);
  return (
    <Badge variant={WARRANTY_VARIANT[state]}>
      <Icon className="size-3" aria-hidden />
      {text}
    </Badge>
  );
}

const REPAIR_VARIANT: Record<RepairStatus, 'warning' | 'success' | 'muted' | 'default' | 'outline' | 'destructive'> = {
  REPAIR_REQUESTED: 'outline',
  RECEIVED: 'default',
  DIAGNOSING: 'warning',
  UNDER_REPAIR: 'warning',
  WAITING_PARTS: 'warning',
  COMPLETED: 'success',
  UNREPAIRABLE: 'destructive',
  CLOSED: 'muted',
  CANCELLED: 'muted',
};

const PRIORITY_VARIANT: Record<RepairPriority, 'destructive' | 'warning' | 'outline' | 'muted'> = {
  URGENT: 'destructive',
  HIGH: 'warning',
  NORMAL: 'outline',
  LOW: 'muted',
};

export function RepairPriorityBadge({ priority }: { priority: RepairPriority }) {
  const { t } = useI18n();
  return <Badge variant={PRIORITY_VARIANT[priority]}>{t(`repairPriority.${priority}`)}</Badge>;
}

export function RepairStatusBadge({ status }: { status: RepairStatus }) {
  const { t } = useI18n();
  return <Badge variant={REPAIR_VARIANT[status]}>{t(`repairStatus.${status}`)}</Badge>;
}
