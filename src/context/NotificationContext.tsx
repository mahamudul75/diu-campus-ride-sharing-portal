import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  ReactNode
} from 'react';
import api from '../services/api.ts';
import { NotificationItem, ChatMessage } from '../types/index.ts';
import { useAuth } from './AuthContext.tsx';
import { useToast } from './ToastContext.tsx';
import { isDbFlagTrue } from '../utils/boolean.ts';
import { shouldIncrementUnreadChatCount } from '../utils/chatUnread.ts';
import {
  NotificationStateSnapshot,
  applyIncomingWsNotification,
  applyMarkNotificationRead
} from '../utils/notificationState.ts';

interface NotificationContextType {
  notifications: NotificationItem[];
  unreadCount: number;
  unreadChatCount: number;
  hasMoreNotifications: boolean;
  loadingMoreNotifications: boolean;
  lastWsMessage: { conversationId: number; message: ChatMessage } | null;
  setActiveConversationId: (id: number | null) => void;
  refreshNotifications: () => Promise<void>;
  loadMoreNotifications: () => Promise<void>;
  refreshUnreadChatCount: () => Promise<void>;
  markAsRead: (id: number) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  deleteNotification: (id: number) => Promise<void>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [hasMoreNotifications, setHasMoreNotifications] = useState(false);
  const [loadingMoreNotifications, setLoadingMoreNotifications] = useState(false);
  const [lastWsMessage, setLastWsMessage] = useState<{ conversationId: number; message: ChatMessage } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeConversationIdRef = useRef<number | null>(null);
  const hasLoadedExtraPagesRef = useRef(false);
  const notificationsLengthRef = useRef(0);
  const notifStateRef = useRef<NotificationStateSnapshot>({ notifications: [], unreadCount: 0 });
  const markingReadIdsRef = useRef<Set<number>>(new Set());
  const seenWsMessageIdsRef = useRef<Set<number>>(new Set());

  const commitNotifState = useCallback((next: NotificationStateSnapshot) => {
    notifStateRef.current = next;
    notificationsLengthRef.current = next.notifications.length;
    setNotifications(next.notifications);
    setUnreadCount(next.unreadCount);
  }, []);

  const setActiveConversationId = useCallback((id: number | null) => {
    activeConversationIdRef.current = id;
  }, []);

  const refreshNotifications = useCallback(async () => {
    if (!user) {
      commitNotifState({ notifications: [], unreadCount: 0 });
      setHasMoreNotifications(false);
      hasLoadedExtraPagesRef.current = false;
      markingReadIdsRef.current.clear();
      return;
    }
    try {
      const res = await api.get('/notifications', { params: { limit: 50, offset: 0 } });
      if (res.data?.success) {
        const firstPage: NotificationItem[] = res.data.notifications || [];
        const pageHasMore = Boolean(res.data.pagination?.has_more);
        const nextNotifications = !hasLoadedExtraPagesRef.current
          ? firstPage
          : (() => {
              const firstIds = new Set(firstPage.map((n) => n.id));
              return [...firstPage, ...notifStateRef.current.notifications.filter((n) => !firstIds.has(n.id))];
            })();
        if (!hasLoadedExtraPagesRef.current) {
          setHasMoreNotifications(pageHasMore);
        }
        commitNotifState({
          notifications: nextNotifications,
          unreadCount: Number(res.data.unread_count || 0)
        });
      }
    } catch {
      // Non-critical polling errors suppressed silently
    }
  }, [user, commitNotifState]);

  const loadMoreNotifications = useCallback(async () => {
    if (!user || loadingMoreNotifications || !hasMoreNotifications) return;
    setLoadingMoreNotifications(true);
    try {
      const currentOffset = notificationsLengthRef.current;
      const res = await api.get('/notifications', {
        params: { limit: 50, offset: currentOffset }
      });
      if (res.data?.success) {
        const incoming: NotificationItem[] = res.data.notifications || [];
        hasLoadedExtraPagesRef.current = true;
        const prev = notifStateRef.current;
        const seen = new Set(prev.notifications.map((n) => n.id));
        const nextNotifications = [...prev.notifications, ...incoming.filter((n) => !seen.has(n.id))];
        const nextUnreadCount =
          typeof res.data.unread_count === 'number' ? Number(res.data.unread_count) : prev.unreadCount;
        commitNotifState({
          notifications: nextNotifications,
          unreadCount: nextUnreadCount
        });
        setHasMoreNotifications(Boolean(res.data.pagination?.has_more) && incoming.length > 0);
      }
    } catch {
      // Non-critical errors suppressed
    } finally {
      setLoadingMoreNotifications(false);
    }
  }, [user, loadingMoreNotifications, hasMoreNotifications, commitNotifState]);

