import { saveHistorySlot } from '../utils/sharedJsonHistorySlots';
import { useCallback, useEffect, useRef, useState } from 'react';
import { watchSharedJson } from './sharedJsonUpdates';
import { supabase } from '../lib/supabase';
import { persistSharedJsonWithCas } from '../utils/sharedJsonConcurrency';
import { readSharedJsonDrafts, writeSharedJsonDraft, acknowledgeSharedJsonDrafts, browserDraftStorage } from '../utils/sharedJsonDrafts';

export type SharedJsonPersistence = {
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
  localDraftSaved: boolean;
  syncError: string | null;
  refresh: () => void;
  retry: () => void;
  flush: () => Promise<void>;
};

type Options = {
  // For shared approvals, keep the last acknowledged document separate from pending edits.
  onConfirmedSnapshot?: (value: any, revision?: string) => void;
  isCompleteSnapshot?: (value: unknown) => boolean;
  optimisticConcurrency?: boolean;
  userId?: string;
  initializeIfMissing?: boolean;
  pollIntervalMs?: number;
  protectFromEmptyOverwrite?: boolean;
  preferRemoteSnapshot?: boolean;
  mergeBeforePersist?: boolean;
  mergeStrategy?: (remote: any, local: any) => any;
  mergeIncomingWithLocal?: boolean;
  enableHistory?: boolean;
  historyByReportDate?: boolean;
  separateHistoryRows?: boolean;
  maxHistoryEntries?: number;
  isUsefulPayload?: (payload: any) => boolean;
};

// Postgres returns offsets in REST and UTC in realtime. Preserve microseconds
// when two different commits landed within the same millisecond.
function revisionNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const fraction = value.match(/\.(\d+)/)?.[1] || '';
  return Date.parse(value) * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6));
}

const pendingSharedJsonWrites = new Set<Promise<unknown>>();
const DEFAULT_SHARED_JSON_POLL_MS = 600000;
const MIN_SHARED_JSON_REFRESH_GAP_MS = 30000;
const DEFAULT_SHARED_JSON_HISTORY_LIMIT = 40;

type SharedJsonHistorySnapshot = {
  id: string;
  savedAt: string;
  source: 'before_remote' | 'after_save';
  updatedBy: string | null;
  payload: unknown;
};

