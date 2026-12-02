import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { IamService } from '../../iam/infrastructure/iam.service';
import { ActorContextService } from './actor-context.service';
import { LanguageService } from './language.service';

/**
 * Attaches Accept-Language and Authorization Bearer JWT (when authenticated)
 * or X-Actor-Id (when IAM enforcement is disabled) to Noxway API requests.
 */
export const actorContextInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/v1') && !req.url.startsWith(environment.apiBaseUrl)) {
    return next(req);
  }

  const actorContext = inject(ActorContextService);
  const languageService = inject(LanguageService);
  const iamService = inject(IamService);
  const router = inject(Router);

  let headers = req.headers.set('Accept-Language', languageService.currentLang());
  const token = iamService.accessToken();
  if (token) {
    headers = headers.set('Authorization', `Bearer ${token}`);
  } else if (!environment.iamEnabled) {
    headers = headers.set('X-Actor-Id', actorContext.activeActorId());
  }

  return next(req.clone({ headers })).pipe(
    catchError((err: HttpErrorResponse) => {
      if (
        err.status === 401 &&
        !req.url.includes('/auth/sign-in') &&
        !req.url.includes('/auth/sign-up') &&
        !req.url.includes('/auth/password-reset')
      ) {
        iamService.clearSession();
        void router.navigateByUrl('/login');
      }
      return throwError(() => err);
    }),
  );
};
