import { useEffect, useState } from 'react';
import { fetchInvoices, type Filters, type Invoice } from '../api';
import { FilterBar } from './FilterBar';
import { InvoiceTable } from './InvoiceTable';

export function InvoicesPage() {
  const [filters, setFilters] = useState<Filters>({ status: '', from: '', to: '' });
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  useEffect(() => {
    setInvoices(null);
    fetchInvoices(filters).then(setInvoices, () => setInvoices([]));
  }, [filters]);
  return (
    <main className="invoices">
      <h1>Invoices</h1>
      <FilterBar filters={filters} count={invoices?.length ?? 0} onApply={setFilters} />
      <InvoiceTable invoices={invoices} />
    </main>
  );
}
