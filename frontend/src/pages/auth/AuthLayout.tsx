// File: frontend/src/pages/auth/AuthLayout.tsx
// Sign-in / set-password frame: a navy brand panel (features of the system) beside the form.
import { Boxes, Laptop, ScrollText } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/layout/BrandMark';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { LanguageSwitchStandalone } from './LanguageSwitchStandalone';

const FEATURES: { icon: typeof Boxes; key: MessageKey }[] = [
  { icon: ScrollText, key: 'auth.feature.ledger' },
  { icon: Boxes, key: 'auth.feature.multiWarehouse' },
  { icon: Laptop, key: 'auth.feature.assets' },
];

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-full flex-col bg-navy-950 lg:flex-row">
      <div className="relative isolate overflow-hidden bg-gradient-to-br from-navy-800 via-navy-900 to-navy-950 px-6 py-8 text-white lg:flex lg:w-[46%] lg:flex-col lg:justify-between lg:p-12">
        <div className="bg-dot-grid absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_top_left,black_30%,transparent_75%)]" aria-hidden />
        <div className="absolute -right-24 -top-24 -z-10 size-96 rounded-full bg-navy-500/25 blur-3xl" aria-hidden />

        <div className="flex items-center gap-3">
          <BrandMark className="size-10" />
          <div className="leading-tight">
            <p className="text-lg font-semibold tracking-wide">{t('app.name')}</p>
            <p className="text-xs text-navy-200/80">Enterprise Inventory &amp; Asset Management</p>
          </div>
        </div>

        <div className="hidden max-w-md lg:block">
          <p className="text-[2rem] font-semibold leading-snug tracking-tight">{t('app.fullName')}</p>
          <ul className="mt-8 space-y-4">
            {FEATURES.map(({ icon: Icon, key }) => (
              <li key={key} className="flex items-start gap-3 text-sm text-navy-100/90">
                <span className="mt-0.5 rounded-lg bg-white/10 p-2 ring-1 ring-inset ring-white/15" aria-hidden>
                  <Icon className="size-4" />
                </span>
                <span className="pt-1">{t(key)}</span>
              </li>
            ))}
          </ul>
        </div>

        <p className="hidden text-xs text-navy-300/80 lg:block">© ASSET HUB</p>
      </div>

      <div className="flex flex-1 items-center justify-center rounded-t-3xl bg-background px-6 py-10 lg:rounded-none lg:px-12">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex justify-end">
            <LanguageSwitchStandalone />
          </div>
          <div className="rounded-2xl border bg-card p-6 shadow-raised sm:p-8">
            <div className="mb-6">
              <h1 className="text-2xl font-semibold tracking-tight text-navy-900">{title}</h1>
              {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
            </div>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
