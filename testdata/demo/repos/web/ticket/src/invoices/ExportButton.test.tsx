import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExportButton, NOTHING_TO_EXPORT } from './ExportButton';

const september = { status: 'open', from: '2026-09-01', to: '2026-09-30' };

describe('ExportButton', () => {
  it('links to the export with the filters', () => {
    render(<ExportButton filters={september} count={3} />);
    expect(screen.getByText('Export CSV').getAttribute('href'))
      .toBe('/api/invoices/export.csv?status=open&from=2026-09-01&to=2026-09-30');
  });

  it('is disabled, saying why, for an empty list', () => {
    render(<ExportButton filters={september} count={0} />);
    const button = screen.getByText('Export CSV');
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('title')).toBe(NOTHING_TO_EXPORT);
  });
});
