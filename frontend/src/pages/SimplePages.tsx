// File: frontend/src/pages/SimplePages.tsx
// "Under development" and 404 pages.
import { Construction, SearchX } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';

export function ComingSoonPage({ phase }: { phase: number }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <Construction className="size-12 text-navy-500" />
      <h1 className="text-xl font-semibold text-navy-900">{t('comingSoon.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('comingSoon.body', { phase })}</p>
    </div>
  );
}

export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <SearchX className="size-12 text-navy-500" />
      <h1 className="text-xl font-semibold text-navy-900">{t('notFound.title')}</h1>
      <Button asChild variant="outline">
        <Link to="/">{t('nav.dashboard')}</Link>
      </Button>
    </div>
  );
}
