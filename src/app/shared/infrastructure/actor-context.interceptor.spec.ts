import '@angular/compiler';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IamService } from '../../iam/infrastructure/iam.service';
import { actorContextInterceptor } from './actor-context.interceptor';
import { LanguageService } from './language.service';

if (!getTestBed().platform) {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
}

describe('actorContextInterceptor', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('attaches Authorization Bearer JWT and Accept-Language headers to /api/v1 requests', () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([actorContextInterceptor])),
        provideHttpClientTesting(),
      ],
    });

    const http = TestBed.inject(HttpClient);
    const httpMock = TestBed.inject(HttpTestingController);
    const iam = TestBed.inject(IamService);
    const languageService = TestBed.inject(LanguageService);

    iam.signIn({ email: 'admin@noxway.test', password: 'NoxwayAdmin!2026' }).subscribe();
    httpMock.expectOne('/api/v1/auth/sign-in').flush({
      accountId: '00000000-0000-0000-0000-000000000901',
      email: 'admin@noxway.test',
      fullName: 'Noxway Administrator',
      role: 'ADMIN',
      accessToken: 'jwt-admin-token',
    });

    languageService.setLanguage('en');

    http.get('/api/v1/accounts/me').subscribe();

    const req = httpMock.expectOne('/api/v1/accounts/me');
    expect(req.request.headers.get('Authorization')).toBe('Bearer jwt-admin-token');
    expect(req.request.headers.has('X-Actor-Id')).toBe(false);
    expect(req.request.headers.get('Accept-Language')).toBe('en');
    req.flush({});
    iam.clearSession();
    httpMock.verify();
  });

  it('does not attach Authorization or X-Actor-Id to external URLs', () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([actorContextInterceptor])),
        provideHttpClientTesting(),
      ],
    });

    const http = TestBed.inject(HttpClient);
    const httpMock = TestBed.inject(HttpTestingController);

    http.get('https://example.org/data').subscribe();

    const req = httpMock.expectOne('https://example.org/data');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.has('X-Actor-Id')).toBe(false);
    req.flush({});
    httpMock.verify();
  });
});
