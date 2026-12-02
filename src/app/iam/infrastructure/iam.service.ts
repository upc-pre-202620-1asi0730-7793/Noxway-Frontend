import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { catchError, Observable, of, tap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { ActorContextService } from '../../shared/infrastructure/actor-context.service';

export interface SecurityStatusResource {
  securityEnabled: boolean;
  mode: string;
  message: string;
}

export interface AuthSessionResource {
  accountId: string;
  email: string;
  fullName: string;
  role: 'WORKER' | 'TRUSTED_CONTACT' | 'MODERATOR' | 'ADMIN' | string;
  accessToken: string;
}

export interface PasswordResetResponse {
  message: string;
  resetToken?: string | null;
}

export interface SignInPayload {
  email: string;
  password: string;
}

export interface SignUpPayload {
  email: string;
  password: string;
  fullName: string;
  phone: string;
  role: 'WORKER' | 'TRUSTED_CONTACT';
  shiftType?: string;
  shiftStart?: string;
  shiftEnd?: string;
  timeZone: string;
}

const AUTH_STORAGE_KEY = 'noxway_auth_session';

/**
 * Full IAM client managing JWT session storage, sign-in, sign-up, sign-out,
 * and password recovery against /api/v1/auth/*.
 */
@Injectable({ providedIn: 'root' })
export class IamService {
  private readonly http = inject(HttpClient);
  private readonly actorContext = inject(ActorContextService);
  private readonly baseUrl = `${environment.apiBaseUrl}/auth`;

  private readonly sessionSignal = signal<AuthSessionResource | null>(this.readStoredSession());

  readonly status = signal<SecurityStatusResource | null>(null);
  readonly session = this.sessionSignal.asReadonly();
  readonly isAuthenticated = computed(() => Boolean(this.sessionSignal()?.accessToken));
  readonly accessToken = computed(() => this.sessionSignal()?.accessToken ?? null);

  constructor() {
    const existing = this.sessionSignal();
    if (existing) {
      this.actorContext.setAuthenticatedActor(existing);
    }
  }

  loadStatus(): Observable<SecurityStatusResource> {
    return this.http.get<SecurityStatusResource>(`${this.baseUrl}/status`).pipe(
      tap((res) => this.status.set(res)),
      catchError(() =>
        of({
          securityEnabled: environment.iamEnabled,
          mode: environment.iamEnabled ? 'ENFORCED' : 'STRUCTURED_PENDING_IMPLEMENTATION',
          message: environment.iamEnabled
            ? 'IAM enforcement flag is active'
            : 'IAM module is structured and deferred.',
        }),
      ),
    );
  }

  signIn(payload: SignInPayload): Observable<AuthSessionResource> {
    return this.http
      .post<AuthSessionResource>(`${this.baseUrl}/sign-in`, payload)
      .pipe(tap((res) => this.persistSession(res)));
  }

  signUp(payload: SignUpPayload): Observable<AuthSessionResource> {
    return this.http
      .post<AuthSessionResource>(`${this.baseUrl}/sign-up`, payload)
      .pipe(tap((res) => this.persistSession(res)));
  }

  signOut(): Observable<unknown> {
    return this.http.post(`${this.baseUrl}/sign-out`, {}).pipe(
      catchError(() => of(null)),
      tap(() => this.clearSession()),
    );
  }

  requestPasswordReset(email: string): Observable<PasswordResetResponse> {
    return this.http.post<PasswordResetResponse>(`${this.baseUrl}/password-reset`, null, {
      params: { email },
    });
  }

  confirmPasswordReset(token: string, newPassword: string): Observable<void> {
    return this.http.post<void>(`${this.baseUrl}/password-reset/confirm`, {
      token,
      newPassword,
    });
  }

  clearSession(): void {
    this.sessionSignal.set(null);
    this.actorContext.clearAuthenticatedActor();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(AUTH_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }

  defaultRouteForRole(role?: string): string {
    if (role === 'TRUSTED_CONTACT') {
      return '/companion/live';
    }
    if (role === 'ADMIN' || role === 'MODERATOR') {
      return '/community';
    }
    return '/dashboard';
  }

  private persistSession(session: AuthSessionResource): void {
    this.sessionSignal.set(session);
    this.actorContext.setAuthenticatedActor(session);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }

  private readStoredSession(): AuthSessionResource | null {
    try {
      if (typeof localStorage === 'undefined') {
        return null;
      }
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<AuthSessionResource>;
      if (parsed?.accountId && parsed?.accessToken && parsed?.role) {
        return {
          accountId: parsed.accountId,
          email: parsed.email ?? '',
          fullName: parsed.fullName ?? parsed.email ?? '',
          role: parsed.role,
          accessToken: parsed.accessToken,
        };
      }
    } catch {
      // Ignore malformed storage entries
    }
    return null;
  }
}
