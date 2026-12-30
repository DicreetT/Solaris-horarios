import type { PromotionRecord } from '../hooks/useFinanceOperations';

type Sale = { product: string; quantity: number };
type Stock = { product: string; stock: number };

export function marketingSummary(current: Sale[], previous: Sale[], inventory: Stock[]) {
  const products = new Map<string, { product: string; sold: number; previous: number; stock: number }>();
  const row = (product: string) => {
    if (!products.has(product)) products.set(product, { product, sold: 0, previous: 0, stock: 0 });
    return products.get(product)!;
  };
  current.forEach(item => { row(item.product).sold += item.quantity; });
  previous.forEach(item => { row(item.product).previous += item.quantity; });
  inventory.forEach(item => { row(item.product).stock += item.stock; });
  const rows = [...products.values()].sort((a, b) =>
    b.sold - a.sold || b.stock - a.stock || a.product.localeCompare(b.product, 'es'));
  const available = rows.filter(item => item.stock > 0);
  const minimum = available[available.length - 1]?.sold;
  return {
    rows,
    best: rows.filter(item => item.sold > 0 && item.sold === rows[0].sold),
    least: available.filter(item => item.sold === minimum),
    total: rows.reduce((sum, item) => sum + item.sold, 0),
    previousTotal: rows.reduce((sum, item) => sum + item.previous, 0),
  };
}

export function salesChange(current: number, previous: number) {
  if (!previous) return current ? 'Sin base anterior' : 'Sin ventas';
  return ((current - previous) / previous).toLocaleString('es-ES', {
    style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero',
  });
}

export function availableCoupons(promotions: PromotionRecord[], from: string, to: string, includeScheduled = false) {
  return promotions.filter(item => item.kind === 'coupon' && !item.deletedAt
    && (item.status === 'active' || (includeScheduled && item.status === 'scheduled'))
    && (!item.startDate || item.startDate <= to) && (!item.endDate || item.endDate >= from));
}
