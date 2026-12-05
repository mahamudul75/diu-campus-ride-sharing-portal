import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  ReactNode
} from 'react';

import {
  CheckCircle2,
  AlertCircle,
  Info,
  AlertTriangle,
  X
} from 'lucide-react';

/**
 * Available notification types.
 *
 * Each type represents a different notification state
 * with its own visual style and icon.
 */
export type ToastType = 'success' | 'error' | 'info' | 'warning';

/**
 * Toast notification data structure.
 *
 * Every notification contains a unique identifier,
 * a message, and its corresponding notification type.
 */
interface Toast {
  id: string;
  message: string;
  type: ToastType;
}

/**
 * Toast context interface.
 *
 * Provides a function that allows components
 * to display notifications throughout the application.
 */
interface ToastContextType {
  showToast: (message: string, type?: ToastType) => void;
}

/**
 * Create the Toast Context.
 *
 * The context is initially undefined and becomes
 * available after wrapping the application with ToastProvider.
 */
const ToastContext = createContext<ToastContextType | undefined>(undefined);

/**
 * Toast Provider Component
 *
 * Manages notification states, automatic dismissal,
 * manual removal, and notification rendering.
 */
export function ToastProvider({ children }: { children: ReactNode }) {

  // Stores all currently active toast notifications.
  const [toasts, setToasts] = useState<Toast[]>([]);

  // Keeps track of active notification timers.
  // This allows individual timers to be cleared when needed.
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  /**
   * Cleanup Effect
   *
   * Clears all active timers when the provider unmounts.
   * This prevents pending timeout callbacks from remaining active.
   */
  useEffect(() => {
    const timers = timersRef.current;

    return () => {
      // Clear every registered timeout.
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }

      // Remove all stored timer references.
      timers.clear();
    };
  }, []);

  /**
   * Display a new toast notification.
   *
   * @param message - Text displayed inside the notification.
   * @param type - Notification category, defaulting to info.
   *
   * Each notification receives a unique ID and is
   * automatically removed after 4500 milliseconds.
   */
  const showToast = useCallback(
    (message: string, type: ToastType = 'info') => {

      // Generate a unique identifier for the notification.
      const id = Math.random().toString(36).substring(2, 9);

      // Add the new notification to the existing list.
      setToasts((prev) => [...prev, { id, message, type }]);

      // Schedule automatic notification removal.
      const timer = setTimeout(() => {

        // Remove the completed timer from the reference map.
        timersRef.current.delete(id);

        // Remove only the notification associated with this ID.
        setToasts((prev) => prev.filter((t) => t.id !== id));

      }, 4500);

      // Store the timer so it can be cancelled manually.
      timersRef.current.set(id, timer);
    },
    []
  );

  /**
   * Remove a notification manually.
   *
   * Clears its associated timer before removing
   * the notification from the active toast list.
   *
   * @param id - Unique identifier of the notification.
   */
  const removeToast = useCallback((id: string) => {

    // Find the timer associated with this notification.
    const timer = timersRef.current.get(id);

    if (timer) {
      // Cancel the scheduled automatic removal.
      clearTimeout(timer);

      // Remove the timer reference.
      timersRef.current.delete(id);
    }

    // Update the notification list without the selected toast.
    setToasts((prev) => prev.filter((t) => t.id !== id));

  }, []);

  /**
   * Memoized context value.
   *
   * Keeps the context value stable between renders
   * unless the showToast function changes.
   */
  const contextValue = useMemo(
    () => ({ showToast }),
    [showToast]
  );

  return (
    <ToastContext.Provider value={contextValue}>

      {/* Render the application components inside the provider. */}
      {children}

      {/* Notification container positioned at the bottom of the screen. */}
      <div className="fixed bottom-5 inset-x-3 sm:inset-x-auto sm:right-5 z-[10000] flex flex-col gap-2 sm:w-full max-w-md pointer-events-none">

        {/* Render each currently active notification. */}
        {toasts.map((toast) => {

          // Default notification appearance and information icon.
          let bgClass = 'bg-slate-900 text-white border-slate-700';
          let icon = <Info className="w-5 h-5 text-blue-400 shrink-0" />;

          // Configure the appearance for success notifications.
          if (toast.type === 'success') {
            bgClass = 'bg-teal-900/90 text-teal-100 border-teal-700';
            icon = <CheckCircle2 className="w-5 h-5 text-teal-400 shrink-0" />;

          // Configure the appearance for error notifications.
          } else if (toast.type === 'error') {
            bgClass = 'bg-rose-950/90 text-rose-100 border-rose-800';
            icon = <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />;

          // Configure the appearance for warning notifications.
          } else if (toast.type === 'warning') {
            bgClass = 'bg-amber-950/90 text-amber-100 border-amber-800';
            icon = <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />;
          }

          return (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-start gap-3 p-4 rounded-xl shadow-xl border backdrop-blur-md transition-all duration-300 animate-slide-in ${bgClass}`}
            >

              {/* Notification type icon. */}
              {icon}

              {/* Notification message text. */}
              <p className="text-sm font-medium flex-1 leading-snug">
                {toast.message}
              </p>

              {/* Manual notification dismissal button. */}
              <button
                type="button"
                onClick={() => removeToast(toast.id)}
                className="text-slate-400 hover:text-white transition-colors cursor-pointer"
                aria-label="Close notification"
              >
                <X className="w-4 h-4" />
              </button>

            </div>
          );
        })}

      </div>
    </ToastContext.Provider>
  );
}

/**
 * useToast Custom Hook
 *
 * Provides convenient access to the Toast Context
 * from components located inside ToastProvider.
 *
 * @returns Toast context containing the showToast function.
 * @throws Error when used outside ToastProvider.
 */
export function useToast(): ToastContextType {

  // Access the current toast context.
  const context = useContext(ToastContext);

  // Ensure that the hook is used within the provider.
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }

  // Return the available notification functionality.
  return context;
}
