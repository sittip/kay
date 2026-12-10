import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ImportResultView } from './ImportWizard';

const base = { dryRun: true, mode: 'create' as const, totalRows: 3, toCreate: 2, toUpdate: 1, unchanged: 0, committed: false };

describe('ImportResultView', () => {
  it('summarises a valid dry run', () => {
    renderWithProviders(<ImportResultView result={{ ...base, valid: true, errors: [], errorCount: 0 }} />, { locale: 'en' });
    expect(screen.getByText('The file is valid and ready to import')).toBeInTheDocument();
    expect(screen.getByText('3 rows · 2 new · 1 updated · 0 unchanged')).toBeInTheDocument();
  });

  it('lists row errors and says nothing was saved', () => {
    renderWithProviders(
      <ImportResultView
        result={{
          ...base,
          valid: false,
          errorCount: 2,
          errors: [
            { row: 2, column: 'sku', code: 'DUPLICATE_SKU', message: 'SKU already exists' },
            { row: 3, column: null, code: 'BUSINESS_RULE', message: 'An asset must be serialized' },
          ],
        }}
      />,
      { locale: 'en' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent('2');
    expect(screen.getByRole('table')).toHaveTextContent('SKU already exists');
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });
});
