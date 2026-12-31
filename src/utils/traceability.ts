import type { AlbaranDocument, AlbaranProduct } from '../hooks/useAlbaranes';

type Row = Record<string, any>;
const clean = (value: unknown) => String(value ?? '').trim();
const aliases: Record<string, string> = {
  SOLARVITAL: 'SV', SOLAR: 'SV', ENTEROVITAL: 'ENT', ENTERO: 'ENT', ENTHERO: 'ENT',
  ENTHEROVITAL: 'ENT', AVIROVITAL: 'AV', AVIRO: 'AV', AVHIRO: 'AV', AVHIROVITAL: 'AV',
  REGENERIUM: 'RG', REGENERYUM: 'RG', REGEN: 'RG', ISOTONICO: 'ISO', ISOTONIC: 'ISO',
  KHLA: 'KL', KHALA: 'KL', CALA: 'KL', KALAH: 'KL',
};
export function productKey(value: unknown) {
  const key = clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, '');
  return aliases[key] || key;
}

export function masterLotKey(product: unknown, lot: unknown) {
  return productKey(product) + '|' + clean(lot).toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0');
}

export function vialCount(value: unknown) {
  const raw = clean(value).replace(/\s+/g, '').replace(/[a-záéíóú]+$/i, '');
  const parsed = Number(raw.replace(/\.(?=\d{3}(?:[.,]|$))/g, '').replace(',', '.'));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function boxFactor(product: unknown, configured?: unknown) {
  const code = productKey(product);
  if (['ENT', 'SV'].includes(code)) return 20;
  if (!code || /(^| )KITS?( |$)/.test(code) || code === 'TK') return 0;
  return 1;
}

// An equivalent is a volume, not a count of complete boxes lost from stock.
export function damageBoxCount(vials: number, factor: number) {
  if (!Number.isSafeInteger(vials) || vials < 0 || !Number.isSafeInteger(factor) || factor <= 0) return null;
  return vials / factor;
}

export function damageBoxEquivalent(vials: number, factor: number) {
  const boxes = damageBoxCount(vials, factor);
  if (boxes == null) return '';
  const whole = Math.floor(boxes);
  const loose = vials % factor;
  const label = (n: number) => n.toLocaleString('es-ES') + (n === 1 ? ' caja' : ' cajas');
  if (!loose || !whole) return label(boxes);
  return label(boxes) + ' (' + label(whole) + ' + ' + loose + (loose === 1 ? ' vial)' : ' viales)');
}

export function lotBalance(received: number, factor: number, made: number, production: number, shipping: number, closed: boolean) {
  const complete = (vials: number) => factor ? Math.floor(Math.max(0, vials) / factor) : 0;
  const goodVials = Math.max(0, received - production);
  const capacity = complete(goodVials);
  return {
    boxes: complete(received), loose: factor ? received % factor : 0,
    goodVials, goodLoose: factor ? goodVials % factor : 0,
    capacity, potential: closed ? 0 : Math.max(0, capacity - made),
    difference: received - made * factor - production,
    usable: complete(made * factor - shipping),
  };
}

// A direct receipt can already be finished stock. Never count the delivery note as a movement.
export function finishedBoxes(movement: Row, factor: number) {
  if (clean(movement.afecta_stock).toUpperCase() !== 'SI') return 0;
  const type = clean(movement.tipo_movimiento).toLowerCase();
  if (!type.includes('ensambl') && !(factor === 1 && type === 'entrada_bruto')) return 0;
  return Math.max(0, Number(movement.cantidad_signed ?? movement.cantidad) || 0);
}

export function lotFromTitle(title: string) {
  return title.match(/^\s*lote\s*[:#]?\s*([a-z0-9]+(?:[./_-][a-z0-9]+)*)(?=\s|$)/i)?.[1] || '';
}

export function linkedDocuments(products: AlbaranProduct[]) {
  const byLot = new Map<string, AlbaranDocument[]>();
  for (const product of products) for (const tag of product.tags) for (const doc of tag.documents) {
    // Only explicit complete lot references. A37 must not match 2606A37.
    const lot = lotFromTitle(doc.title);
    if ((!lot && !doc.traceLotKey) || tag.deletedAt) continue;
    const key = doc.traceLotKey || masterLotKey(product.name, lot);
    const docs = byLot.get(key) || [];
    if (!docs.some(item => item.id === doc.id)) docs.push(doc);
    byLot.set(key, docs);
  }
  return byLot;
}

export function damageTotals(docs: AlbaranDocument[] = []) {
  const totals = { production: 0, shipping: 0 };
  const seen = new Set<string>();
  for (const doc of docs) for (const damage of doc.damageHistory) {
    if (seen.has(damage.id)) continue;
    seen.add(damage.id);
    totals[damage.kind === 'envio' ? 'shipping' : 'production'] += damage.quantity;
  }
  return totals;
}

export function masterDate(value: unknown) {
  const raw = clean(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  if (/^\d{5}(?:\.0+)?$/.test(raw)) return new Date((Number(raw) - 25569) * 86400000).toISOString().slice(0, 10);
  return raw.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
}

export function isArchived(row?: Row) {
  return !!row?.archivedAt && (!row.restoredAt || Date.parse(row.archivedAt) > Date.parse(row.restoredAt));
}

// Materialize a single view, leaving history, ids and movement references in their original store.
export function canetLots(master: Row[], dossier: Row[], deleted: string[] = []) {
  const rows = new Map<string, Row>();
  const removed = new Set(deleted);
  for (const row of master) {
    const key = masterLotKey(row.producto, row.lote);
    if (!row.producto || !row.lote || removed.has(key) || row.deletedAt || row.deleted_at) continue;
    const producto = productKey(row.producto);
    if (!rows.has(key) || producto === row.producto) rows.set(key, { ...row, producto });
  }
  for (const lot of dossier) {
    const key = masterLotKey(lot.productName, lot.lotNumber);
    if (!lot.productName || !lot.lotNumber || removed.has(key)) continue;
    const prev = rows.get(key);
    rows.set(key, {
      estado: 'ACTIVO', ensamblaje_finalizado: 'NO', ...prev,
      producto: productKey(lot.productName), lote: prev?.lote || lot.lotNumber,
      viales_recibidos: lot.deliveryNoteQuantity || lot.quantity || '',
      fecha_caducidad: lot.expiryDate ?? prev?.fecha_caducidad,
      fecha_alta: lot.deliveryDate ?? prev?.fecha_alta, notas: lot.processNotes ?? prev?.notas,
      origen_dossier_trazabilidad: 'SI',
    });
  }
  return rows;
}
