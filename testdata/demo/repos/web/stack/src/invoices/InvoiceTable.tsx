import type { Invoice } from '../api';
import { money } from '../money';

export function InvoiceTable({ invoices }: { invoices: Invoice[] | null }) {
  if (invoices === null) return <p className="muted">Loading…</p>;
  if (invoices.length === 0) return <p className="empty">No invoices in this period.</p>;
  return (
    <table className="invoice-table">
      <thead>
        <tr><th>Number</th><th>Customer</th><th>Issued</th><th>Due</th><th className="num">Tax</th><th className="num">Amount</th><th>Status</th></tr>
      </thead>
      <tbody>
        {invoices.map(inv => (
          <tr key={inv.number}>
            <td>{inv.number}</td>
            <td>{inv.customer}</td>
            <td>{inv.issued.slice(0, 10)}</td>
            <td>{inv.due.slice(0, 10)}</td>
            <td className="num">{money(inv.tax, inv.currency)}</td>
            <td className="num">{money(inv.total, inv.currency)}</td>
            <td><span className={`status ${inv.status}`}>{inv.status}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
