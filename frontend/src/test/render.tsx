// File: frontend/src/test/render.tsx
// Renders a component with the app's providers (router, query client, i18n).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { I18nProvider } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';

export function renderWithProviders(ui: ReactElement, { route = '/', locale = 'th' as Locale } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale={locale}>
        <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