export function sharedJsonHistoryKeyFor(key: string) {
  return `shared_json_state_history:${key}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((itemKey) => `${JSON.stringify(itemKey)}:${stableStringify((value as Record<string, unknown>)[itemKey])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function historyPayloadSignature(value: unknown) {
  return stableStringify(value);
}

function trackSharedJsonWrite<T>(promise: Promise<T>): Promise<T> {
  pendingSharedJsonWrites.add(promise);
  void promise.finally(() => {
    pendingSharedJsonWrites.delete(promise);
  });
  return promise;
}

export async function flushSharedJsonStateWrites(timeoutMs = 6000): Promise<void> {
  const pending = Array.from(pendingSharedJsonWrites);
  if (pending.length === 0) return;
  await Promise.race([
    Promise.allSettled(pending).then((): void => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

function withTimeout<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      settled = true;
      reject(new Error(`${label}: timeout`));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isTransientPersistError(error: unknown) {
  const text = String((error as any)?.message ?? error ?? '').toLowerCase();
  return (
    text.includes('timeout') ||
    text.includes('timed out') ||
    text.includes('tiempo de espera') ||
    text.includes('failed to fetch') ||
    text.includes('network')
  );
}

function isEffectivelyEmpty(value: unknown): boolean {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0 || value.every(isEffectivelyEmpty);
  if (typeof value === 'string') return value.trim().length === 0;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length === 0 || entries.every(([, entryValue]) => isEffectivelyEmpty(entryValue));
  }
  return false;
}

function safeReadLocal<T>(cacheKey: string): T | undefined {
  try {
    const raw = window.localStorage.getItem(cacheKey);
    if (!raw) return undefined;
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function safeWriteLocal<T>(cacheKey: string, value: T) {
  try {
    window.localStorage.setItem(cacheKey, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function entityVersionMs(value: Record<string, any>) {
  const candidates = [
    'lastChangedAt',
    'updatedAt',
    'updated_at',
    'deletedAt',
    'attachedAt',
    'archivedAt',
    'restoredAt',
    'createdAt',
    'created_at',
  ];
  for (const field of candidates) {
    const raw = value[field];
    if (raw == null || raw === '') continue;
    const ts = new Date(String(raw)).getTime();
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

function parseTimestampMs(raw: unknown) {
  if (raw == null || raw === '') return 0;
  const ts = new Date(String(raw)).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

function mergeEntitiesByHeuristic(base: Record<string, any>, incoming: Record<string, any>) {
  const baseTs = entityVersionMs(base);
  const incomingTs = entityVersionMs(incoming);
  const preferIncoming = incomingTs >= baseTs;
  const merged = preferIncoming ? { ...base, ...incoming } : { ...incoming, ...base };

  // Preserve/merge nested label arrays (critical for despacho flow).
  if (Array.isArray(base.labels) || Array.isArray(incoming.labels)) {
    const b = Array.isArray(base.labels) ? base.labels : [];
    const i = Array.isArray(incoming.labels) ? incoming.labels : [];
    const byId = new Map<string, any>();
    const upsert = (item: any) => {
      const id = String(item?.id ?? '').trim();
      if (!id) return;
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, item);
        return;
      }
      const prevTs = entityVersionMs(prev);
      const nextTs = entityVersionMs(item);
      byId.set(id, nextTs >= prevTs ? { ...prev, ...item } : { ...item, ...prev });
    };
    b.forEach(upsert);
    i.forEach(upsert);
    merged.labels = Array.from(byId.values());
  }

  // Keep detached label tombstones so a stale merge cannot reattach labels
  // that were manually removed from a despacho.
  const baseDetachedLabelIds = Array.isArray(base.detachedLabelIds)
    ? base.detachedLabelIds.map((item: unknown) => String(item).trim()).filter(Boolean)
    : [];
  const incomingDetachedLabelIds = Array.isArray(incoming.detachedLabelIds)
    ? incoming.detachedLabelIds.map((item: unknown) => String(item).trim()).filter(Boolean)
    : [];
  if (baseDetachedLabelIds.length > 0 || incomingDetachedLabelIds.length > 0) {
    merged.detachedLabelIds = Array.from(new Set([...baseDetachedLabelIds, ...incomingDetachedLabelIds]));
  }

  // Preserve requiredPackages by its own field-level timestamp to avoid
  // stale cross-client overwrites (e.g. bultos bouncing back to 0).
  const baseRequiredTs = parseTimestampMs(base.requiredPackagesUpdatedAt);
  const incomingRequiredTs = parseTimestampMs(incoming.requiredPackagesUpdatedAt);
  if (baseRequiredTs > 0 || incomingRequiredTs > 0) {
    const keepIncomingRequired = incomingRequiredTs >= baseRequiredTs;
    if (keepIncomingRequired) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'requiredPackages')) {
        merged.requiredPackages = incoming.requiredPackages;
      }
      if (Object.prototype.hasOwnProperty.call(incoming, 'requiredPackagesUpdatedAt')) {
        merged.requiredPackagesUpdatedAt = incoming.requiredPackagesUpdatedAt;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'requiredPackages')) {
        merged.requiredPackages = base.requiredPackages;
      }
      if (Object.prototype.hasOwnProperty.call(base, 'requiredPackagesUpdatedAt')) {
        merged.requiredPackagesUpdatedAt = base.requiredPackagesUpdatedAt;
      }
    }
  }

  // Shipping details share the same field-level timestamp so package count,
  // weight and the manual review checkbox move together across open clients.
  const baseShippingTs = parseTimestampMs(base.shippingDetailsUpdatedAt);
  const incomingShippingTs = parseTimestampMs(incoming.shippingDetailsUpdatedAt);
  if (baseShippingTs > 0 || incomingShippingTs > 0) {
    const keepIncomingShipping = incomingShippingTs >= baseShippingTs;
    const source = keepIncomingShipping ? incoming : base;
    const shippingFields = [
      'shippingWeightKg',
      'dispatchManualConfirmed',
      'dispatchManualConfirmedAt',
      'dispatchManualConfirmedBy',
      'shippingDetailsUpdatedAt',
    ];
    shippingFields.forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(source, field)) {
        merged[field] = source[field];
      }
    });
  }

  // Detached labels should stay detached until someone explicitly reattaches
  // them. This prevents a stale sync from resurrecting labels that were
  // manually removed from a despacho and sent back to pending state.
  const baseDetachedTs = parseTimestampMs(base.detachedAt);
  const incomingDetachedTs = parseTimestampMs(incoming.detachedAt);
  if (baseDetachedTs > 0 || incomingDetachedTs > 0) {
    const keepIncomingDetached = incomingDetachedTs >= baseDetachedTs;
    if (keepIncomingDetached) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'detachedAt')) {
        merged.detachedAt = incoming.detachedAt;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'detachedAt')) {
        merged.detachedAt = base.detachedAt;
      }
    }
  }

  // Archived entries should stay archived until explicitly restored.
  const baseArchivedTs = parseTimestampMs(base.archivedAt);
  const incomingArchivedTs = parseTimestampMs(incoming.archivedAt);
  if (baseArchivedTs > 0 || incomingArchivedTs > 0) {
    const keepIncomingArchived = incomingArchivedTs >= baseArchivedTs;
    if (keepIncomingArchived) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'archivedAt')) {
        merged.archivedAt = incoming.archivedAt;
      }
      if (Object.prototype.hasOwnProperty.call(incoming, 'archivedBy')) {
        merged.archivedBy = incoming.archivedBy;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'archivedAt')) {
        merged.archivedAt = base.archivedAt;
      }
      if (Object.prototype.hasOwnProperty.call(base, 'archivedBy')) {
        merged.archivedBy = base.archivedBy;
      }
    }
  }

  const baseRestoredTs = parseTimestampMs(base.restoredAt);
  const incomingRestoredTs = parseTimestampMs(incoming.restoredAt);
  if (baseRestoredTs > 0 || incomingRestoredTs > 0) {
    const keepIncomingRestored = incomingRestoredTs >= baseRestoredTs;
    if (keepIncomingRestored) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'restoredAt')) {
        merged.restoredAt = incoming.restoredAt;
      }
      if (Object.prototype.hasOwnProperty.call(incoming, 'restoredBy')) {
        merged.restoredBy = incoming.restoredBy;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'restoredAt')) {
        merged.restoredAt = base.restoredAt;
      }
      if (Object.prototype.hasOwnProperty.call(base, 'restoredBy')) {
        merged.restoredBy = base.restoredBy;
      }
    }
  }

  // Deleted entities should stay deleted until explicitly restored.
  // This avoids resurrecting rows that another client already removed.
  const baseDeletedTs = parseTimestampMs(base.deletedAt);
  const incomingDeletedTs = parseTimestampMs(incoming.deletedAt);
  if (baseDeletedTs > 0 || incomingDeletedTs > 0) {
    const keepIncomingDeleted = incomingDeletedTs >= baseDeletedTs;
    if (keepIncomingDeleted) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'deletedAt')) {
        merged.deletedAt = incoming.deletedAt;
      }
      if (Object.prototype.hasOwnProperty.call(incoming, 'deletedBy')) {
        merged.deletedBy = incoming.deletedBy;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'deletedAt')) {
        merged.deletedAt = base.deletedAt;
      }
      if (Object.prototype.hasOwnProperty.call(base, 'deletedBy')) {
        merged.deletedBy = base.deletedBy;
      }
    }
  }

  // Tombstone-like behavior for cancelled entities:
  // once cancelledAt exists on any side, keep it and force CANCELADO status
  // so stale clients cannot resurrect deleted/cancelled records.
  const baseCancelledTs = parseTimestampMs(base.cancelledAt);
  const incomingCancelledTs = parseTimestampMs(incoming.cancelledAt);
  if (baseCancelledTs > 0 || incomingCancelledTs > 0) {
    const keepIncomingCancelled = incomingCancelledTs >= baseCancelledTs;
    if (keepIncomingCancelled) {
      if (Object.prototype.hasOwnProperty.call(incoming, 'cancelledAt')) {
        merged.cancelledAt = incoming.cancelledAt;
      }
    } else {
      if (Object.prototype.hasOwnProperty.call(base, 'cancelledAt')) {
        merged.cancelledAt = base.cancelledAt;
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(base, 'status') ||
      Object.prototype.hasOwnProperty.call(incoming, 'status') ||
      Object.prototype.hasOwnProperty.call(merged, 'status')
    ) {
      merged.status = 'CANCELADO';
    }
  }

  return merged;
}

