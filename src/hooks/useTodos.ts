import { useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useNotifications } from './useNotifications';
import { supabase } from '../lib/supabase';
import { User, Todo } from '../types';
import { emitSuccessFeedback } from '../utils/uiFeedback';
import { USERS } from '../constants';

const EMPTY_ARRAY: Todo[] = [];
const EMPTY_GRACE_MS = 120000;

function normalizeTodo(row: any): Todo {
    return {
        id: row.id,
        title: row.title,
        description: row.description,
        created_by: row.created_by,
        assigned_to: row.assigned_to || [],
        due_date_key: row.due_date_key,
        completed_by: row.completed_by || [],
        attachments: row.attachments || [],
        comments: row.comments || [],
        tags: row.tags || [],
        created_at: row.created_at,
    };
}

function readTodosCache(userId?: string) {
    if (!userId || typeof window === 'undefined') return EMPTY_ARRAY;
    try {
        const raw = window.localStorage.getItem(`todos_cache_${userId}`);
        if (!raw) return EMPTY_ARRAY;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as Todo[]) : EMPTY_ARRAY;
    } catch {
        return EMPTY_ARRAY;
    }
}

function writeTodosCache(userId: string, todos: Todo[]) {
    if (!userId || typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(`todos_cache_${userId}`, JSON.stringify(todos));
    } catch {
        // noop
    }
}

function userCanSeeTodo(userId: string | undefined, todo: Todo, isAdminView = false) {
    if (!userId) return false;
    if (isAdminView) return true;
    const user = USERS.find((item) => item.id === userId);
    if (user?.isAdmin) return true;
    return todo.created_by === userId || (todo.assigned_to || []).includes(userId);
}

function mergeTodosWithCache(freshTodos: Todo[], cachedTodos: Todo[], userId?: string, isAdminView = false) {
    const freshIds = new Set(freshTodos.map((todo) => todo.id));
    const cachedVisible = cachedTodos.filter((todo) => !freshIds.has(todo.id) && userCanSeeTodo(userId, todo, isAdminView));
    return [...freshTodos, ...cachedVisible];
}

function replaceOrInsertTodo(list: Todo[], todo: Todo, userId?: string, isAdminView = false) {
    const nextWithoutTodo = list.filter((item) => item.id !== todo.id);
    if (!userCanSeeTodo(userId, todo, isAdminView)) return nextWithoutTodo;
    return [todo, ...nextWithoutTodo].sort((a, b) => {
        if (a.due_date_key && b.due_date_key && a.due_date_key !== b.due_date_key) {
            return a.due_date_key.localeCompare(b.due_date_key);
        }
        if (a.due_date_key && !b.due_date_key) return -1;
        if (!a.due_date_key && b.due_date_key) return 1;
        return Date.parse(b.created_at || '') - Date.parse(a.created_at || '');
    });
}

function updateTodoCaches(
    queryClient: QueryClient,
    updater: (todos: Todo[], userId?: string, isAdminView?: boolean) => Todo[],
) {
    queryClient.getQueriesData<Todo[]>({ queryKey: ['todos'] }).forEach(([queryKey, current]) => {
        if (!Array.isArray(current)) return;
        const userId = Array.isArray(queryKey) ? String(queryKey[1] || '') : '';
        const isAdminView = Array.isArray(queryKey) && queryKey[2] === 'admin';
        const next = updater(current, userId, isAdminView);
        queryClient.setQueryData(queryKey as QueryKey, next);
        if (userId) writeTodosCache(userId, next);
    });
}

const MANUAL_MENTION_ALIASES: Record<string, string[]> = {
    '6bafcb97-6a1b-4224-adbb-1340b86ffeb9': ['anabela', 'anabella'],
};