  const refreshUnreadChatCount = useCallback(async () => {
    if (!user || user.role !== 'student') {
      setUnreadChatCount(0);
      return;
    }
    try {
      let offset = 0;
      let total = 0;
      let hasMore = true;
      let pages = 0;
      const maxPages = 10;

      while (hasMore && pages < maxPages) {
        const res = await api.get('/chat/conversations', { params: { limit: 100, offset } });
        if (!res.data?.success || !Array.isArray(res.data.conversations)) break;
        const batch = res.data.conversations;
        for (const c of batch) {
          if (
            activeConversationIdRef.current !== null &&
            Number(c.id) === activeConversationIdRef.current
          ) {
            continue;
          }
          total += Number(c.unread_count || 0);
        }
        hasMore = Boolean(res.data.pagination?.has_more) && batch.length > 0;
        offset += batch.length;
        pages += 1;
      }
      setUnreadChatCount(total);
    } catch {
      // Ignore silently
    }
  }, [user]);

  const refreshNotificationsRef = useRef(refreshNotifications);
  const refreshUnreadChatCountRef = useRef(refreshUnreadChatCount);

  useEffect(() => {
    refreshNotificationsRef.current = refreshNotifications;
    refreshUnreadChatCountRef.current = refreshUnreadChatCount;
  }, [refreshNotifications, refreshUnreadChatCount]);

