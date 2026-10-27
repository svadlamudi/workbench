import { useState } from 'react';
import type { Filters } from '../api';
import { ExportButton } from './ExportButton';

const STATUSES = ['', 'draft', 'open', 'paid', 'void'];

// FilterBar picks the invoices the page lists; Apply hands them to the page, and Export CSV downloads
// those it lists.
export function FilterBar({ filters, count, onApply }: { filters: Filters; count: number; onApply: (f: Filters) => void }) {
  const [draft, setDraft] = useState(filters);
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <div className="filter-bar">
      <label>Status <select value={draft.status} onChange={set('status')}>
        {STATUSES.map(s => <option key={s} value={s}>{s || 'All'}</option>)}
      </select></label>
      <label>From <input type="date" value={draft.from} onChange={set('from')} /></label>
      <label>To <input type="date" value={draft.to} onChange={set('to')} /></label>
      <button className="primary" onClick={() => onApply(draft)}>Apply</button>
      <ExportButton filters={filters} count={count} />
    </div>
  );
}
