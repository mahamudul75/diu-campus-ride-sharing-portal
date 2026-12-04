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
import { User } from '../types/index.ts';
import { useToast } from './ToastContext.tsx';
import { getRoleFlags } from '../utils/roleAccess.ts';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<{ success: boolean; message?: string; user?: User }>;
  register: (formData: any) => Promise<{ success: boolean; message?: string }>;
  logout: () => Promise<void>;
  updateUser: (user: User) => void;
  refreshUser: () => Promise<void>;
  isAdmin: boolean;
  isStudent: boolean;
  isApprovedDriver: boolean;
  isPendingDriver: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function shouldClearSessionOnAuthCheckError(error: any): boolean {
  const status = error?.response?.status;
  return status === 401 || status === 403;
}

function isValidCachedUserShape(raw: unknown): raw is User {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.id === 'number' &&
    Number.isInteger(candidate.id) &&
    candidate.id > 0 &&
    (candidate.role === 'admin' || candidate.role === 'student') &&
    typeof candidate.name === 'string'
  );
}

function readCachedUser(): User | null {
  try {
    const cached = localStorage.getItem('diu_user');
    if (!cached) return null;
    const parsed = JSON.parse(cached);
    if (isValidCachedUserShape(parsed)) {
      return parsed;
    }
    localStorage.removeItem('diu_user');
  } catch {
    // Ignore storage or parse failures
  }
  return null;
}

function writeCachedUser(nextUser: User | null): void {
  try {
    if (nextUser) {
      localStorage.setItem('diu_user', JSON.stringify(nextUser));
    } else {
      localStorage.removeItem('diu_user');
    }
  } catch {
    // Ignore storage failures
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(readCachedUser);
  const [loading, setLoading] = useState<boolean>(true);
  const { showToast } = useToast();
  const isMountedRef = useRef(true);

  const refreshUser = useCallback(async () => {
    try {
      const res = await api.get('/auth/me');
      if (!isMountedRef.current) return;
      if (res.data?.success && res.data.user) {
        setUser(res.data.user);
        writeCachedUser(res.data.user);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      // Only clear session when the backend explicitly confirms unauthorized/invalid/suspended (401/403)
      if (shouldClearSessionOnAuthCheckError(err)) {
        setUser(null);
        writeCachedUser(null);
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    // Sanitize any legacy tokens that may remain in localStorage from previous versions
    try {
      localStorage.removeItem('diu_token');
    } catch {
      // Ignore storage failures
    }
    refreshUser();

    const handleAuthExpired = () => {
      setUser(null);
      writeCachedUser(null);
    };

    const handleStorageSync = (evt: StorageEvent) => {
      if (evt.key === 'diu_user') {
        setUser(readCachedUser());
      }
    };

    window.addEventListener('diu:auth-expired', handleAuthExpired);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      isMountedRef.current = false;
      window.removeEventListener('diu:auth-expired', handleAuthExpired);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [refreshUser]);

  const login = useCallback(
    async (email: string, password: string) => {
      try {
        const res = await api.post('/auth/login', { email, password });
        if (res.data.success) {
          setUser(res.data.user);
          writeCachedUser(res.data.user);
          showToast(res.data.message || 'Login successful', 'success');
          return { success: true, user: res.data.user as User };
        }
        return { success: false, message: res.data.message || 'Login failed' };
      } catch (err: any) {
        const msg = err.response?.data?.message || 'Login failed. Please check your credentials.';
        showToast(msg, 'error');
        return { success: false, message: msg };
      }
    },
    [showToast]
  );

  const register = useCallback(
    async (formData: any) => {
      try {
        const res = await api.post('/auth/register', formData);
        if (res.data.success) {
          setUser(res.data.user);
          writeCachedUser(res.data.user);
          showToast(res.data.message || 'Registration successful', 'success');
          return { success: true };
        }
        return { success: false, message: res.data.message || 'Registration failed' };
      } catch (err: any) {
        const msg = err.response?.data?.message || 'Registration failed.';
        showToast(msg, 'error');
        return { success: false, message: msg };
      }
    },
    [showToast]
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch (e) {
      console.warn('Logout error ignored:', e);
    } finally {
      setUser(null);
      writeCachedUser(null);
      try {
        localStorage.removeItem('diu_token');
      } catch {
        // Ignore storage failures
      }
      showToast('Logged out of DIU Ride Sharing Portal.', 'info');
    }
  }, [showToast]);

  const updateUser = useCallback((updatedUser: User) => {
    setUser(updatedUser);
    writeCachedUser(updatedUser);
  }, []);

  const roleFlags = useMemo(() => getRoleFlags(user), [user]);

  const contextValue = useMemo(
    () => ({
      user,
      loading,
      login,
      register,
      logout,
      updateUser,
      refreshUser,
      ...roleFlags
    }),
    [user, loading, login, register, logout, updateUser, refreshUser, roleFlags]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
