// Sum the line items of an invoice and apply the tax rate.
export function invoiceTotal(lines: { price: number; qty: number }[], taxRate: number): number {
  const net = lines.reduce((s, l) => s + l.price * l.qty, 0);
  return Math.round(net * (1 + taxRate) * 100) / 100;
}
