import type { Delivery, Receipts } from './inventoryDeliveries';

export type ServiceFields = Record<string, string>;
type ServiceRecord = { process: string; year: number; month: number; fields: ServiceFields };
export const incidentKey = (id: string, field: string) => `incident.${id}.${field}`;

export type ServiceIncident = {
  id: string;
  opened: number;
  description: string;
  product: string;
  lot: string;
  solved: boolean;
  proposal: string;
  needsReview: boolean;
};

// Only edited fields are written into the selected month. Earlier months keep
// their own status, and a pending issue keeps the same id across months.
export function serviceIncidents(records: ServiceRecord[], year: number, month: number, current: ServiceFields) {
  const period = year * 100 + month;
  const history = records.filter(record => record.process === 'atencion_cliente' && record.year * 100 + record.month < period)
    .sort((a, b) => a.year - b.year || a.month - b.month);
  const items = new Map<string, { opened: number; last: number; values: ServiceFields }>();
  for (const record of [...history, { year, month, fields: current }]) {
    const date = record.year * 100 + record.month;
    for (const [key, value] of Object.entries(record.fields || {})) {
      const match = /^incident\.([^.]+)\.(.+)$/.exec(key);
      if (!match) continue;
      const [, id, field] = match;
      const item = items.get(id) || { opened: date, last: date, values: {} as ServiceFields };
      item.values[field] = value;
      item.last = date;
      items.set(id, item);
    }
  }
  const incidents: ServiceIncident[] = [];
  for (const [id, { opened, last, values }] of items) {
    if (values.removed === 'yes') continue;
    const solved = values.solved === 'yes';
    const proposal = values.proposal || '';
    const needsReview = !!proposal.trim() && proposal !== values.reviewedProposal;
    if (last < period && solved && !needsReview) continue;
    const product = values.product || '';
    incidents.push({
      id, opened, description: values.description || '', product,
      lot: product ? values['lot.' + product] || '' : '', solved, proposal, needsReview,
    });
  }
  return incidents.sort((a, b) => b.id.localeCompare(a.id));
}

export function serviceShipments(items: Delivery[], receipts: Receipts, year: number, month: number) {
  const prefix = `${year}-${String(month).padStart(2, '0')}-`;
  const orders = items.filter(item => item.dateKey.startsWith(prefix) && !item.manual && !item.transfer);
  const confirmed = orders.filter(item => receipts[item.key]?.received).length;
  return { dispatched: orders.length, confirmed, pending: orders.length - confirmed };
}
