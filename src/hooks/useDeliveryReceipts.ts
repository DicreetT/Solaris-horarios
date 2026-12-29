import { useSharedJsonState } from './useSharedJsonState';
import { mergeReceipts, type Receipts } from '../utils/inventoryDeliveries';

export function useDeliveryReceipts(userId: string) {
  return useSharedJsonState<Receipts>('inventory_delivery_receipts_v1', {}, {
    userId, initializeIfMissing: false, optimisticConcurrency: true, pollIntervalMs: 10000,
    mergeStrategy: mergeReceipts, mergeIncomingWithLocal: true,
  });
}
