import type { InventoryDailyClientRow, InventoryDailyReport, InventoryDailySimpleRow } from '../hooks/useInventoryDailyEvents';
import { toDateKey } from './dateUtils';

const clean = (value: unknown) => String(value ?? '').trim();

export type BillingArchiveEntry = {
  dateKey?: string;
  orders?: Array<{
    id?: string;
    status?: string;
    lastChangedAt?: string;
    createdAt?: string;
    invoiceDate?: string;
    movementType?: string;
    customerName?: string;
    invoiceNumber?: string;
    sourceWarehouse?: string;
    transferOrigin?: string;
    transferDestination?: string;
    lines?: Array<{
      movementId?: number;
      productCode?: string;
      productRaw?: string;
      lote?: string;
      quantity?: number | string;
    }>;
  }>;
};

export type DispatchOrder = NonNullable<BillingArchiveEntry['orders']>[number];
export type Delivery = {
  key: string;
  dateKey: string;
  invoice: string;
  customer: string;
  warehouse?: string;
  transfer?: boolean;
  manual?: boolean;
  movementIds?: number[];
  rows: InventoryDailySimpleRow[];
};

export const buildTablesFromArchive = (dateKey: string, archives: BillingArchiveEntry[] | null | undefined) => {
  const day = (Array.isArray(archives) ? archives : []).find((entry) => clean(entry.dateKey) === dateKey);
  const orders = Array.isArray(day?.orders) ? day.orders : [];
  const dispatched = orders.filter((order) => clean(order.status).toUpperCase() === 'DESPACHADO');
  const deliveries: Delivery[] = [];
  const shipments: InventoryDailySimpleRow[] = [];
  const transfers: InventoryDailySimpleRow[] = [];
  const clientsByName = new Map<string, InventoryDailyClientRow>();

  dispatched.forEach((order, orderIndex) => {
    const customer = clean(order.customerName) || 'Cliente sin nombre';
    const products: string[] = [];
    const transfer = clean(order.movementType).toLowerCase() === 'traspaso';
    const warehouse = transfer ? clean(order.transferOrigin) || clean(order.sourceWarehouse)
      : clean(order.sourceWarehouse) || clean(order.transferOrigin);
    const rows: InventoryDailySimpleRow[] = [];
    (Array.isArray(order.lines) ? order.lines : []).forEach((line, lineIndex) => {
      const row: InventoryDailySimpleRow = {
        id: `${clean(order.id) || orderIndex}_${lineIndex}_${clean(line.productCode)}`,
        producto: clean(line.productCode) || clean(line.productRaw),
        lote: clean(line.lote),
        cantidad: clean(line.quantity),
        cliente: customer,
        origen: warehouse,
        destino: clean(order.transferDestination),
        observation: clean(order.invoiceNumber),
      };
      products.push([row.producto, row.lote].filter(Boolean).join(' · '));
      rows.push(row);
      if (transfer) transfers.push(row);
      else shipments.push(row);
    });
    deliveries.push({
      key: clean(order.id) ? 'order:' + clean(order.id) : 'legacy:' + dateKey + ':' + orderIndex + ':' + clean(order.invoiceNumber),
      movementIds: (order.lines || []).map(line => Number(line.movementId)).filter(id => Number.isSafeInteger(id) && id > 0),
      dateKey, transfer, warehouse, rows, invoice: clean(order.invoiceNumber),
      customer: (transfer && clean(order.transferDestination)) || customer,
    });
    const prev = clientsByName.get(customer);
    clientsByName.set(customer, {
      id: prev?.id || `client_${orderIndex}_${customer}`,
      cliente: customer,
      pedidos: String((Number(prev?.pedidos) || 0) + 1),
      productos: [...(prev?.productos ? prev.productos.split(', ') : []), ...products].filter(Boolean).slice(0, 12).join(', '),
      observation: clean(order.invoiceNumber),
    });
  });

  return {
    deliveries,
    shipments,
    transfers,
    clients: Array.from(clientsByName.values()),
  };
};

