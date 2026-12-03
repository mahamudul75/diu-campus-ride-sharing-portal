import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.tsx';
import Spinner from './Spinner.tsx';
import { isDbFlagTrue } from '../utils/boolean.ts';
import { resolveRouteAccessRedirect } from '../utils/roleAccess.ts';

interface ProtectedRouteProps {
  children: React.ReactNode;
  requireAdmin?: boolean;
  requireStudent?: boolean;
  requireDriver?: boolean;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  requireAdmin = false,
  requireStudent = false,
  requireDriver = false
}) => {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3">
        <Spinner size="lg" />
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
          Verifying DIU portal session...
        </p>
      </div>
    );
  }

  if (user && isDbFlagTrue(user.is_blocked)) {
    return (
      <div className="max-w-md mx-auto my-16 p-8 bg-rose-50 border border-rose-200 rounded-2xl text-center">
        <h2 className="text-lg font-bold text-rose-900 mb-2">Account Suspended</h2>
        <p className="text-xs text-rose-700 leading-relaxed mb-4">
          Your DIU Ride Sharing account has been suspended by the campus proctor office. Please
          contact transport administration at <span className="font-mono">rideshare@diu.edu.bd</span>.
        </p>
      </div>
    );
  }

  const redirectTarget = resolveRouteAccessRedirect({
    user,
    pathname: location.pathname,
    requireAdmin,
    requireStudent,
    requireDriver
  });

  if (redirectTarget) {
    return <Navigate to={redirectTarget} replace />;
  }

  return <>{children}</>;
};

export default ProtectedRoute;
