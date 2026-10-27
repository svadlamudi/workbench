// money formats cents of a currency as the invoices page shows them: 1,250.00 USD.
export const money = (cents: number, currency: string) =>
  `${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