// Display late dispatches immediately, without writing live data over a saved control.
// Use the original row IDs so existing corrections survive the next manual refresh.
export function collectDeliveries(archives: BillingArchiveEntry[], queue: DispatchOrder[], reports: InventoryDailyReport[]) {
  const days = new Map<string, DispatchOrder[]>();
  const seen = new Set<string>();
  const add = (day: string, order: DispatchOrder) => {
    if (!day || clean(order?.status).toUpperCase() !== 'DESPACHADO') return;
    const id = clean(order.id);
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(order);
  };
  // In duplicated archives prefer the later dispatch date, never an older snapshot.
  for (const day of [...archives].sort((a, b) => clean(b.dateKey).localeCompare(clean(a.dateKey)))) {
    for (const order of day.orders || []) add(clean(day.dateKey), order);
  }
  // The queue and archive are saved separately. An order can arrive in either first.
  for (const order of queue) {
    const date = new Date(order.lastChangedAt || order.createdAt || order.invoiceDate);
    if (Number.isFinite(date.getTime())) add(toDateKey(date), order);
  }
  const byDate = new Map(reports.map(report => [report.dateKey, report.manualTables]));
  const result: Delivery[] = [];
  for (const dateKey of new Set([...days.keys(), ...byDate.keys()])) {
    const tables = byDate.get(dateKey);
    const sales = new Map((tables?.shipments || []).map(row => [row.id, row]));
    const transfers = new Map((tables?.transfers || []).map(row => [row.id, row]));
    const { deliveries } = buildTablesFromArchive(dateKey, [{ dateKey, orders: days.get(dateKey) }]);
    for (const delivery of deliveries) {
      const stored = delivery.transfer ? transfers : sales;
      delivery.rows = delivery.rows.map(row => {
        const saved = stored.get(row.id);
        stored.delete(row.id);
        return saved || row;
      });
      if (!delivery.warehouse) {
        delivery.warehouse = [...new Set(delivery.rows.map(row => clean(row.origen)).filter(Boolean))].join(' · ');
      }
      if (!delivery.transfer) delivery.customer = clean(delivery.rows[0]?.cliente) || delivery.customer;
      result.push(delivery);
    }
    for (const row of sales.values()) {
      result.push({
        key: 'manual:' + dateKey + ':' + row.id, dateKey, manual: true, rows: [row],
        invoice: clean(row.observation), customer: clean(row.cliente || row.destino),
      });
    }
  }
  return result.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

export function hasDeliveryData(item: Delivery) {
  return !item.manual || !!item.customer || !!item.invoice || item.rows.some(row =>
    [row.producto, row.lote, row.cantidad].some(value => clean(value)));
}

export type Receipts = Record<string, { received: boolean; at: string; user: string; revision: number; movementIds?: number[] }>;

// Keep reversals as explicit records so another browser cannot revive an earlier check.
export function mergeReceipts(remote: Receipts, local: Receipts): Receipts {
  const merged = { ...remote };
  for (const [key, next] of Object.entries(local || {})) {
    const old = merged[key];
    if (!old || next.revision > old.revision || (next.revision === old.revision &&
        (next.at > old.at || (next.at === old.at && next.user > old.user)))) merged[key] = next;
  }
  return merged;
}

export function receiptUpdates(prev: Receipts, items: Delivery[], received: boolean, user: string, at: string): Receipts {
  const next = { ...prev };
  for (const item of items) {
    const old = prev[item.key];
    if (old?.received === received) continue;
    const movementIds = item.movementIds?.length ? item.movementIds : old?.movementIds;
    next[item.key] = { received, at, user, revision: (old?.revision || 0) + 1, ...(movementIds ? { movementIds } : {}) };
  }
  return next;
}

// A multi-product order, including each part of a kit, has the same ORDER marker.
// Avoid joining on customer, date or invoice alone. Two shipments may share them.
export function movementDeliveryLookup(receipts: Receipts, available: boolean) {
  const byId = new Map<number, string>();
  for (const [key, record] of Object.entries(receipts)) {
    for (const id of record.movementIds || []) {
      byId.set(id, byId.has(id) && byId.get(id) !== key ? '' : key);
    }
  }
  return (row: { id: number; notas?: string; tipo_movimiento: string; cantidad_signed?: number; source?: string }) => {
    const type = clean(row.tipo_movimiento).toLowerCase();
    if (!['venta', 'traspaso'].includes(type) || row.cantidad_signed >= 0 || clean(row.source).endsWith('_auto_in')) return '—';
    const order = clean(row.notas).match(/(?:^|\s)ORDER:([^|\s]+)\|LINE:/)?.[1];
    const key = order ? 'order:' + order : byId.get(row.id);
    if (!key && row.source !== 'facturacion_pdf') return '—';
    if (!available || !key) return 'Sin confirmar';
    return receipts[key]?.received ? 'Sí' : 'Pendiente';
  };
}
