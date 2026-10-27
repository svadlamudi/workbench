import { exportUrl, type Filters } from '../api';

export const NOTHING_TO_EXPORT = 'No invoices match these filters: nothing to export';

// ExportButton downloads the invoices the filters show as CSV. With none listed it is disabled and
// says why, rather than downloading a header alone.
export function ExportButton({ filters, count }: { filters: Filters; count: number }) {
  if (count === 0) {
    return <button className="secondary" disabled title={NOTHING_TO_EXPORT}>Export CSV</button>;
  }
  return <a className="button secondary" href={exportUrl(filters)} download>Export CSV</a>;
}
