export type Invoice = {
  number: string;
  customer: string;
  issued: string;
  due: string;
  total: number; // cents of currency
  currency: string;
  status: 'draft' | 'open' | 'paid' | 'void';
};

// Filters are the invoices page's: a status ('' for every one) and a period of issue dates.
export type Filters = { status: string; from: string; to: string };

export const query = (f: Filters) =>
  new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '')).toString();

export async function fetchInvoices(f: Filters): Promise<Invoice[]> {
  const res = await fetch(`/api/invoices?${query(f)}`);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// exportUrl is the CSV of the invoices the filters show; the api names the file after the period.
export const exportUrl = (f: Filters) => `/api/invoices/export.csv?${query(f)}`;
