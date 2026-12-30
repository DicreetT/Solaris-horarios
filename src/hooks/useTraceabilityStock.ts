import { useMemo } from 'react';
import seed from '../data/inventory_seed.json';
import {
  canetStockAfterClose, canetStockRows, dateFromAny, monthEndDateFromKey, normalizeCanetMovements,
  stockControlByLot, STORAGE_HUARTE_VISUAL_STOCK_BY_LOT, type Movement, type HuarteStockCache,
} from '../utils/canetStock';
import { INVENTORY_MONTHLY_CLOSURES_KEY, type InventoryMonthlyCloseSnapshot } from '../utils/inventoryMonthlyClose';
import { isArchived, masterLotKey } from '../utils/traceability';
import { useInventoryMovementsDB } from './useInventoryMovementsDB';
import { useSharedJsonState } from './useSharedJsonState';

type Row = Record<string, any>;

export function useTraceabilityStock(userId: string, master: Map<string, Row>, archives: Row[]) {
  const options = { userId, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false };
  const [canet, , loadingCanet, canetSync] = useInventoryMovementsDB('canet', { repairWarehouses: false });
  const [huarte, , loadingHuarte, huarteSync] = useInventoryMovementsDB('huarte', { repairWarehouses: false });
  const [types, , loadingTypes, typeSync] = useSharedJsonState<Row[]>('inventory_canet_tipos_v1', seed.tipos_movimiento, options);
  const [closures, , loadingClosures, closeSync] = useSharedJsonState<InventoryMonthlyCloseSnapshot[]>(INVENTORY_MONTHLY_CLOSURES_KEY, [], options);
  const [cache, , loadingCache, cacheSync] = useSharedJsonState<HuarteStockCache | null>(STORAGE_HUARTE_VISUAL_STOCK_BY_LOT, null, options);
  const loading = loadingCanet || loadingHuarte || loadingClosures || loadingCache || loadingTypes;
  const error = canetSync.lastError || huarteSync.lastError || typeSync.syncError || closeSync.syncError || cacheSync.syncError;

  // Editing notes or uploading documents should not recalculate every inventory movement.
  const catalog = JSON.stringify(Array.from(master.values(), row => ({ producto: row.producto, lote: row.lote, estado: row.estado })));
  const today = new Date();
  const endTime = today.setHours(23, 59, 59, 999);
  const totals = useMemo(() => {
    return traceabilityStockAt(JSON.parse(catalog), canet, huarte, types, closures, cache, archives, endTime).byLot;
  }, [catalog, canet, huarte, types, closures, cache, archives, endTime]);

  return {
    movements: loadingCanet || canetSync.lastError ? null : canet,
    sellable: loading || error ? null : totals,
    error,
    refresh: () => {
      canetSync.reload();
      huarteSync.reload();
      typeSync.refresh();
      closeSync.refresh();
      cacheSync.refresh();
    },
  };
}

export function traceabilityStockAt(
  catalog: Row[], canet: Movement[], huarte: Movement[], types: Row[], closures: InventoryMonthlyCloseSnapshot[],
  cache: HuarteStockCache | null, archives: Row[], endTime: number, knownLots?: Row[],
) {
  const end = new Date(endTime);
  const monthKey = end.getFullYear() + '-' + String(end.getMonth() + 1).padStart(2, '0');
  const hidden = new Set(archives.filter(isArchived).map(row => row.id));
  const visible = catalog.filter(row => row.estado !== 'AGOTADO' && !hidden.has(masterLotKey(row.producto, row.lote)));
  const signs = new Map(types.map(row => [String(row.tipo_movimiento).trim(), Number(row.signo_1_1) || 0]));
  const movements = normalizeCanetMovements(knownLots ?? visible, canet, huarte, signs);
  const latest = closures.filter(snapshot => {
    const closeEnd = monthEndDateFromKey(snapshot.monthKey);
    return snapshot.scope === 'canet' && !snapshot.deletedAt && closeEnd && closeEnd <= end;
  }).sort((a, b) => b.monthKey.localeCompare(a.monthKey))[0];
  const base = canetStockAfterClose(latest, end, movements) ?? movements;
  const rows = canetStockRows(base.filter(m => {
    const date = dateFromAny(m.fecha);
    return m.afecta_stock?.toUpperCase() === 'SI' && (!date || date <= end);
  }));
  const stock = stockControlByLot(visible, rows, huarte, end, monthKey, cache);
  const byLot = new Map<string, number>();
  stock.sellableStockByLot.forEach((qty, key) => {
    const [product, lot] = key.split('|');
    const id = masterLotKey(product, lot);
    byLot.set(id, (byLot.get(id) || 0) + qty);
  });
  return { byLot, stock, movements };
}
