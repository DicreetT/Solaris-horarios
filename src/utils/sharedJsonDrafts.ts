// Pending edits have their own entry per editor. A read or save in another tab
// must never replace them through the ordinary shared read cache.
export type SharedJsonDraft<T> = { key: string; raw: string; payload: T };
const prefix = (key: string) => `shared_json_state_draft:${encodeURIComponent(key)}:`;

export function readSharedJsonDrafts<T>(storage: Storage | undefined, key: string): SharedJsonDraft<T>[] {
  const drafts: SharedJsonDraft<T>[] = [];
  if (!storage) return drafts;
  for (let index = 0; index < storage.length; index++) {
    const entryKey = storage.key(index);
    if (!entryKey?.startsWith(prefix(key))) continue;
    try {
      const raw = storage.getItem(entryKey);
      const entry = JSON.parse(raw || 'null');
      if (entry && Object.prototype.hasOwnProperty.call(entry, 'payload')) drafts.push({ key: entryKey, raw, payload: entry.payload });
    } catch { /* Leave unreadable entries untouched. */ }
  }
  return drafts;
}

export function writeSharedJsonDraft<T>(storage: Storage | undefined, key: string, editorId: string, revision: number, payload: T): SharedJsonDraft<T> | undefined {
  try {
    if (!storage) return undefined;
    const editorPrefix = prefix(key) + editorId + ':';
    const entryKey = editorPrefix + revision;
    const raw = JSON.stringify({ revision, payload });
    // Immutable revision keys avoid a cross-tab get/remove race: an older
    // acknowledgment can never remove the key belonging to a newer edit.
    storage.setItem(entryKey, raw);
    const obsolete: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const previousKey = storage.key(index);
      if (previousKey?.startsWith(editorPrefix) && previousKey !== entryKey) obsolete.push(previousKey);
    }
    // The new revision contains the merged draft. Compact only after it is durable.
    for (const previousKey of obsolete) {
      try { storage.removeItem(previousKey); } catch { /* A duplicate is safe. */ }
    }
    return { key: entryKey, raw, payload };
  } catch { return undefined; }
}

export function acknowledgeSharedJsonDrafts(storage: Storage | undefined, drafts: SharedJsonDraft<unknown>[]) {
  if (!storage) return;
  for (const draft of drafts) {
    // A newer edit can arrive while the request is in flight, even in another tab.
    try {
      if (storage.getItem(draft.key) === draft.raw) storage.removeItem(draft.key);
    } catch { /* Keep the draft if storage becomes unavailable. */ }
  }
}

export function browserDraftStorage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}
