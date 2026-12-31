import {
  CANET_MASTER_WAREHOUSES as CANET_MASTER_WAREHOUSE_ORDER, HUARTE_STOCK_WAREHOUSES,
  buildMissingTransferEntryMovements, calculateInventoryStockSnapshot,
  cleanInventoryValue as clean, toInventoryNumber as toNum,
  normalizeInventoryWarehouse as normalizeWarehouseAlias,
  inferInventoryMovementSign as inferMovementSignByType, getInventorySignedQuantity as inferSignedQuantityLoose,
  type InventoryStockRow,
} from './inventoryStock';
import type { InventoryMonthlyCloseSnapshot } from './inventoryMonthlyClose';

type GenericRow = Record<string, any>;
export type HuarteStockCache = { monthKey: string; updatedAt: string; byLot: Record<string, number>; byLotBodega?: Record<string, number> };
export type Movement = {
  id: number;
  fecha: string;
  tipo_movimiento: string;
  producto: string;
  lote: string;
  cantidad: number;
  bodega: string;
  cliente?: string;
  factura_doc?: string;
  destino?: string;
  notas?: string;
  afecta_stock?: string;
  signo?: number;
  cantidad_signed?: number;
  created_at?: string;
  updated_at?: string;
  updated_by?: string;
  source?: string;
  origin_canet_id?: number;
  origin_huarte_id?: number;
};