function defaultMergeRemoteLocal(remote: any, local: any) {
  if (Array.isArray(remote) && Array.isArray(local)) {
    const remoteIdObjects = remote.every((item) => isPlainObject(item) && String((item as any).id ?? '').trim().length > 0);
    const localIdObjects = local.every((item) => isPlainObject(item) && String((item as any).id ?? '').trim().length > 0);
    if (remoteIdObjects && localIdObjects) {
      const byId = new Map<string, any>();
      const order: string[] = [];

      for (const item of remote) {
        const id = String((item as any).id).trim();
        if (!id) continue;
        byId.set(id, item);
        order.push(id);
      }
      for (const item of local) {
        const id = String((item as any).id).trim();
        if (!id) continue;
        const prev = byId.get(id);
        if (!prev) {
          byId.set(id, item);
          if (!order.includes(id)) order.push(id);
          continue;
        }
        byId.set(id, mergeEntitiesByHeuristic(prev, item));
      }

      // Keep local-first ordering (what user just edited), then remaining remote.
      const localOrder = local
        .map((item) => String((item as any).id).trim())
        .filter((id) => id.length > 0);
      const finalOrder = Array.from(new Set([...localOrder, ...order]));
      return finalOrder.map((id) => byId.get(id)).filter(Boolean);
    }
  }

  if (isPlainObject(remote) && isPlainObject(local)) {
    return mergeEntitiesByHeuristic(remote, local);
  }

  return local;
}

export async function saveSharedJsonStateNow<T>(
  key: string,
  next: T,
  options: Pick<Options, 'userId' | 'mergeBeforePersist' | 'mergeStrategy' | 'protectFromEmptyOverwrite' | 'preferRemoteSnapshot'> = {},
): Promise<T> {
  const {
    userId,
    mergeBeforePersist = false,
    mergeStrategy,
    protectFromEmptyOverwrite = false,
    preferRemoteSnapshot = false,
  } = options;
  let payloadToStore = next;

  if (mergeBeforePersist) {
    try {
      const { data, error } = await withTimeout<{ data: any; error: any }>(
        supabase
          .from('shared_json_state')
          .select('payload')
          .eq('key', key)
          .maybeSingle(),
        12000,
        `shared_json_state direct merge-read ${key}`,
      );
      if (!error && data && Object.prototype.hasOwnProperty.call(data, 'payload')) {
        payloadToStore = (mergeStrategy
          ? mergeStrategy(data.payload as T, next)
          : defaultMergeRemoteLocal(data.payload as T, next)) as T;
      }
    } catch {
      payloadToStore = next;
    }
  }

  const { error } = await withTimeout<{ error: any }>(
    supabase
      .from('shared_json_state')
      .upsert(
        {
          key,
          payload: payloadToStore as any,
          updated_by: userId || null,
        },
        { onConflict: 'key' },
      ),
    15000,
    `shared_json_state direct upsert ${key}`,
  );
  if (error) throw error;

  if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(payloadToStore)) {
    safeWriteLocal(`shared_json_state_cache:${key}`, payloadToStore);
    const backupKey = `shared_json_state_backup_non_empty:${key}`;
    safeWriteLocal(backupKey, payloadToStore);
    try {
      const { error: backupError } = await withTimeout<{ error: any }>(
        supabase
          .from('shared_json_state')
          .upsert(
            {
              key: backupKey,
              payload: payloadToStore as any,
              updated_by: userId || null,
            },
            { onConflict: 'key' },
          ),
        15000,
        `shared_json_state direct backup upsert ${backupKey}`,
      );
      if (backupError) {
        console.error(`[shared_json_state] direct backup upsert failed for key ${backupKey}:`, backupError);
      }
    } catch (error) {
      console.error(`[shared_json_state] direct backup upsert failed for key ${backupKey}:`, error);
    }
  }

  return payloadToStore;
}

