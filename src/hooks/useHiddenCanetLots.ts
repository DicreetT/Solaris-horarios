import { useMemo } from 'react';
import { useSharedJsonState } from './useSharedJsonState';
import { isArchived, masterLotKey } from '../utils/traceability';

// Filter display rows only. History and signed movements remain intact.
export function useHiddenCanetLots() {
  const options = { initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false };
  const [archives] = useSharedJsonState<Record<string, any>[]>('inventory_canet_lot_archives_v1', [], options);
  const [lots] = useSharedJsonState<Record<string, any>[]>('inventory_canet_lotes_v1', [], options);
  const [deleted] = useSharedJsonState<string[]>('inventory_canet_deleted_lot_keys_v1', [], options);
  return useMemo(() => {
    const hidden = new Set(deleted);
    for (const row of archives) if (isArchived(row)) hidden.add(masterLotKey(row.producto, row.lote));
    for (const row of lots) {
      if (row.estado === 'AGOTADO' || row.deletedAt || row.deleted_at) hidden.add(masterLotKey(row.producto, row.lote));
    }
    return (row: { producto?: string; lote?: string }) => hidden.has(masterLotKey(row.producto, row.lote));
  }, [archives, lots, deleted]);
}
