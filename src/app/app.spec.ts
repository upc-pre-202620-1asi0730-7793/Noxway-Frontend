import '@angular/compiler';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRouteSnapshot, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from './app';
import { IamService } from './iam/infrastructure/iam.service';
import { authGuard } from './iam/infrastructure/session.guard';

if (!getTestBed().platform) {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
}

describe('App & Enforced IAM Guard', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('creates the root App component', async () => {
    await resolveComponentResources((url) =>
      Promise.resolve(url.endsWith('.html') ? '<router-outlet />' : ''),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('redirects unauthenticated visitors to /login when IAM is enabled', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const router = TestBed.inject(Router);
    const result = TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/dashboard' } as RouterStateSnapshot),
    );
    expect(result instanceof UrlTree).toBe(true);
    expect(router.serializeUrl(result as UrlTree)).toBe('/login');
  });

  it('allows authenticated workers and routes trusted contacts from /dashboard to /companion/live', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const router = TestBed.inject(Router);
    const iam = TestBed.inject(IamService);
    const httpMock = TestBed.inject(HttpTestingController);

    iam.signIn({ email: 'rosa.paredes@noxway.pe', password: 'NoxwayPreview!2026' }).subscribe();
    httpMock.expectOne('/api/v1/auth/sign-in').flush({
      accountId: '00000000-0000-0000-0000-000000000201',
      email: 'rosa.paredes@noxway.pe',
      fullName: 'Rosa Paredes',
      role: 'TRUSTED_CONTACT',
      accessToken: 'jwt-token',
    });
    httpMock.verify();

    expect(iam.isAuthenticated()).toBe(true);

    const dashboardRedirect = TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/dashboard' } as RouterStateSnapshot),
    );
    expect(router.serializeUrl(dashboardRedirect as UrlTree)).toBe('/companion/live');

    const companionAllowed = TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/companion/live' } as RouterStateSnapshot),
    );
    expect(companionAllowed).toBe(true);
    iam.clearSession();
  });
});
