import { useMemo } from 'react';
import { useSharedJsonState } from './useSharedJsonState';
import { useHiddenCanetLots } from './useHiddenCanetLots';
import { INVENTORY_MONTHLY_CLOSURES_KEY, type InventoryMonthlyCloseSnapshot } from '../utils/inventoryMonthlyClose';
import { canetStockAfterClose, canetStockRows, latestCanetClose, normalizeCanetMovements, type Movement } from '../utils/canetStock';
import seed from '../data/inventory_seed.json';

const options = { initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false };

// Stock consumers keep the actual ledger for history and dispatch references.
// A closed inventory with zero remaining rows is different from no closure.
export function useCanetClosingStock(canet: Movement[], huarte: Movement[]) {
  const [closures, , loading, sync] = useSharedJsonState<InventoryMonthlyCloseSnapshot[]>(INVENTORY_MONTHLY_CLOSURES_KEY, [], options);
  const [lots, , loadingLots, lotSync] = useSharedJsonState<Record<string, any>[]>('inventory_canet_lotes_v1', [], options);
  const [types, , loadingTypes, typeSync] = useSharedJsonState<Record<string, any>[]>('inventory_canet_tipos_v1', seed.tipos_movimiento, options);
  const hidden = useHiddenCanetLots();
  const endTime = new Date().setHours(23, 59, 59, 999);
  const rows = useMemo(() => {
    const end = new Date(endTime);
    const opening = latestCanetClose(closures, end);
    if (!opening) return null;
    const signs = new Map(types.map(row => [String(row.tipo_movimiento).trim(), Number(row.signo_1_1) || 0]));
    const movements = normalizeCanetMovements([...lots, ...opening.rows], canet, huarte, signs);
    return canetStockRows(canetStockAfterClose(opening, end, movements), '', (producto, lote) => hidden({ producto, lote }));
  }, [closures, lots, types, canet, huarte, endTime, hidden]);
  return { rows, loading: loading || loadingLots || loadingTypes, error: sync.syncError || lotSync.syncError || typeSync.syncError };
}
