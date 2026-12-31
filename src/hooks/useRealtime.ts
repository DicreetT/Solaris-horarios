import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { User } from '../types';

const queries = {
    todos: 'todos',
    notifications: 'notifications',
    shopping_items: 'shopping_items',
    absence_requests: 'absences',
    meeting_requests: 'meetings',
    training_requests: 'training',
    time_entries: 'timeData',
};

// One subscription per table in Layout. A table without a realtime publication
// should not prevent task replies and notifications from reaching the sidebar.
export function useRealtime(currentUser: User | null) {
    const queryClient = useQueryClient();
    const userId = currentUser?.id;
    useEffect(() => {
        if (!userId) return;
        const disconnected = new Set(Object.values(queries));
        const subscriptions = Object.entries(queries).map(([table, key]) => {
            const refresh = () => { void queryClient.invalidateQueries({ queryKey: [key] }); };
            const filter = table === 'notifications' ? 'user_id=eq.' + userId : undefined;
            let connectedOnce = false;
            return supabase.channel('app-updates:' + table + ':' + userId)
                .on('postgres_changes', { event: '*', schema: 'public', table, filter }, refresh)
                .subscribe(status => {
                    if (status === 'SUBSCRIBED') {
                        disconnected.delete(key);
                        if (connectedOnce) refresh();
                        connectedOnce = true;
                    } else {
                        disconnected.add(key);
                    }
                });
        });
        const interval = window.setInterval(() => {
            if (document.visibilityState === 'hidden' || !navigator.onLine || !disconnected.size) return;
            void queryClient.refetchQueries({
                type: 'active',
                predicate: query => disconnected.has(String(query.queryKey[0])) && query.state.fetchStatus === 'idle',
            }, { cancelRefetch: false });
        }, 8000);
        return () => {
            window.clearInterval(interval);
            subscriptions.forEach(channel => { void supabase.removeChannel(channel); });
        };
    }, [userId, queryClient]);
}
