import axios from 'axios';

export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Response interceptor for session expiration
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      // If unauthorized and not on login/register, clear cached UI state and notify AuthContext
      if (
        typeof window !== 'undefined' &&
        !window.location.pathname.includes('/login') &&
        !window.location.pathname.includes('/register')
      ) {
        try {
          localStorage.removeItem('diu_user');
        } catch {
          // Ignore storage access errors in restricted browsers
        }
        window.dispatchEvent(new CustomEvent('diu:auth-expired'));
      }
    }
    return Promise.reject(error);
  }
);

export default api;
