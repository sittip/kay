// File: frontend/src/pages/auth/LanguageSwitchStandalone.tsx
// Language switch for pages shown before sign-in (no profile to save the choice to).
import { Globe } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';

export function LanguageSwitchStandalone() {
  const { locale, setLocale, t } = useI18n();
  const next = locale === 'th' ? 'en' : 'th';
  return (
    <Button variant="ghost" size="sm" onClick={() => setLocale(next)}>
      <Globe />
      {t(`lang.${next}`)}
    </Button>
  );
}