function normalizeMentionText(value: unknown) {
    return `${value || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function findMentionedUserIds(...values: unknown[]) {
    const text = ` ${normalizeMentionText(values.join(' '))} `;
    return USERS.filter((user) => {
        const name = normalizeMentionText(user.name);
        const firstName = name.split(/\s+/)[0];
        const aliases = Array.from(new Set([
            name,
            firstName,
            normalizeMentionText(user.email.split('@')[0]),
            ...(MANUAL_MENTION_ALIASES[user.id] || []),
        ].filter((alias) => alias.length >= 3)));

        return aliases.some((alias) => text.includes(`@${alias}`));
    }).map((user) => user.id);
}

export function useTodos(currentUser: User | null) {
    const queryClient = useQueryClient();
    const { addNotification } = useNotifications(currentUser);
    const lastNonEmptyTodosRef = useRef<Todo[]>([]);
    const lastNonEmptyAtRef = useRef(0);

    useEffect(() => {
        if (!currentUser?.id) {
            lastNonEmptyTodosRef.current = EMPTY_ARRAY;
            lastNonEmptyAtRef.current = 0;
            return;
        }
        const cached = readTodosCache(currentUser.id);
        if (cached.length > 0) {
            lastNonEmptyTodosRef.current = cached;
            lastNonEmptyAtRef.current = Date.now();
            queryClient.setQueryData<Todo[]>(['todos', currentUser.id, currentUser.isAdmin ? 'admin' : 'member'],
                existing => existing ?? cached, { updatedAt: 0 });
        }
    }, [currentUser?.id, currentUser?.isAdmin, queryClient]);

    const { data: todos = EMPTY_ARRAY, isLoading, error } = useQuery({
        queryKey: ['todos', currentUser?.id, currentUser?.isAdmin ? 'admin' : 'member'],
        queryFn: async () => {
            if (!currentUser) return [];
            const { data, error } = await supabase
                .from('todos')
                .select('id, title, description, created_by, assigned_to, due_date_key, completed_by, attachments, comments, tags, created_at')
                .order('due_date_key', { ascending: true, nullsFirst: false })
                .order('created_at', { ascending: false });

            if (error) throw error;

            const mapped = (data || []).map(normalizeTodo);

            const visible = currentUser.isAdmin
                ? mapped
                : mapped.filter(
                (t) =>
                    t.created_by === currentUser.id ||
                    (t.assigned_to || []).includes(currentUser.id)
            );
            const cached = readTodosCache(currentUser.id);
            const mergedVisible = mergeTodosWithCache(visible, cached, currentUser.id, !!currentUser.isAdmin);

            if (mergedVisible.length > 0) {
                lastNonEmptyTodosRef.current = mergedVisible;
                lastNonEmptyAtRef.current = Date.now();
                writeTodosCache(currentUser.id, mergedVisible);
                return mergedVisible;
            }

            const hasRecentNonEmpty =
                lastNonEmptyTodosRef.current.length > 0 &&
                Date.now() - lastNonEmptyAtRef.current < EMPTY_GRACE_MS;
            if (hasRecentNonEmpty) {
                window.setTimeout(() => {
                    queryClient.invalidateQueries({ queryKey: ['todos', currentUser.id] });
                }, 1200);
                return lastNonEmptyTodosRef.current;
            }

            return mergedVisible;
        },
        enabled: !!currentUser,
    });

    // Layout subscribes once for the list, open task and sidebar.
    const createTodoMutation = useMutation({
        mutationFn: async ({ title, description, assignedTo, dueDateKey, attachments, tags }: {
            title: string;
            description: string;
            assignedTo: string[];
            dueDateKey: string | null;
            attachments?: any[];
            tags?: string[];
        }) => {
            const now = new Date().toISOString();
            const { data, error } = await supabase
                .from('todos')
                .insert({
                    title,
                    description,
                    created_by: currentUser.id,
                    assigned_to: assignedTo,
                    due_date_key: dueDateKey,
                    attachments,
                    tags: tags || [],
                    created_at: now,
                    completed_by: [],
                    comments: []
                })
                .select()
                .single();

            if (error) throw error;
            return data;
        },
        onSuccess: async (createdTodo, variables) => {
            const normalized = normalizeTodo(createdTodo);
            updateTodoCaches(queryClient, (current, userId, isAdminView) => replaceOrInsertTodo(current, normalized, userId, isAdminView));
            queryClient.invalidateQueries({ queryKey: ['todos'] });
            emitSuccessFeedback('Tarea creada con éxito.');

            // Notify assigned users
            if (variables.assignedTo && variables.assignedTo.length > 0) {
                const recipients = Array.from(new Set(variables.assignedTo)).filter((userId) => userId && userId !== currentUser.id);
                const results = await Promise.allSettled(
                    recipients.map((userId) =>
                        addNotification({
                            message: `Se te ha asignado una nueva tarea [#${createdTodo.id}]: "${variables.title}"`,
                            type: 'action_required',
                            userId
                        }),
                    ),
                );
                const failed = results.filter((result) => result.status === 'rejected');
                if (failed.length > 0) {
                    window.alert('Tarea creada. No se pudo enviar el aviso a todas las personas asignadas.');
                }
            }

            const mentionedRecipients = findMentionedUserIds(variables.title, variables.description)
                .filter((userId) => userId && userId !== currentUser.id && !(variables.assignedTo || []).includes(userId));
            if (mentionedRecipients.length > 0) {
                await Promise.allSettled(
                    mentionedRecipients.map((userId) =>
                        addNotification({
                            message: `Te han mencionado en la tarea [#${createdTodo.id}]: "${variables.title}"`,
                            type: 'action_required',
                            userId,
                        }),
                    ),
                );
            }
        },
    });

    const toggleTodoMutation = useMutation({
        mutationFn: async (todo: { id: number; completed_by: string[] }) => {
            const isDone = todo.completed_by.includes(currentUser.id);
            const nextCompleted = isDone
                ? todo.completed_by.filter((id: string) => id !== currentUser.id)
                : [...todo.completed_by, currentUser.id];

            const { data, error } = await supabase
                .from('todos')
                .update({
                    completed_by: nextCompleted,
                })
                .eq('id', todo.id)
                .select('id, title, description, created_by, assigned_to, due_date_key, completed_by, attachments, comments, tags, created_at')
                .single();

            if (error) throw error;
            return { todo: normalizeTodo(data), isNowCompleted: !isDone };
        },
        onMutate: async (todo) => {
            await queryClient.cancelQueries({ queryKey: ['todos'] });
            const snapshots = queryClient.getQueriesData<Todo[]>({ queryKey: ['todos'] });
            const isDone = todo.completed_by.includes(currentUser.id);
            const nextCompleted = isDone
                ? todo.completed_by.filter((id: string) => id !== currentUser.id)
                : Array.from(new Set([...todo.completed_by, currentUser.id]));

            updateTodoCaches(queryClient, (current, userId, isAdminView) => current.map((item) => (
                item.id === todo.id
                    ? { ...item, completed_by: nextCompleted }
                    : item
            )).filter((item) => userCanSeeTodo(userId, item, isAdminView)));

            return { snapshots };
        },
        onError: (_error, _variables, context) => {
            context?.snapshots?.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
                const userId = Array.isArray(queryKey) ? String(queryKey[1] || '') : '';
                if (userId && Array.isArray(data)) writeTodosCache(userId, data);
            });
        },
        onSuccess: (result) => {
            updateTodoCaches(queryClient, (current, userId, isAdminView) => replaceOrInsertTodo(current, result.todo, userId, isAdminView));
            queryClient.invalidateQueries({ queryKey: ['todos'] });
            emitSuccessFeedback(result?.isNowCompleted ? 'Tarea finalizada con éxito.' : 'Tarea reabierta con éxito.');
        },
    });

    const deleteTodoMutation = useMutation({
        mutationFn: async (id: number) => {
            const { error } = await supabase.from('todos').delete().eq('id', id);
            if (error) throw error;
            return id;
        },
        onSuccess: (id) => {
            updateTodoCaches(queryClient, (current) => current.filter((todo) => todo.id !== id));
            queryClient.invalidateQueries({ queryKey: ['todos'] });
            emitSuccessFeedback('Tarea eliminada con éxito.');
        },
    });

    const addCommentMutation = useMutation({
        mutationFn: async ({ todoId, text, attachments }: { todoId: number; text: string; attachments: any[] }) => {
            const newComment = {
                id: crypto.randomUUID(),
                user_id: currentUser.id,
                text,
                attachments,
                created_at: new Date().toISOString(),
            };

            // Comments are append-only. Check that the next position is still free
            // instead of putting the thread (including attachments) in the URL.
            const append = async () => {
                for (let attempt = 0; attempt < 4; attempt++) {
                    const { data: task, error } = await supabase.from('todos')
                        .select('comments').eq('id', todoId).single();
                    if (error) throw error;
                    const comments = task.comments ?? [];
                    if (!Array.isArray(comments)) throw new Error('No se pudo leer la conversación.');
                    const result = await supabase.from('todos')
                        .update({ comments: [...comments, newComment] })
                        .eq('id', todoId).is('comments->' + comments.length, null)
                        .select('comments, title, created_by, assigned_to').maybeSingle();
                    if (result.error) throw result.error;
                    if (result.data) return result.data;
                }
                throw new Error('No se pudo confirmar la respuesta. Vuelve a intentarlo.');
            };
            const currentTodo = await append();
            const nextComments = currentTodo.comments;
            const recipients = Array.from(new Set<string>([
                currentTodo.created_by, ...(currentTodo.assigned_to || []), ...findMentionedUserIds(text),
            ])).filter(id => id && id !== currentUser.id);
            const results = await Promise.allSettled(
                recipients.map((userId) =>
                    addNotification({
                        message: `${currentUser.name} respondió en la tarea [#${todoId}] "${currentTodo.title}" · ${text.trim().slice(0, 70) || 'Archivo adjunto'}${text.trim().length > 70 ? '…' : ''}`,
                        type: 'action_required',
                        userId
                    }),
                ),
            );
            const failed = results.filter((result) => result.status === 'rejected');
            if (failed.length > 0) {
                console.warn(`No se pudieron crear ${failed.length} notificaciones de comentario.`, failed);
            }

            return { todoId, nextComments, failed: failed.length };
        },
        onSuccess: (result) => {
            updateTodoCaches(queryClient, (current) => current.map((todo) => (
                todo.id === result.todoId ? { ...todo, comments: result.nextComments } : todo
            )));
            queryClient.invalidateQueries({ queryKey: ['todos'] });
            if (result.failed) window.alert('Respuesta guardada en la tarea. No se pudo enviar el aviso a todas las personas.');
            else emitSuccessFeedback('Comentario guardado con éxito.');
        },
    });

    const updateTodoMutation = useMutation({
        mutationFn: async ({ id, updates }: { id: number; updates: Partial<Todo> }) => {
            const { data, error } = await supabase
                .from('todos')
                .update(updates)
                .eq('id', id)
                .select('id, title, description, created_by, assigned_to, due_date_key, completed_by, attachments, comments, tags, created_at')
                .single();

            if (error) throw error;
            return normalizeTodo(data);
        },
        onMutate: async ({ id, updates }) => {
            await queryClient.cancelQueries({ queryKey: ['todos'] });
            const snapshots = queryClient.getQueriesData<Todo[]>({ queryKey: ['todos'] });

            updateTodoCaches(queryClient, (current, userId, isAdminView) => current
                .map((todo) => (todo.id === id ? { ...todo, ...updates } as Todo : todo))
                .filter((todo) => userCanSeeTodo(userId, todo, isAdminView)));

            return { snapshots };
        },
        onError: (_error, _variables, context) => {
            context?.snapshots?.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
                const userId = Array.isArray(queryKey) ? String(queryKey[1] || '') : '';
                if (userId && Array.isArray(data)) writeTodosCache(userId, data);
            });
        },
        onSuccess: async (updatedTodo, { updates }, context) => {
            updateTodoCaches(queryClient, (current, userId, isAdminView) => replaceOrInsertTodo(current, updatedTodo, userId, isAdminView));
            queryClient.invalidateQueries({ queryKey: ['todos'] });
            if (updates.assigned_to) {
                const before = context?.snapshots.flatMap(([, items]) => items || []).find(item => item.id === updatedTodo.id);
                const added = [...new Set(updatedTodo.assigned_to)].filter(id => id !== currentUser.id && !before?.assigned_to.includes(id));
                const results = await Promise.allSettled(added.map(userId => addNotification({
                    userId, type: 'action_required',
                    message: `Se te ha asignado una nueva tarea [#${updatedTodo.id}]: "${updatedTodo.title}"`,
                })));
                if (results.some(result => result.status === 'rejected')) {
                    window.alert('Tarea actualizada. No se pudo enviar el aviso a todas las personas asignadas.');
                    return;
                }
            }
            emitSuccessFeedback('Tarea actualizada con éxito.');
        },
    });

    return {
        todos,
        isLoading,
        error,
        createTodo: createTodoMutation.mutateAsync,
        toggleTodo: toggleTodoMutation.mutateAsync,
        deleteTodo: deleteTodoMutation.mutateAsync,
        addComment: addCommentMutation.mutateAsync,
        updateTodo: updateTodoMutation.mutateAsync,
    };
}