export const normalizeLotToken = (v: any) => clean(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
// Compatibilidad histórica: algunos registros viejos llegaron con "O" en vez de "0" (ej: O30).
export const normalizeLotCompareToken = (v: any) => normalizeLotToken(v).replace(/O/g, '0');
export const isInvalidLegacyLot = (producto: any, lote: any) =>
  clean(producto).toUpperCase() === 'KL' && normalizeLotToken(lote) === 'O30';
const SELLABLE_STOCK_WAREHOUSES = ['CANET', 'HUARTE', 'MAS BORRAS'];
const SELLABLE_STOCK_WAREHOUSE_SET = new Set(SELLABLE_STOCK_WAREHOUSES);
export const dateFromAny = (v: string | number): Date | null => {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    const dd = Number(slash[1]);
    const mm = Number(slash[2]);
    const yy = Number(slash[3]);
    const d = new Date(yy, mm - 1, dd, 0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  // Support numeric Excel serial dates
  if (/^[0-9.]+$/.test(s)) {
    const n = Number(s);
    if (!Number.isNaN(n) && n > 40000) { // Safety check for plausible dates
      const d = new Date((n - 25569) * 86400 * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
};
export const monthEndDateFromKey = (key: string) => {
  if (!key) return null;
  const [yy, mm] = key.split('-').map(Number);
  if (!Number.isFinite(yy) || !Number.isFinite(mm) || mm < 1 || mm > 12) return null;
  return new Date(yy, mm, 0, 23, 59, 59, 999);
};
const monthEndInputValue = (key: string) => {
  const end = monthEndDateFromKey(key);
  return end ? key + '-' + String(end.getDate()).padStart(2, '0') : '';
};
export const STORAGE_HUARTE_VISUAL_STOCK_BY_LOT = 'inventory_huarte_visual_stock_by_lot_v2';

export function normalizeCanetMovements(
  canetKnownActiveLotRows: GenericRow[], movimientos: Movement[], huarteMovimientosShared: Movement[], signByType: Map<string, number>,
) {
  const canonicalLot = (productoRaw: string, loteRaw: string) => {
    const producto = clean(productoRaw);
    const lote = clean(loteRaw);
    if (!producto || !lote) return lote;
    const lotToken = normalizeLotCompareToken(lote);
    const allLots = canetKnownActiveLotRows
      .filter((l) => clean(l.producto) === producto)
      .map((l) => clean(l.lote))
      .filter(Boolean);
    const exact = allLots.find(candidate => normalizeLotCompareToken(candidate) === lotToken);
    if (exact) return exact;
    const suffixMatches = allLots.filter((candidate) => {
      const cand = normalizeLotCompareToken(candidate);
      return cand.endsWith(lotToken);
    });
    if (suffixMatches.length > 0) {
      const preferred = [...suffixMatches].sort((a, b) => clean(b).length - clean(a).length)[0];
      if (preferred) return preferred;
    }
    const globalLots = canetKnownActiveLotRows.map((l) => clean(l.lote)).filter(Boolean);
    const globalSuffix = globalLots.filter((candidate) => normalizeLotCompareToken(candidate).endsWith(lotToken));
    if (globalSuffix.length === 1) return globalSuffix[0];
    return lote;
  };
  const canetBaseMovements = movimientos
    .map((m) => {
      const tipo = clean(m.tipo_movimiento);
      const qty = Math.abs(toNum(m.cantidad));
      const rowSign = toNum(m.signo);
      const hasSigned = m.cantidad_signed !== undefined && m.cantidad_signed !== null && clean(m.cantidad_signed) !== '';
      const signedFromRow = toNum(m.cantidad_signed);
      const configuredSign = toNum(signByType.get(tipo));
      const sign =
        rowSign !== 0
          ? rowSign
          : configuredSign !== 0
            ? configuredSign
            : hasSigned && signedFromRow !== 0
              ? signedFromRow < 0 ? -1 : 1
              : inferMovementSignByType(tipo, qty);
      const producto = clean(m.producto);
      const lote = canonicalLot(producto, clean(m.lote));
      return {
        ...m,
        producto,
        lote,
        bodega: normalizeWarehouseAlias(m.bodega),
        cantidad: qty,
        signo: sign,
        cantidad_signed: hasSigned ? signedFromRow : qty * sign,
        afecta_stock: clean(m.afecta_stock) || 'SI',
      };
    })
    .filter((m) => !isInvalidLegacyLot(m.producto, m.lote));
  const legacyTransferEntries = buildMissingTransferEntryMovements(canetBaseMovements, {
    existingMovements: canetBaseMovements,
    allowedDestinations: CANET_MASTER_WAREHOUSE_ORDER,
    idOffset: 1700000000,
    source: 'legacy_transfer_auto_in',
    normalizeProduct: (value) => clean(value),
    normalizeLot: (value, movement) => canonicalLot(clean((movement as any).producto), clean(value)),
    normalizeWarehouse: (value) => normalizeWarehouseAlias(value),
  }) as Movement[];
  const huarteTransferEntries = buildMissingTransferEntryMovements(huarteMovimientosShared as Movement[], {
    existingMovements: [...canetBaseMovements, ...legacyTransferEntries],
    allowedDestinations: CANET_MASTER_WAREHOUSE_ORDER,
    idOffset: 1800000000,
    source: 'huarte_transfer_auto_in',
    normalizeProduct: (value) => clean(value),
    normalizeLot: (value, movement) => canonicalLot(clean((movement as any).producto), clean(value)),
    normalizeWarehouse: (value) => normalizeWarehouseAlias(value),
  }) as Movement[];
  return [...canetBaseMovements, ...legacyTransferEntries, ...huarteTransferEntries];
}

// A close is a balance, not another receipt. A movement dated later always
// counts. On the closing day, only count IDs that were not in the snapshot.
export function canetCloseEnd(snapshot: InventoryMonthlyCloseSnapshot) {
  const cutoff = snapshot.canetCutoff;
  if (cutoff?.day?.startsWith(snapshot.monthKey + '-')) {
    const day = dateFromAny(cutoff.day);
    if (day) {
      day.setHours(23, 59, 59, 999);
      return day;
    }
  }
  return monthEndDateFromKey(snapshot.monthKey);
}

// A snapshot replaces the whole Canet inventory, including absent lots
// (zero). Never look up an older opening balance per lot or add two closes.
export function latestCanetClose(closures: InventoryMonthlyCloseSnapshot[], end: Date) {
  let latest: InventoryMonthlyCloseSnapshot | null = null;
  for (const snapshot of closures || []) {
    if (snapshot.scope !== 'canet' || snapshot.deletedAt) continue;
    const date = canetCloseEnd(snapshot);
    if (!date || date > end) continue;
    if (!latest || snapshot.monthKey > latest.monthKey ||
        (snapshot.monthKey === latest.monthKey && snapshot.closedAt > latest.closedAt)) latest = snapshot;
  }
  return latest;
}

export function canetCutoff(day: string, movements: Movement[]) {
  const time = dateFromAny(day)?.getTime();
  return { day, includedIds: movements
    .filter(row => dateFromAny(row.fecha)?.getTime() === time)
    .map(row => row.id) };
}

export const monthlyCloseRowsAsBaseMovements = (snapshot: InventoryMonthlyCloseSnapshot | null | undefined) => {
  if (!snapshot) return [] as Movement[];
  return snapshot.rows.map((row, index) => ({
    id: `monthly-close-${snapshot.id}-${index}` as any,
    fecha: snapshot.canetCutoff?.day || monthEndInputValue(snapshot.monthKey),
    tipo_movimiento: 'cierre_base',
    producto: clean(row.producto),
    lote: clean(row.lote),
    cantidad: Math.max(0, toNum(row.stock)),
    bodega: normalizeWarehouseAlias(row.bodega),
    cliente: '',
    destino: '',
    notas: `Base congelada ${snapshot.monthLabel}`,
    afecta_stock: 'SI',
    signo: 1,
    cantidad_signed: Math.max(0, toNum(row.stock)),
    created_at: snapshot.closedAt,
    updated_at: snapshot.closedAt,
    updated_by: snapshot.closedBy,
    source: 'monthly_close_base',
  })) as Movement[];
};
export const canetStockAfterClose = (snapshot: InventoryMonthlyCloseSnapshot | null | undefined, end: Date | null | undefined, normalizedMovements: Movement[]) => {
  if (!end) return null;
  if (!snapshot) return null;
  const baselineEnd = canetCloseEnd(snapshot);
  if (!baselineEnd || end < baselineEnd) return null;
  const included = new Set(snapshot.canetCutoff?.includedIds);
  const cutoffDay = dateFromAny(snapshot.canetCutoff?.day)?.getTime();
  const movementsAfterBaseline = normalizedMovements.filter((movement) => {
    if (clean(movement.afecta_stock).toUpperCase() !== 'SI') return false;
    const movementDate = dateFromAny(clean(movement.fecha));
    if (!movementDate || movementDate > end) return false;
    return movementDate > baselineEnd || (movementDate.getTime() === cutoffDay && !included.has(movement.id));
  });
  return [...monthlyCloseRowsAsBaseMovements(snapshot), ...movementsAfterBaseline];
};

export function canetStockRows(
  stockBaseVisible: Movement[], selectedWarehouse = '', hidden: (product: string, lot: string) => boolean = () => false,
) {
  return calculateInventoryStockSnapshot(stockBaseVisible, {
    scope: 'canet',
    normalizeProduct: (value) => clean(value),
    normalizeLot: (value) => clean(value),
    normalizeWarehouse: (value) => normalizeWarehouseAlias(value),
    includeMovement: (movement) => {
      const bodega = normalizeWarehouseAlias(clean(movement.bodega));
      if (selectedWarehouse && bodega.toUpperCase() !== selectedWarehouse) return false;
      return !HUARTE_STOCK_WAREHOUSES.includes(bodega);
    },
    floorNegativeRunningBalance: true,
    rowTransform: (row) => {
      const safeStock = Math.max(0, toNum(row.stock));
      return { ...row, stock: safeStock };
    },
    rowFilter: (row) => !hidden(row.producto, row.lote) && toNum(row.stock) > 0,
  }).rows
    .filter((row) => toNum(row.stock) > 0)
    .sort((a, b) => a.producto.localeCompare(b.producto) || a.lote.localeCompare(b.lote) || a.bodega.localeCompare(b.bodega));
}

// Shared by Control de stock and Trazabilidad. Huarte contributes its own warehouse only.
export function stockControlByLot(
  visibleLotes: GenericRow[], stockByPLB: InventoryStockRow[], huarteMovimientosShared: Movement[],
  periodEnd: Date | null, periodFileKey: string, huarteVisualStockByLotCache: HuarteStockCache | null,
  matchesScope: (producto: string, lote: string) => boolean = () => true,
) {
  const canetLotsByProduct = new Map<string, string[]>();
  const allCanetLots: string[] = [];
  for (const l of visibleLotes) {
    const producto = clean(l.producto);
    const lote = clean(l.lote);
    if (!producto || !lote) continue;
    allCanetLots.push(lote);
    if (!canetLotsByProduct.has(producto)) canetLotsByProduct.set(producto, []);
    const list = canetLotsByProduct.get(producto)!;
    if (!list.includes(lote)) list.push(lote);
  }
  const canonicalCanetLot = (productoRaw: string, loteRaw: string) => {
    const producto = clean(productoRaw);
    const lote = clean(loteRaw);
    if (isInvalidLegacyLot(producto, lote)) return lote;
    if (!producto || !lote) return lote;
    const token = normalizeLotCompareToken(lote);
    const productLots = canetLotsByProduct.get(producto) || [];
    const exact = productLots.find(candidate => normalizeLotCompareToken(candidate) === token);
    if (exact) return exact;
    const productMatches = productLots.filter((candidate) => normalizeLotCompareToken(candidate).endsWith(token));
    if (productMatches.length > 0) {
      const preferred = [...productMatches].sort((a, b) => clean(b).length - clean(a).length)[0];
      if (preferred) return preferred;
    }
    const globalMatches = allCanetLots.filter((candidate) => normalizeLotCompareToken(candidate).endsWith(token));
    if (globalMatches.length === 1) return globalMatches[0];
    return lote;
  };
  const canetStockByLot = new Map<string, number>();
  const sellableStockByLot = new Map<string, number>();
  const sellableStockBreakdownByLot = new Map<string, Map<string, number>>();
  const addSellableStock = (producto: string, lote: string, bodega: string, stock: number) => {
    const safeStock = Math.max(0, toNum(stock));
    if (safeStock <= 0) return;
    if (!SELLABLE_STOCK_WAREHOUSE_SET.has(bodega)) return;
    const key = `${producto}|${lote}`;
    sellableStockByLot.set(key, (sellableStockByLot.get(key) || 0) + safeStock);
    if (!sellableStockBreakdownByLot.has(key)) sellableStockBreakdownByLot.set(key, new Map<string, number>());
    const byWarehouse = sellableStockBreakdownByLot.get(key)!;
    byWarehouse.set(bodega, (byWarehouse.get(bodega) || 0) + safeStock);
  };
  for (const row of stockByPLB) {
    const producto = clean(row.producto);
    if (isInvalidLegacyLot(producto, clean(row.lote))) continue;
    const lote = canonicalCanetLot(producto, clean(row.lote));
    if (!producto || !lote || !matchesScope(producto, lote)) continue;
    const bodega = normalizeWarehouseAlias(clean(row.bodega)).toUpperCase();
    const stock = Math.max(0, toNum(row.stock));
    if (bodega === 'CANET') {
      const key = `${producto}|${lote}`;
      canetStockByLot.set(key, (canetStockByLot.get(key) || 0) + stock);
    }
    addSellableStock(producto, lote, bodega, stock);
  }

  const huarteRawStockByPLB = new Map<string, number>();
  for (const m of huarteMovimientosShared) {
    if (clean(m?.afecta_stock || 'SI').toUpperCase() !== 'SI') continue;
    const d = dateFromAny(clean(m?.fecha));
    if (periodEnd && d && d > periodEnd) continue;
    const producto = clean(m?.producto);
    if (isInvalidLegacyLot(producto, clean(m?.lote))) continue;
    const lote = canonicalCanetLot(producto, clean(m?.lote));
    if (!producto || !lote || !matchesScope(producto, lote)) continue;
    const bodega = normalizeWarehouseAlias(clean(m?.bodega)).toUpperCase();
    // Keep this aligned with Inventario Huarte visual stock sign inference.
    const signed = inferSignedQuantityLoose({
      cantidad: toNum(m?.cantidad),
      cantidad_signed: m?.cantidad_signed,
      signo: toNum(m?.signo),
      tipo_movimiento: clean(m?.tipo_movimiento),
    });
    const key = `${producto}|${lote}|${bodega}`;
    huarteRawStockByPLB.set(key, (huarteRawStockByPLB.get(key) || 0) + signed);
  }

  // Reproduce "visual stock" behavior: stock is shown by bodega and clipped to non-negative.
  const huarteVisualTotalByLot = new Map<string, number>();
  const huarteVisualCanetByLot = new Map<string, number>();
  const huarteVisualHuarteOnlyByLot = new Map<string, number>();
  const huarteVisualSellableByLot = new Map<string, number>();
  for (const [key, raw] of huarteRawStockByPLB.entries()) {
    const [producto, lote, bodega] = key.split('|');
    const safeStock = Math.max(0, Math.round(toNum(raw)));
    if (safeStock <= 0) continue;
    const lotKey = `${producto}|${lote}`;
    huarteVisualTotalByLot.set(lotKey, (huarteVisualTotalByLot.get(lotKey) || 0) + safeStock);
    if (bodega === 'CANET') {
      huarteVisualCanetByLot.set(lotKey, (huarteVisualCanetByLot.get(lotKey) || 0) + safeStock);
    }
    if (HUARTE_STOCK_WAREHOUSES.includes(bodega)) {
      huarteVisualHuarteOnlyByLot.set(lotKey, (huarteVisualHuarteOnlyByLot.get(lotKey) || 0) + safeStock);
    }
    if (bodega === 'HUARTE') {
      huarteVisualSellableByLot.set(lotKey, (huarteVisualSellableByLot.get(lotKey) || 0) + safeStock);
    }
  }
  const huarteVisualCacheByLot = new Map<string, number>();
  const huarteVisualCacheCanetByLot = new Map<string, number>();
  const huarteVisualCacheHuarteByLot = new Map<string, number>();
  const huarteVisualCacheSellableByLot = new Map<string, number>();
  const hasCacheBreakdown = !!(
    huarteVisualStockByLotCache &&
    clean(huarteVisualStockByLotCache.monthKey) === clean(periodFileKey) &&
    huarteVisualStockByLotCache.byLotBodega &&
    Object.keys(huarteVisualStockByLotCache.byLotBodega).length > 0
  );
  if (huarteVisualStockByLotCache && clean(huarteVisualStockByLotCache.monthKey) === clean(periodFileKey)) {
    Object.entries(huarteVisualStockByLotCache.byLot || {}).forEach(([key, value]) => {
      const [producto, lote] = key.split('|');
      if (!producto || !lote || !matchesScope(producto, lote)) return;
      huarteVisualCacheByLot.set(`${producto}|${lote}`, Math.max(0, toNum(value)));
    });
    Object.entries(huarteVisualStockByLotCache.byLotBodega || {}).forEach(([key, value]) => {
      const [producto, lote, bodegaRaw] = key.split('|');
      if (!producto || !lote || !bodegaRaw || !matchesScope(producto, lote)) return;
      const bodega = normalizeWarehouseAlias(bodegaRaw).toUpperCase();
      const lotKey = `${producto}|${lote}`;
      const safe = Math.max(0, toNum(value));
      if (bodega === 'CANET') {
        huarteVisualCacheCanetByLot.set(lotKey, (huarteVisualCacheCanetByLot.get(lotKey) || 0) + safe);
      }
      if (HUARTE_STOCK_WAREHOUSES.includes(bodega)) {
        huarteVisualCacheHuarteByLot.set(lotKey, (huarteVisualCacheHuarteByLot.get(lotKey) || 0) + safe);
      }
      if (bodega === 'HUARTE') {
        huarteVisualCacheSellableByLot.set(lotKey, (huarteVisualCacheSellableByLot.get(lotKey) || 0) + safe);
      }
    });
  }
  const huarteSellableSource = hasCacheBreakdown ? huarteVisualCacheSellableByLot : huarteVisualSellableByLot;
  for (const [key, stock] of huarteSellableSource.entries()) {
    const [producto, lote] = key.split('|');
    if (!producto || !lote || !matchesScope(producto, lote)) continue;
    addSellableStock(producto, lote, 'HUARTE', stock);
  }

  return {
    canetStockByLot, sellableStockByLot, sellableStockBreakdownByLot,
    huarteVisualTotalByLot, huarteVisualCacheByLot, hasCacheBreakdown,
    huarteVisualCacheCanetByLot, huarteVisualCanetByLot, huarteVisualCacheHuarteByLot, huarteVisualHuarteOnlyByLot
  };
}
