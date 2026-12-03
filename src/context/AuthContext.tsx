import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    const cached = localStorage.getItem('diu_user');
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch {
        return null;
      }
    }
    return null;
  });
  const [loading, setLoading] = useState<boolean>(true);
  const { showToast } = useToast();

  const refreshUser = async () => {
    try {
      const res = await api.get('/auth/me');
      if (res.data?.success && res.data.user) {
        setUser(res.data.user);
        localStorage.setItem('diu_user', JSON.stringify(res.data.user));
      }
    } catch (err) {
      // Only clear session when the backend explicitly confirms unauthorized/invalid/suspended (401/403)
      if (shouldClearSessionOnAuthCheckError(err)) {
        setUser(null);
        localStorage.removeItem('diu_user');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Sanitize any legacy tokens that may remain in localStorage from previous versions
    localStorage.removeItem('diu_token');
    refreshUser();
  }, []);

  const login = async (email: string, password: string) => {
    try {
      const res = await api.post('/auth/login', { email, password });
      if (res.data.success) {
        setUser(res.data.user);
        localStorage.setItem('diu_user', JSON.stringify(res.data.user));
        showToast(res.data.message || 'Login successful', 'success');
        return { success: true, user: res.data.user as User };
      }
      return { success: false, message: res.data.message || 'Login failed' };
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Login failed. Please check your credentials.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }
  };

  const register = async (formData: any) => {
    try {
      const res = await api.post('/auth/register', formData);
      if (res.data.success) {
        setUser(res.data.user);
        localStorage.setItem('diu_user', JSON.stringify(res.data.user));
        showToast(res.data.message || 'Registration successful', 'success');
        return { success: true };
      }
      return { success: false, message: res.data.message || 'Registration failed' };
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Registration failed.';
      showToast(msg, 'error');
      return { success: false, message: msg };
    }
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch (e) {
      console.warn('Logout error ignored:', e);
    } finally {
      setUser(null);
      localStorage.removeItem('diu_user');
      localStorage.removeItem('diu_token');
      showToast('Logged out of DIU Ride Sharing Portal.', 'info');
    }
  };

  const updateUser = (updatedUser: User) => {
    setUser(updatedUser);
    localStorage.setItem('diu_user', JSON.stringify(updatedUser));
  };

  const { isAdmin, isStudent, isApprovedDriver, isPendingDriver } = getRoleFlags(user);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        register,
        logout,
        updateUser,
        refreshUser,
        isAdmin,
        isStudent,
        isApprovedDriver,
        isPendingDriver
      }}
    >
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
