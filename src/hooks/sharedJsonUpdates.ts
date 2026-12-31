import { supabase } from '../lib/supabase';

type Listener = (revision?: string) => void;
type Watch = {
  channel: ReturnType<typeof supabase.channel>;
  listeners: Set<Listener>;
};
const watches = new Map<string, Watch>();
let timer: number | undefined;
let checking = false;

// Realtime can omit large JSON values. Treat events as signals, never as the saved
// document. If an event is lost, check just the versions of the open documents.
async function checkVersions() {
  if (checking || document.visibilityState === 'hidden' || !navigator.onLine || !watches.size) return;
  checking = true;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10000);
  try {
    const { data, error } = await supabase.from('shared_json_state')
      .select('key,updated_at').in('key', [...watches.keys()]).abortSignal(controller.signal);
    if (!error && Array.isArray(data)) {
      for (const { key, updated_at } of data) {
        if (updated_at) watches.get(key)?.listeners.forEach(refresh => refresh(updated_at));
      }
    }
  } catch {
    // The next check retries. Never replace the screen with a failed read.
  } finally {
    window.clearTimeout(timeout);
    checking = false;
  }
}

export function watchSharedJson(key: string, refresh: Listener) {
  let watch = watches.get(key);
  if (!watch) {
    const listeners = new Set<Listener>();
    const channel = supabase.channel('shared-json:' + key)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'shared_json_state', filter: 'key=eq.' + key,
      }, () => listeners.forEach(listener => listener()))
      .subscribe();
    watch = { channel, listeners };
    watches.set(key, watch);
  }
  watch.listeners.add(refresh);
  if (timer === undefined) {
    timer = window.setInterval(checkVersions, 4000);
    window.addEventListener('online', checkVersions);
  }
  return () => {
    watch.listeners.delete(refresh);
    if (!watch.listeners.size) {
      watches.delete(key);
      void supabase.removeChannel(watch.channel);
    }
    if (!watches.size) {
      window.clearInterval(timer);
      timer = undefined;
      window.removeEventListener('online', checkVersions);
    }
  };
}
