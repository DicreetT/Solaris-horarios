// Compare-and-swap makes the merge/read/write cycle safe across browsers.
// An unsuccessful read must never fall back to overwriting the entire record.
export async function persistSharedJsonWithCas<T>(
  client: any,
  key: string,
  next: T,
  merge: (remote: T, local: T) => T,
  userId?: string,
): Promise<{ stored: T; previous: T | undefined; previousRevision?: string; revision?: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await client.from('shared_json_state').select('payload,updated_at').eq('key', key).maybeSingle();
    if (read.error) throw read.error;
    const previous = read.data?.payload as T | undefined;
    const stored = previous === undefined ? next : merge(previous, next);
    const row = { key, payload: stored, updated_by: userId || null };
    const write = read.data
      ? await client.from('shared_json_state').update(row).eq('key', key).eq('updated_at', read.data.updated_at).select('key,updated_at')
      : await client.from('shared_json_state').insert(row).select('key,updated_at');
    if (write.error && write.error.code !== '23505') throw write.error;
    if (!write.error && write.data?.length) return { stored, previous, previousRevision: read.data?.updated_at, revision: write.data[0].updated_at };
  }
  throw new Error('Otro usuario está guardando este control. Tus cambios siguen pendientes; vuelve a intentarlo.');
}
