import type { NotificationItem } from '../types/index.ts';
import { isDbFlagTrue } from './boolean.ts';

export interface NotificationStateSnapshot {
  notifications: NotificationItem[];
  unreadCount: number;
}

export function applyIncomingWsNotification(
  state: NotificationStateSnapshot,
  incoming: NotificationItem
): NotificationStateSnapshot & { added: boolean } {
  if (!incoming || typeof incoming.id !== 'number') {
    return { ...state, added: false };
  }
  if (state.notifications.some((n) => n.id === incoming.id)) {
    return { ...state, added: false };
  }
  const shouldIncrementUnread = !isDbFlagTrue(incoming.is_read);
  return {
    notifications: [incoming, ...state.notifications],
    unreadCount: shouldIncrementUnread ? state.unreadCount + 1 : state.unreadCount,
    added: true
  };
}

export function applyMarkNotificationRead(
  state: NotificationStateSnapshot,
  id: number
): NotificationStateSnapshot & { changed: boolean } {
  const target = state.notifications.find((n) => n.id === id);
  if (!target || isDbFlagTrue(target.is_read)) {
    return { ...state, changed: false };
  }
  return {
    notifications: state.notifications.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)),
    unreadCount: Math.max(0, state.unreadCount - 1),
    changed: true
  };
}
