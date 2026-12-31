import { useCallback, useMemo } from 'react';
import { User } from '../types';
import { useSharedJsonState } from './useSharedJsonState';

type SeenMap = Record<string, string>;

export function useTaskCommentSeen(currentUser: User | null) {
    const key = useMemo(
        () => (currentUser?.id ? `task_comments_seen_v1:${currentUser.id}` : 'task_comments_seen_v1:anon'),
        [currentUser?.id],
    );

    const [seenMap, setSeenMap] = useSharedJsonState<SeenMap>(key, {}, {
        userId: currentUser?.id,
        initializeIfMissing: false,
        optimisticConcurrency: true,
        mergeStrategy: (remote: SeenMap, local: SeenMap) => {
            const next = { ...remote };
            for (const [id, time] of Object.entries(local)) {
                if (!next[id] || Date.parse(time) > Date.parse(next[id])) next[id] = time;
            }
            return next;
        },
    });

    const getSeenAt = useCallback((taskId: number) => seenMap[String(taskId)] || '', [seenMap]);

    const markSeenAt = useCallback((taskId: number, timestamp: string) => {
        if (!timestamp) return;
        setSeenMap((prev) => {
            const current = prev[String(taskId)] || '';
            if (current === timestamp) return prev;
            return { ...prev, [String(taskId)]: timestamp };
        });
    }, [setSeenMap]);

    const markManySeenAt = useCallback((updates: SeenMap) => {
        const keys = Object.keys(updates || {});
        if (keys.length === 0) return;
        setSeenMap((prev) => {
            let changed = false;
            const next: SeenMap = { ...prev };
            keys.forEach((taskId) => {
                const value = updates[taskId];
                if (!value) return;
                if (next[taskId] !== value) {
                    next[taskId] = value;
                    changed = true;
                }
            });
            return changed ? next : prev;
        });
    }, [setSeenMap]);

    return {
        seenMap,
        getSeenAt,
        markSeenAt,
        markManySeenAt,
    };
}
