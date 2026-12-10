// File: frontend/src/pages/auth/AuthLayout.tsx
import type { ReactNode } from 'react';
import { LanguageSwitchStandalone } from './LanguageSwitchStandalone';

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-navy-900 lg:flex-row">
      <div className="flex flex-col justify-between p-8 text-white lg:w-1/2 lg:p-12">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-md bg-white text-lg font-bold text-navy-900">I</div>
          <span className="text-xl font-semibold">IAMS</span>
        </div>
        <div className="hidden lg:block">
          <p className="text-3xl font-semibold leading-snug">ระบบบริหารคลังสินค้าและทรัพย์สิน</p>
          <p className="mt-2 text-navy-200">Enterprise Inventory &amp; Asset Management</p>
        </div>
        <p className="hidden text-xs text-navy-300 lg:block">© IAMS</p>
      </div>
      <div className="flex flex-1 items-center justify-center rounded-t-2xl bg-background p-6 lg:rounded-none">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex justify-end">
            <LanguageSwitchStandalone />
          </div>
          <div>
            <h1 className="text-2xl font-semibold text-navy-900">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
