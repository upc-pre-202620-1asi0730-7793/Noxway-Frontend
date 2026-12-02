import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { environment } from '../../../environments/environment';
import { IamService } from './iam.service';

/**
 * Enforces JWT session authentication when {@code environment.iamEnabled} is true.
 * Redirects unauthenticated visitors to {@code /login} and steers Trusted Contacts
 * away from the worker-only {@code /dashboard} root toward {@code /companion/live}.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  if (!environment.iamEnabled) {
    return true;
  }
  const iam = inject(IamService);
  const router = inject(Router);
  if (!iam.isAuthenticated()) {
    return router.createUrlTree(['/login']);
  }
  const role = iam.session()?.role;
  const url = (state?.url ?? '').split('?')[0];
  if (role === 'TRUSTED_CONTACT' && (url === '' || url === '/' || url === '/dashboard')) {
    return router.createUrlTree(['/companion/live']);
  }
  return true;
};

/**
 * Prevents authenticated users from re-opening the login or registration screen.
 */
export const guestGuard: CanActivateFn = () => {
  if (!environment.iamEnabled) {
    return true;
  }
  const iam = inject(IamService);
  const router = inject(Router);
  if (iam.isAuthenticated()) {
    return router.createUrlTree([iam.defaultRouteForRole(iam.session()?.role)]);
  }
  return true;
};

export const requireSession: CanActivateFn = authGuard;
export const requireDemo: CanActivateFn = authGuard;
