import '@angular/compiler';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActorContextService } from '../../shared/infrastructure/actor-context.service';
import { IamService } from './iam.service';

if (!getTestBed().platform) {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
}

describe('IamService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('loads /api/v1/auth/status and updates status signal', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    const service = TestBed.inject(IamService);
    const httpMock = TestBed.inject(HttpTestingController);

    let receivedMode = '';
    service.loadStatus().subscribe((res) => {
      receivedMode = res.mode;
    });

    const req = httpMock.expectOne('/api/v1/auth/status');
    expect(req.request.method).toBe('GET');
    req.flush({
      securityEnabled: true,
      mode: 'ENFORCED',
      message: 'IAM enforcement flag is active',
    });

    expect(receivedMode).toBe('ENFORCED');
    expect(service.status()?.securityEnabled).toBe(true);
    httpMock.verify();
  });

  it('persists JWT session on signIn, updates ActorContextService, and clears on signOut', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    const service = TestBed.inject(IamService);
    const actorContext = TestBed.inject(ActorContextService);
    const httpMock = TestBed.inject(HttpTestingController);

    service.signIn({ email: 'jorge.huaman@noxway.pe', password: 'NoxwayPreview!2026' }).subscribe();
    const signInReq = httpMock.expectOne('/api/v1/auth/sign-in');
    expect(signInReq.request.method).toBe('POST');
    signInReq.flush({
      accountId: '00000000-0000-0000-0000-000000000101',
      email: 'jorge.huaman@noxway.pe',
      fullName: 'Jorge Luis Huamán',
      role: 'WORKER',
      accessToken: 'jwt-12345',
    });

    expect(service.isAuthenticated()).toBe(true);
    expect(service.accessToken()).toBe('jwt-12345');
    expect(actorContext.activeActorId()).toBe('00000000-0000-0000-0000-000000000101');

    service.signOut().subscribe();
    const signOutReq = httpMock.expectOne('/api/v1/auth/sign-out');
    expect(signOutReq.request.method).toBe('POST');
    signOutReq.flush(null);

    expect(service.isAuthenticated()).toBe(false);
    expect(service.accessToken()).toBeNull();
    httpMock.verify();
  });
});