export function useSharedJsonState<T>(
  key: string,
  fallbackValue: T,
  options: Options = {},
): [T, React.Dispatch<React.SetStateAction<T>>, boolean, SharedJsonPersistence] {
  const {
    userId,
    onConfirmedSnapshot,
    isCompleteSnapshot,
    optimisticConcurrency = false,
    initializeIfMissing = true,
    pollIntervalMs = DEFAULT_SHARED_JSON_POLL_MS,
    protectFromEmptyOverwrite = false,
    preferRemoteSnapshot = false,
    mergeBeforePersist = false,
    mergeStrategy,
    // Only merge on read for versioned or explicitly collaborative documents.
    // Generic merge strategies may prefer a stale local copy, even the initial seed.
    mergeIncomingWithLocal = optimisticConcurrency,
    enableHistory = false,
    historyByReportDate = false,
    separateHistoryRows = false,
    maxHistoryEntries = DEFAULT_SHARED_JSON_HISTORY_LIMIT,
    isUsefulPayload,
  } = options;
  const [value, setValue] = useState<T>(fallbackValue);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SharedJsonPersistence['status']>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [localDraftSaved, setLocalDraftSaved] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const confirmedRef = useRef<{ key: string; value: T; revision?: string }>();
  const confirmSnapshot = useCallback((value: T, revision?: string) => {
    if (!onConfirmedSnapshot) return true;
    const previous = confirmedRef.current;
    if (previous?.key === key && previous.revision &&
        (!revision || revisionNumber(previous.revision) > revisionNumber(revision))) return false;
    confirmedRef.current = { key, value, revision };
    onConfirmedSnapshot(value, revision);
    return true;
  }, [key, onConfirmedSnapshot]);
  const refreshRef = useRef<() => void>(() => {});
  const recoveryQueueRef = useRef<Promise<void>>(Promise.resolve());
  const recoveryVersionRef = useRef(0);
  const saveErrorRef = useRef<string | null>(null);
  const pendingCacheKey = `shared_json_state_pending:${key}`;
  const editorIdRef = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  const valueRef = useRef<T>(fallbackValue);
  const fallbackRef = useRef<T>(fallbackValue);
  const mergeStrategyRef = useRef<typeof mergeStrategy>(mergeStrategy);
  const isUsefulPayloadRef = useRef<typeof isUsefulPayload>(isUsefulPayload);
  const keyRef = useRef(key);
  const localCacheKeyRef = useRef(`shared_json_state_cache:${key}`);
  const backupKeyRef = useRef(`shared_json_state_backup_non_empty:${key}`);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const writeVersionRef = useRef(0);
  const lastPersistedVersionRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const retryVersionRef = useRef(0);
  const lastRefreshAtRef = useRef(0);

  useEffect(() => {
    fallbackRef.current = fallbackValue;
  }, [fallbackValue]);

  useEffect(() => {
    mergeStrategyRef.current = mergeStrategy;
  }, [mergeStrategy]);

  useEffect(() => {
    isUsefulPayloadRef.current = isUsefulPayload;
  }, [isUsefulPayload]);

  const persist = useCallback(
    async (next: T): Promise<T> => {
      let payloadToStore = next;
      let previousRemotePayload: T | undefined;
      let previousRevision: string | undefined;
      let storedRevision: string | undefined;
      if (optimisticConcurrency) {
        const result = await withTimeout(
          persistSharedJsonWithCas(supabase, key, next, (remote, local) => {
            if (isCompleteSnapshot && !isCompleteSnapshot(remote)) throw new Error('Lectura incompleta. Reintenta el guardado.');
            return (mergeStrategyRef.current || defaultMergeRemoteLocal)(remote, local);
          }, userId),
          60000,
          `shared_json_state guarded save ${key}`,
        );
        payloadToStore = result.stored;
        previousRemotePayload = result.previous;
        previousRevision = result.previousRevision;
        storedRevision = result.revision;
        confirmSnapshot(result.stored, result.revision);
      } else if (mergeBeforePersist) {
        try {
          const { data, error } = await withTimeout<{ data: any; error: any }>(
            supabase
              .from('shared_json_state')
              .select('payload')
              .eq('key', key)
              .maybeSingle(),
            12000,
            `shared_json_state merge-read ${key}`,
          );
          if (!error && data && Object.prototype.hasOwnProperty.call(data, 'payload')) {
            const remotePayload = data.payload as T;
            previousRemotePayload = remotePayload;
            const customMerge = mergeStrategyRef.current;
            payloadToStore = (customMerge
              ? customMerge(remotePayload, next)
              : defaultMergeRemoteLocal(remotePayload, next)) as T;
          }
        } catch {
          // fallback to local payload
          payloadToStore = next;
        }
      }

      const persistRecoveryCopies = async () => {
        const persistHistory = async (payload: T | undefined, source: SharedJsonHistorySnapshot['source'], historyKey = sharedJsonHistoryKeyFor(key)) => {
          if (!enableHistory || payload === undefined || isEffectivelyEmpty(payload)) return;
          const isUseful = isUsefulPayloadRef.current;
          if (isUseful && !isUseful(payload)) return;
          try {
            const snapshot: SharedJsonHistorySnapshot = {
              id: `${Date.now()}-${source}-${Math.random().toString(36).slice(2)}`,
              savedAt: new Date().toISOString(),
              source,
              updatedBy: userId || null,
              payload,
            };
            if (separateHistoryRows) {
              const revision = source === 'after_save' ? storedRevision : previousRevision;
              if (revision) {
                snapshot.id = revision;
                if (!Number.isNaN(Date.parse(revision))) snapshot.savedAt = new Date(revision).toISOString();
              }
              const controller = new AbortController();
              const timeout = window.setTimeout(() => controller.abort(), 12000);
              try {
                await saveHistorySlot(supabase, key, snapshot, maxHistoryEntries, controller.signal);
              } finally {
                window.clearTimeout(timeout);
              }
              return;
            }
            const mergeHistory = (remote: any) => {
              const existing = Array.isArray(remote?.snapshots) ? remote.snapshots : [];
              const seenPayloads = new Set<string>();
              const snapshots = [snapshot, ...existing]
              .filter((item) => {
                const signature = historyPayloadSignature(item.payload);
                if (seenPayloads.has(signature)) return false;
                seenPayloads.add(signature);
                return true;
              })
              .slice(0, Math.max(1, maxHistoryEntries));
              return { snapshots };
            };
            if (optimisticConcurrency) {
              await withTimeout(persistSharedJsonWithCas(
                supabase, historyKey, { snapshots: [snapshot] }, mergeHistory, userId,
              ), 30000, `shared_json_state guarded history ${key}`);
              return;
            }
            const { data, error: readError } = await withTimeout<{ data: any; error: any }>(
              supabase.from('shared_json_state').select('payload').eq('key', historyKey).maybeSingle(),
              12000, `shared_json_state history-read ${key}`,
            );
            if (readError) throw readError;
            const { snapshots } = mergeHistory(data?.payload);
            const { error } = await withTimeout<{ error: any }>(
              supabase
                .from('shared_json_state')
                .upsert(
                  {
                    key: historyKey,
                    payload: { snapshots },
                    updated_by: userId || null,
                  },
                  { onConflict: 'key' },
                ),
              15000,
              `shared_json_state history-upsert ${key}`,
            );
            if (error) {
              console.error(`[shared_json_state] history upsert failed for key ${key}:`, error);
            }
          } catch (error) {
            console.error(`[shared_json_state] history failed for key ${key}:`, error);
          }
        };

        // A daily edit used to read and rewrite up to 40 copies of every day,
        // twice. Keep both versions of only the days affected by this save.
        if (enableHistory && historyByReportDate) {
          type Day = { dateKey: string; id: string; updatedAt?: string; _fieldVersions?: Record<string, string> };
          const byDate = (state: T | undefined) => new Map<string, Day>(
            ((state as { reports?: Day[] })?.reports || []).map(day => [day.dateKey, day]),
          );
          const before = byDate(previousRemotePayload);
          const after = byDate(payloadToStore);
          for (const date of new Set([...before.keys(), ...after.keys()])) {
            const oldDay = before.get(date);
            const newDay = after.get(date);
            if (oldDay && newDay && oldDay.id === newDay.id && oldDay.updatedAt === newDay.updatedAt
              && stableStringify(oldDay._fieldVersions || {}) === stableStringify(newDay._fieldVersions || {})) continue;
            const historyKey = sharedJsonHistoryKeyFor(`${key}:${date}`);
            if (oldDay) await persistHistory({ reports: [oldDay] } as T, 'before_remote', historyKey);
            if (newDay) await persistHistory({ reports: [newDay] } as T, 'after_save', historyKey);
          }
        } else if (previousRemotePayload !== undefined) {
          await persistHistory(previousRemotePayload, 'before_remote');
        }

        if (!optimisticConcurrency) {
          const { error } = await withTimeout<{ error: any }>(
            supabase
              .from('shared_json_state')
              .upsert(
                {
                  key,
                  payload: payloadToStore as any,
                  updated_by: userId || null,
                },
                { onConflict: 'key' },
              ),
            15000,
            `shared_json_state upsert ${key}`,
          );
          if (error) {
            console.error(`[shared_json_state] upsert failed for key ${key}:`, error);
            throw error;
          }
        }

        if (!historyByReportDate) await persistHistory(payloadToStore, 'after_save');

        if (
          protectFromEmptyOverwrite &&
          (!preferRemoteSnapshot || !!onConfirmedSnapshot) &&
          !isEffectivelyEmpty(payloadToStore) &&
          (!isUsefulPayloadRef.current || isUsefulPayloadRef.current(payloadToStore))
        ) {
          const backupKey = backupKeyRef.current;
          const { error: backupError } = await withTimeout<{ error: any }>(
            supabase
              .from('shared_json_state')
              .upsert(
                {
                  key: backupKey,
                  payload: payloadToStore as any,
                  updated_by: userId || null,
                },
                { onConflict: 'key' },
              ),
            15000,
            `shared_json_state backup upsert ${backupKey}`,
          );
          if (backupError) {
            console.error(`[shared_json_state] backup upsert failed for key ${backupKey}:`, backupError);
          } else {
            if (!optimisticConcurrency) safeWriteLocal(localCacheKeyRef.current, payloadToStore);
          }
        }
      };
      if (optimisticConcurrency) {
        // A slow history/backup request must not block the next edited cell.
        const recoveryVersion = ++recoveryVersionRef.current;
        recoveryQueueRef.current = trackSharedJsonWrite(recoveryQueueRef.current
          .catch(() => {})
          .then(async () => {
            if (recoveryVersion !== recoveryVersionRef.current) return;
            await persistRecoveryCopies();
          })
          .catch((error) => console.error(`[shared_json_state] recovery copy failed for ${key}:`, error)));
      } else {
        await persistRecoveryCopies();
      }
      return payloadToStore;
    },
    [
      confirmSnapshot, onConfirmedSnapshot, isCompleteSnapshot, separateHistoryRows,
      enableHistory,
      historyByReportDate,
      optimisticConcurrency,
      key,
      maxHistoryEntries,
      mergeBeforePersist,
      preferRemoteSnapshot,
      protectFromEmptyOverwrite,
      userId,
    ],
  );

  useEffect(() => {
    let active = true;
    let hasWarmCache = false;
    keyRef.current = key;
    localCacheKeyRef.current = `shared_json_state_cache:${key}`;
    backupKeyRef.current = `shared_json_state_backup_non_empty:${key}`;

    if (protectFromEmptyOverwrite && !preferRemoteSnapshot) {
      const cached = safeReadLocal<T>(localCacheKeyRef.current);
      if (cached !== undefined && !isEffectivelyEmpty(cached)) {
        setValue(cached);
        valueRef.current = cached;
        hasWarmCache = true;
        setLoading(false);
      }
    }

    let loadedRevision: string | undefined;
    let loadInFlight = false;
    let queuedSilentRefresh = false;

    const acceptIncoming = (incomingRaw: T, revision?: string) => {
      if (!confirmSnapshot(incomingRaw, revision)) return;
      loadedRevision = revision;
      const hasPendingLocalWrites = writeVersionRef.current > lastPersistedVersionRef.current;
      const shouldMergeIncoming = mergeIncomingWithLocal || hasPendingLocalWrites;
      const incoming = shouldMergeIncoming
        ? ((mergeStrategyRef.current
            ? mergeStrategyRef.current(incomingRaw, valueRef.current)
            : defaultMergeRemoteLocal(incomingRaw, valueRef.current)) as T)
        : incomingRaw;

      setValue(incoming);
      valueRef.current = incoming;
      if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(incoming)) {
        safeWriteLocal(localCacheKeyRef.current, incoming);
      }
    };
    const runLoad = async (silent = false) => {
      const startVersion = writeVersionRef.current;
      const startedPending = startVersion > lastPersistedVersionRef.current;
      if (!silent && !hasWarmCache) setLoading(true);
      let data: any;
      let error: any;
      try {
        const result = await withTimeout<{ data: any; error: any }>(
          supabase
            .from('shared_json_state')
            .select('payload,updated_by,updated_at')
            .eq('key', key)
            .maybeSingle(),
          20000,
          `shared_json_state load ${key}`,
        );
        data = result.data;
        error = result.error;
      } catch (err) {
        console.error(`[shared_json_state] load timeout/failure for key ${key}:`, err);
        if (active) {
          if (onConfirmedSnapshot) loadedRevision = undefined;
          setSyncError('No se pudieron cargar los últimos cambios del equipo.');
          setLoading(false);
        }
        return;
      }

      if (!active) return;

      if (error) {
        if (onConfirmedSnapshot) loadedRevision = undefined;
        console.error(`[shared_json_state] load failed for key ${key}:`, error);
        setSyncError('No se pudieron cargar los últimos cambios del equipo.');
        // Mantener último estado válido para evitar "parpadeos" (vacío -> vuelve),
        // especialmente cuando hay timeouts/transitorios de red.
        setLoading(false);
        return;
      }

      setSyncError(null);
      const pending = writeVersionRef.current > lastPersistedVersionRef.current;
      if (startVersion !== writeVersionRef.current || (startedPending && !pending) || (pending && !optimisticConcurrency)) {
        // A read that predates a save must not undo the newer local version.
        if (!pending) queuedSilentRefresh = true;
        if (!silent) setLoading(false);
        return;
      }
      if (silent && loadedRevision && loadedRevision === data?.updated_at) return;
      const hasPayload = data && Object.prototype.hasOwnProperty.call(data, 'payload');
      if (hasPayload && data?.payload !== undefined) {
        const incomingRaw = ((data.payload as T) ?? fallbackRef.current);
        if (isCompleteSnapshot && (!isCompleteSnapshot(data.payload) ||
            (isEffectivelyEmpty(incomingRaw) && confirmedRef.current?.key === key &&
              !isEffectivelyEmpty(confirmedRef.current.value)))) {
          setSyncError('La información recibida está incompleta. Se conserva la última versión confirmada.');
          setLoading(false);
          return;
        }
        if (protectFromEmptyOverwrite && isEffectivelyEmpty(incomingRaw)) {
          // Evitar vaciar estado útil por lecturas inconsistentes/transitorias.
          if (!preferRemoteSnapshot && !isEffectivelyEmpty(valueRef.current)) {
            if (active && !silent) setLoading(false);
            return;
          }

          if (!preferRemoteSnapshot) {
            const cached = safeReadLocal<T>(localCacheKeyRef.current);
            if (cached !== undefined && !isEffectivelyEmpty(cached)) {
              setValue(cached);
              valueRef.current = cached;
              if (!silent) await persist(cached);
              if (active && !silent) setLoading(false);
              return;
            }
          }

          // Intento de recuperación multi-dispositivo desde backup no vacío.
          if (!preferRemoteSnapshot) {
            const backupKey = backupKeyRef.current;
            const { data: backupData, error: backupError } = await supabase
              .from('shared_json_state')
              .select('payload')
              .eq('key', backupKey)
              .maybeSingle();
            if (!backupError) {
              const backupPayload = (backupData?.payload as T | undefined);
              if (backupPayload !== undefined && !isEffectivelyEmpty(backupPayload)) {
                setValue(backupPayload);
                valueRef.current = backupPayload;
                safeWriteLocal(localCacheKeyRef.current, backupPayload);
                if (!silent) await persist(backupPayload);
                if (active && !silent) setLoading(false);
                return;
              }
            }
          }
        }
        acceptIncoming(incomingRaw, data.updated_at);
      } else if (onConfirmedSnapshot) {
        if (confirmedRef.current?.key === key && confirmedRef.current.revision) {
          setSyncError('No se pudo verificar el documento del equipo.');
        } else {
          acceptIncoming(fallbackRef.current);
        }
      } else {
        // En refrescos silenciosos, no pisar estado local con fallback para evitar
        // vaciar temporalmente la UI si hay lecturas inconsistentes.
        if (protectFromEmptyOverwrite) {
          if (!preferRemoteSnapshot && !isEffectivelyEmpty(valueRef.current)) {
            if (active && !silent) setLoading(false);
            return;
          }
          if (!preferRemoteSnapshot) {
            const cached = safeReadLocal<T>(localCacheKeyRef.current);
            if (cached !== undefined && !isEffectivelyEmpty(cached)) {
              setValue(cached);
              valueRef.current = cached;
              if (!silent) await persist(cached);
              if (active && !silent) setLoading(false);
              return;
            }
          }
        }
        if (!silent) {
          setValue(fallbackRef.current);
          valueRef.current = fallbackRef.current;
        }
        if (initializeIfMissing && !silent && !protectFromEmptyOverwrite) {
          await persist(fallbackRef.current);
        }
      }

      if (active && !silent) setLoading(false);
    };

    const load = async (silent = false, force = false) => {
      if (loadInFlight) {
        queuedSilentRefresh = true;
        return;
      }
      const now = Date.now();
      const refreshGap = optimisticConcurrency && pollIntervalMs > 0
        ? Math.min(MIN_SHARED_JSON_REFRESH_GAP_MS, pollIntervalMs)
        : MIN_SHARED_JSON_REFRESH_GAP_MS;
      if (silent && !force && now - lastRefreshAtRef.current < refreshGap) return;
      lastRefreshAtRef.current = now;
      loadInFlight = true;
      try {
        await runLoad(silent);
      } finally {
        loadInFlight = false;
        if (active && queuedSilentRefresh) {
          queuedSilentRefresh = false;
          void load(true, true);
        }
      }
    };
    refreshRef.current = () => { void load(true, true); };

    void load();

    const refresh = () => {
      void load(true, optimisticConcurrency);
    };

    const intervalId = pollIntervalMs > 0
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible') refresh();
        }, pollIntervalMs)
      : null;
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') void load(true, true);
    };
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    if (onConfirmedSnapshot) window.addEventListener('online', onVisibilityOrFocus);
    const unsubscribe = watchSharedJson(key, (revision, payload) => {
      if (!active || (revision && revision === loadedRevision)) return;
      // Versioned documents can safely merge an entire realtime event even
      // during an HTTP outage. Other documents need the authoritative read.
      if (optimisticConcurrency && (mergeIncomingWithLocal || onConfirmedSnapshot) && mergeStrategyRef.current
          && (!isCompleteSnapshot || isCompleteSnapshot(payload))
          && revision && payload && typeof payload === 'object'
          && (!protectFromEmptyOverwrite || !isEffectivelyEmpty(payload))) {
        acceptIncoming(payload as T, revision);
        setSyncError(null);
        setLoading(false);
        return;
      }
      void load(true, true);
    });

    return () => {
      active = false;
      if (intervalId != null) window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('online', onVisibilityOrFocus);
      if (retryTimerRef.current != null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      unsubscribe();
    };
  }, [key, confirmSnapshot, isCompleteSnapshot, onConfirmedSnapshot, initializeIfMissing, mergeIncomingWithLocal, persist, pollIntervalMs, protectFromEmptyOverwrite, optimisticConcurrency, preferRemoteSnapshot]);

  const setSharedValue = useCallback<React.Dispatch<React.SetStateAction<T>>>(
    (updater) => {
      const prev = valueRef.current;
      const previous = prev;
      const candidate =
        typeof updater === 'function'
          ? (updater as (prevState: T) => T)(prev)
          : updater;
      // Functional no-ops must not write or trigger realtime feedback loops.
      // Explicit snapshots still persist, including retries of failed saves.
      if (typeof updater === 'function' && Object.is(candidate, prev)) return;
      const drafts = optimisticConcurrency ? readSharedJsonDrafts<T>(browserDraftStorage(), key) : [];
      const merge = (remote: T, local: T): T => (mergeStrategyRef.current || defaultMergeRemoteLocal)(remote, local);
      let next = drafts.reduce((value, draft) => merge(draft.payload, value), candidate);
      const legacyDraft = optimisticConcurrency && safeReadLocal<boolean>(pendingCacheKey)
        ? safeReadLocal<T>(localCacheKeyRef.current) : undefined;
      if (legacyDraft !== undefined) next = merge(legacyDraft, next);
      valueRef.current = next;
      setValue(next);
      setSaveStatus('saving');
      setSaveError(null);
      saveErrorRef.current = null;
      const writeVersion = ++writeVersionRef.current;
      const ownDraft = optimisticConcurrency
        ? writeSharedJsonDraft(browserDraftStorage(), key, editorIdRef.current, writeVersion, next) : undefined;
      const acknowledgedDrafts = ownDraft ? [...drafts, ownDraft] : drafts;
      // Pending drafts are independent of whether the normal read cache is enabled.
      if (optimisticConcurrency) setLocalDraftSaved(!!ownDraft);
      // Migrate the older single-cache pending flag only after the draft is durable.
      if (ownDraft && legacyDraft !== undefined) safeWriteLocal(pendingCacheKey, false);
      if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(next)) {
        const cached = safeWriteLocal(localCacheKeyRef.current, next);
        if (!optimisticConcurrency) setLocalDraftSaved(cached);
      }
      retryVersionRef.current = writeVersion;
      retryAttemptRef.current = 0;
      if (retryTimerRef.current != null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      persistQueueRef.current = trackSharedJsonWrite(
        persistQueueRef.current
          .catch(() => {
            // keep queue alive after prior failures
          })
          .then(async () => {
            if (optimisticConcurrency && writeVersionRef.current !== writeVersion) return;
            if (optimisticConcurrency) {
              // Keep drafts durable immediately; coalesce rapid typing into one request.
              await new Promise((resolve) => window.setTimeout(resolve, 350));
              if (writeVersionRef.current !== writeVersion) return;
            }
            const stored = await persist(next);
            if (optimisticConcurrency) acknowledgeSharedJsonDrafts(browserDraftStorage(), acknowledgedDrafts);
            retryAttemptRef.current = 0;
            lastPersistedVersionRef.current = Math.max(lastPersistedVersionRef.current, writeVersion);
            if (writeVersionRef.current !== writeVersion) return;
            setSaveStatus('saved');
            setSaveError(null);
            saveErrorRef.current = null;
            // Realtime/focus reads may have delivered newer remote edits while
            // this save was creating its history and backup. Never roll them back.
            if (!optimisticConcurrency && stored === next) return;
            const reconciled = confirmedRef.current?.key === key ? confirmedRef.current.value
              : optimisticConcurrency ? merge(stored, valueRef.current) : stored;
            if (reconciled === valueRef.current) return;
            valueRef.current = reconciled;
            setValue(reconciled);
            if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(reconciled)) {
              safeWriteLocal(localCacheKeyRef.current, reconciled);
            }
          })
          .catch((error) => {
            console.error(`[shared_json_state] persist failed for key ${key}:`, error);
            if (optimisticConcurrency) {
              if (writeVersionRef.current !== writeVersion) return;
              const message = String(error?.message || 'No se pudo confirmar el guardado.');
              saveErrorRef.current = message;
              setSaveError(message);
              setSaveStatus('error');
              return; // Keep the durable local draft; never roll it back silently.
            }
            if (isTransientPersistError(error)) {
              // Keep optimistic state to avoid "bouncing/disappearing" UI during temporary DB/network issues.
              retryVersionRef.current = writeVersionRef.current;
              const runRetry = () => {
                const retryVersion = retryVersionRef.current;
                const snapshot = valueRef.current;
                retryAttemptRef.current += 1;
                const attempt = retryAttemptRef.current;
                persistQueueRef.current = trackSharedJsonWrite(
                  persistQueueRef.current
                    .catch(() => {
                      // keep queue alive after prior failures
                    })
                    .then(async () => {
                      if (writeVersionRef.current !== retryVersion) {
                        retryAttemptRef.current = 0;
                        return;
                      }
                      const stored = await persist(snapshot);
                      retryAttemptRef.current = 0;
                      lastPersistedVersionRef.current = Math.max(lastPersistedVersionRef.current, retryVersion);
                      if (writeVersionRef.current !== retryVersion) return;
                      if (stored === snapshot) return;
                      valueRef.current = stored;
                      setValue(stored);
                      if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(stored)) {
                        safeWriteLocal(localCacheKeyRef.current, stored);
                      }
                    })
                    .catch((retryError) => {
                      console.error(`[shared_json_state] retry persist failed for key ${key}:`, retryError);
                      if (writeVersionRef.current !== retryVersion) {
                        retryAttemptRef.current = 0;
                        return;
                      }
                      if (attempt >= 5) {
                        retryAttemptRef.current = 0;
                        return;
                      }
                      const backoffMs = Math.min(9000, 1200 * 2 ** (attempt - 1));
                      retryTimerRef.current = window.setTimeout(() => {
                        retryTimerRef.current = null;
                        runRetry();
                      }, backoffMs);
                    }),
                );
              };
              if (retryTimerRef.current == null) {
                retryTimerRef.current = window.setTimeout(() => {
                  retryTimerRef.current = null;
                  runRetry();
                }, 1200);
              }
              return;
            }
            if (writeVersionRef.current !== writeVersion) return;
            setValue((current) => {
              if (current !== next) return current;
              valueRef.current = previous;
              if (protectFromEmptyOverwrite && !preferRemoteSnapshot && !isEffectivelyEmpty(previous)) {
                safeWriteLocal(localCacheKeyRef.current, previous);
              }
              return previous;
            });
          }),
      );
    },
    [key, persist, protectFromEmptyOverwrite, preferRemoteSnapshot, optimisticConcurrency, pendingCacheKey],
  );

  // A failed save remains recoverable after reload or loss of connectivity.
  useEffect(() => {
    if (!optimisticConcurrency) return;
    const retryPending = () => {
      if (!saveErrorRef.current && writeVersionRef.current > lastPersistedVersionRef.current) return;
      if ((onConfirmedSnapshot && saveErrorRef.current) || readSharedJsonDrafts<T>(browserDraftStorage(), key).length || safeReadLocal<boolean>(pendingCacheKey)) {
        setSharedValue(valueRef.current);
      }
    };
    retryPending();
    const retryInterval = window.setInterval(() => {
      if (saveErrorRef.current && navigator.onLine) retryPending();
    }, 5000);
    window.addEventListener('online', retryPending);
    window.addEventListener('focus', retryPending);
    return () => {
      window.clearInterval(retryInterval);
      window.removeEventListener('online', retryPending);
      window.removeEventListener('focus', retryPending);
    };
  }, [optimisticConcurrency, pendingCacheKey, setSharedValue, key, onConfirmedSnapshot]);

  const flush = useCallback(async () => {
    let queue: Promise<void>;
    do {
      queue = persistQueueRef.current;
      await queue;
    } while (queue !== persistQueueRef.current);
    if (saveErrorRef.current || writeVersionRef.current > lastPersistedVersionRef.current) {
      throw new Error(saveErrorRef.current || 'El guardado sigue pendiente.');
    }
  }, []);

  return [value, setSharedValue, loading, { status: saveStatus, error: saveError, localDraftSaved, syncError, refresh: () => refreshRef.current(), retry: () => setSharedValue(valueRef.current), flush }];
}