  useEffect(() => {
    if (!user) {
      commitNotifState({ notifications: [], unreadCount: 0 });
      setUnreadChatCount(0);
      setHasMoreNotifications(false);
      hasLoadedExtraPagesRef.current = false;
      markingReadIdsRef.current.clear();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return;
    }

    hasLoadedExtraPagesRef.current = false;
    seenWsMessageIdsRef.current.clear();
    refreshNotificationsRef.current();
    refreshUnreadChatCountRef.current();

    let pollTick = 0;
    const pollTimer = setInterval(() => {
      if (document.hidden) return;
      pollTick += 1;
      // When WebSocket is connected and healthy, keep a deterministic 75s fallback heartbeat check
      const isWsHealthy = wsRef.current && wsRef.current.readyState === WebSocket.OPEN;
      if (isWsHealthy && pollTick % 3 !== 0) {
        return;
      }
      refreshNotificationsRef.current();
      refreshUnreadChatCountRef.current();
    }, 25000);

    let intentionalClose = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempts = 0;
    let hasConnectedOnce = false;
    const maxReconnectAttempts = 6;

    const connectWebSocket = () => {
      if (intentionalClose || wsRef.current) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      try {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
        wsRef.current = ws;

        ws.onopen = () => {
          reconnectAttempts = 0;
          if (hasConnectedOnce) {
            refreshNotificationsRef.current();
            refreshUnreadChatCountRef.current();
          }
          hasConnectedOnce = true;
        };

        ws.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.event === 'notification:new' && payload.notification) {
              const incoming = payload.notification as NotificationItem;
              const next = applyIncomingWsNotification(notifStateRef.current, incoming);
              if (!next.added) {
                return;
              }
              commitNotifState({
                notifications: next.notifications,
                unreadCount: next.unreadCount
              });
              if (incoming.type !== 'new_message') {
                showToast(incoming.title, 'info');
              }
            } else if (payload?.event === 'chat:message' && payload.message) {
              const incomingMessage = payload.message as ChatMessage;
              const msgId = Number(incomingMessage.id);
              if (Number.isInteger(msgId) && msgId > 0) {
                if (seenWsMessageIdsRef.current.has(msgId)) {
                  return;
                }
                if (seenWsMessageIdsRef.current.size >= 200) {
                  const oldest = seenWsMessageIdsRef.current.values().next().value;
                  if (oldest !== undefined) seenWsMessageIdsRef.current.delete(oldest);
                }
                seenWsMessageIdsRef.current.add(msgId);
              }
              const incomingConversationId = Number(payload.conversationId);
              setLastWsMessage({
                conversationId: incomingConversationId,
                message: incomingMessage
              });
              if (
                shouldIncrementUnreadChatCount({
                  currentUserId: user.id,
                  senderId: Number(incomingMessage.sender_id),
                  incomingConversationId,
                  activeConversationId: activeConversationIdRef.current
                })
              ) {
                setUnreadChatCount((c) => c + 1);
              }
            }
          } catch {
            // Ignore malformed frame
          }
        };

        ws.onerror = () => {
          // Polling remains active as fallback
        };

        ws.onclose = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (!intentionalClose && reconnectAttempts < maxReconnectAttempts) {
            const delayMs = Math.min(30000, 2000 * Math.pow(2, reconnectAttempts));
            reconnectAttempts += 1;
            reconnectTimer = setTimeout(connectWebSocket, delayMs);
          }
        };
      } catch {
        // WebSocket construction fallback handled by polling
      }
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        refreshNotificationsRef.current();
        refreshUnreadChatCountRef.current();
        if (!wsRef.current) {
          reconnectAttempts = 0;
          connectWebSocket();
        }
      }
    };

    const handleOnline = () => {
      reconnectAttempts = 0;
      refreshNotificationsRef.current();
      refreshUnreadChatCountRef.current();
      if (!wsRef.current) {
        connectWebSocket();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    connectWebSocket();

    return () => {
      intentionalClose = true;
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [user?.id, showToast, commitNotifState]);

  const markAsRead = useCallback(async (id: number) => {
    const existing = notifStateRef.current.notifications.find((n) => n.id === id);
    if (existing && isDbFlagTrue(existing.is_read)) {
      return;
    }
    if (markingReadIdsRef.current.has(id)) {
      return;
    }
    markingReadIdsRef.current.add(id);
    try {
      await api.patch(`/notifications/${id}/read`);
      const next = applyMarkNotificationRead(notifStateRef.current, id);
      if (next.changed) {
        commitNotifState({
          notifications: next.notifications,
          unreadCount: next.unreadCount
        });
      }
    } catch {
      // Ignore
    } finally {
      markingReadIdsRef.current.delete(id);
    }
  }, [commitNotifState]);

  const markAllAsRead = useCallback(async () => {
    try {
      await api.patch('/notifications/read-all');
      commitNotifState({
        notifications: notifStateRef.current.notifications.map((n) => ({ ...n, is_read: 1 })),
        unreadCount: 0
      });
    } catch {
      // Ignore
    }
  }, [commitNotifState]);

  const deleteNotification = useCallback(async (id: number) => {
    try {
      await api.delete(`/notifications/${id}`);
      const prev = notifStateRef.current;
      const target = prev.notifications.find((n) => n.id === id);
      const nextUnreadCount =
        target && !isDbFlagTrue(target.is_read) ? Math.max(0, prev.unreadCount - 1) : prev.unreadCount;
      commitNotifState({
        notifications: prev.notifications.filter((n) => n.id !== id),
        unreadCount: nextUnreadCount
      });
    } catch {
      // Ignore
    }
  }, [commitNotifState]);

  const contextValue = useMemo(
    () => ({
      notifications,
      unreadCount,
      unreadChatCount,
      hasMoreNotifications,
      loadingMoreNotifications,
      lastWsMessage,
      setActiveConversationId,
      refreshNotifications,
      loadMoreNotifications,
      refreshUnreadChatCount,
      markAsRead,
      markAllAsRead,
      deleteNotification
    }),
    [
      notifications,
      unreadCount,
      unreadChatCount,
      hasMoreNotifications,
      loadingMoreNotifications,
      lastWsMessage,
      setActiveConversationId,
      refreshNotifications,
      loadMoreNotifications,
      refreshUnreadChatCount,
      markAsRead,
      markAllAsRead,
      deleteNotification
    ]
  );

  return (
    <NotificationContext.Provider value={contextValue}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications(): NotificationContextType {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within NotificationProvider');
  }
  return ctx;
}
