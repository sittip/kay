// File: backend/src/common/i18n/locale.ts
export type Locale = 'th' | 'en';
export const DEFAULT_LOCALE: Locale = 'th';

/**
 * Picks th/en from an Accept-Language header by q-weight ("en-US,en;q=0.9,th;q=0.8" -> en).
 * Anything else falls back to Thai.
 */
export function resolveLocale(acceptLanguage: string | undefined | null, fallback: Locale = DEFAULT_LOCALE): Locale {
  if (!acceptLanguage) return fallback;
  const candidates = acceptLanguage
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number.parseFloat(q.slice(2)) : 1;
      return { lang: tag.split('-')[0], weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((c) => c.weight > 0 && (c.lang === 'th' || c.lang === 'en'))
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  return (candidates[0]?.lang as Locale | undefined) ?? fallback;
}
