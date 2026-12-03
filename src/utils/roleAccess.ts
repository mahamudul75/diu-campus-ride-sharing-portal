import { User } from '../types/index.ts';
import { getSafeRedirectPath } from './validators.ts';

export interface RoleFlags {
  isAdmin: boolean;
  isStudent: boolean;
  isApprovedDriver: boolean;
  isPendingDriver: boolean;
}

export function getRoleFlags(user: Pick<User, 'role' | 'driver_status'> | null | undefined): RoleFlags {
  const isAdmin = user?.role === 'admin';
  const isStudent = user?.role === 'student';
  const isApprovedDriver = isStudent && user?.driver_status === 'approved';
  const isPendingDriver = isStudent && user?.driver_status === 'pending';

  return {
    isAdmin,
    isStudent,
    isApprovedDriver,
    isPendingDriver
  };
}

export function resolvePostLoginRedirect(
  user: Pick<User, 'role' | 'driver_status'> | null | undefined,
  rawRedirect: string | null | undefined
): string {
  const flags = getRoleFlags(user);
  if (flags.isAdmin) {
    const safeAdminCandidate = getSafeRedirectPath(rawRedirect, '/admin');
    return safeAdminCandidate === '/admin' || safeAdminCandidate.startsWith('/admin/')
      ? safeAdminCandidate
      : '/admin';
  }

  const safeStudentCandidate = getSafeRedirectPath(rawRedirect, '/dashboard');
  if (safeStudentCandidate === '/admin' || safeStudentCandidate.startsWith('/admin/')) {
    return '/dashboard';
  }
  return safeStudentCandidate;
}

export interface RouteAccessOptions {
  user: Pick<User, 'role' | 'driver_status' | 'is_blocked'> | null | undefined;
  pathname: string;
  requireAdmin?: boolean;
  requireStudent?: boolean;
  requireDriver?: boolean;
}

export function resolveRouteAccessRedirect({
  user,
  pathname,
  requireAdmin = false,
  requireStudent = false,
  requireDriver = false
}: RouteAccessOptions): string | null {
  if (!user) {
    return `/login?redirect=${encodeURIComponent(pathname || '/')}`;
  }

  const flags = getRoleFlags(user);

  if (requireAdmin && !flags.isAdmin) {
    return '/dashboard';
  }

  if ((requireStudent || requireDriver) && flags.isAdmin) {
    return '/admin';
  }

  if (requireStudent && !flags.isStudent) {
    return '/dashboard';
  }

  if (requireDriver && !flags.isApprovedDriver) {
    return '/become-driver';
  }

  return null;
}
