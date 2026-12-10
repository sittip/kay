// File: frontend/src/i18n/I18nProvider.tsx
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatDate, formatDateTime } from '@/lib/date';
import { format, type Locale, MESSAGES, type MessageKey } from './messages';

const STORAGE_KEY = 'iams.locale';

export interface I18n {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  date: (value: string | null | undefined) => string;
  dateTime: (value: string | null | undefined) => string;
  /** Picks the Thai or English variant of a bilingual field, falling back to the other. */
  pick: (en: string | null | undefined, th: string | null | undefined) => string;
}

const I18nContext = createContext<I18n | null>(null);

export function readStoredLocale(): Locale {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'en' || value === 'th' ? value : 'th';
  } catch {
    return 'th';
  }
}

export function I18nProvider({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale ?? readStoredLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private mode */
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<I18n>(
    () => ({
      locale,
      setLocale,
      t: (key, params) => format(MESSAGES[locale][key] ?? key, params),
      date: (v) => formatDate(v, locale),
      dateTime: (v) => formatDateTime(v, locale),
      pick: (enValue, thValue) => (locale === 'th' ? thValue || enValue : enValue || thValue) ?? '',
    }),
    [locale, setLocale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}
