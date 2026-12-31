// One snapshot per row. Only read the slot names and versions on save, never
// download and re-encode all previous snapshots to append a single revision.
export const historySlotPrefix = (key: string) => 'history-v2:' + key + ':';

type Snapshot = {
  id: string;
  savedAt: string;
  source: 'before_remote' | 'after_save';
  updatedBy: string | null;
  payload: unknown;
};

export async function saveHistorySlot(client: any, key: string, snapshot: Snapshot, capacity: number, signal: AbortSignal) {
  const prefix = historySlotPrefix(key);
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await client.from('shared_json_state')
      .select('key,updated_at,version:payload->>id').like('key', prefix + '%')
      .order('updated_at', { ascending: true }).abortSignal(signal);
    if (error) throw error;
    const rows = (data || []).filter((row: any) => row.key.startsWith(prefix));
    if (rows.some((row: any) => row.version === snapshot.id)) return;
    const oldest = rows.length >= capacity ? rows[0] : null;
    const used = new Set(rows.map((row: any) => row.key));
    let index = 0;
    while (used.has(prefix + index)) index++;
    const row = { key: oldest?.key || prefix + index, payload: snapshot, updated_by: snapshot.updatedBy };
    const table = client.from('shared_json_state');
    const write = oldest
      ? table.update(row).eq('key', oldest.key).eq('updated_at', oldest.updated_at)
      : table.insert(row);
    const result = await write.select('key').abortSignal(signal);
    if (result.error && result.error.code !== '23505') throw result.error;
    if (result.data?.length) return;
  }
  throw new Error('No se pudo reservar una copia del historial.');
}
