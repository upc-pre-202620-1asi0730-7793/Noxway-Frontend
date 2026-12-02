import '@angular/compiler';
import { signal } from '@angular/core';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Benefits } from './benefits';
import { SubscriptionsService } from '../../../infrastructure/subscriptions.service';
import { ActorContextService } from '../../../../shared/infrastructure/actor-context.service';
import { LanguageService } from '../../../../shared/infrastructure/language.service';
import { NotificationToastService } from '../../../../shared/infrastructure/notification-toast.service';
import {
  PlanResource,
  SubscriptionResource,
  PaymentTransactionResource,
  SimulatedCheckoutReceipt,
} from '../../../domain/model/collective-benefit.entity';

if (!getTestBed().platform)
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
const plan = { id: 'pro', name: 'Centinela Pro', active: true, monthlyPrice: 12 } as PlanResource;
const sub = (id: string, status: string) =>
  ({
    id,
    planId: 'pro',
    planName: 'Centinela Pro',
    status,
    owner: true,
    monthlyPrice: 12,
    endsAt: '2099-01-01',
  }) as SubscriptionResource;
const payment = (id: string, subscriptionId: string) =>
  ({
    id,
    subscriptionId,
    status: 'PENDING',
    reference: 'PENDING-internal-id',
  }) as PaymentTransactionResource;

describe('Simplified plans and payments', () => {
  afterEach(() => TestBed.resetTestingModule());
  function setup(admin = false) {
    const service = {
      simulateCheckout: vi.fn((_planId: string, _method: string, _requestId: string) =>
        of({
          subscriptionId: 'new',
          planName: 'Centinela Pro',
          amount: 12,
          method: 'YAPE',
          currency: 'PEN',
          reference: 'SIM-test',
          endsAt: '2099-01-01',
        } as SimulatedCheckoutReceipt),
      ),
      subscribe: vi.fn(() => of(sub('new', 'PENDING_PAYMENT'))),
      confirmOfflinePayment: vi.fn(() => of({})),
      rejectPayment: vi.fn(() => of({})),
      requestPayment: vi.fn(() => of({})),
      cancelSubscription: vi.fn(() => of({})),
    };
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
    TestBed.configureTestingModule({
      imports: [Benefits],
      providers: [
        { provide: SubscriptionsService, useValue: service },
        { provide: ActorContextService, useValue: { revision: signal(0), isAdmin: () => admin } },
        { provide: LanguageService, useValue: { ui: (s: string) => s, code: (s: string) => s } },
        { provide: NotificationToastService, useValue: toast },
      ],
    });
    const view = TestBed.runInInjectionContext(() => new Benefits());
    vi.spyOn(view, 'loadAll').mockImplementation(() => {});
    view.loading.set(false);
    return { view, service, toast };
  }

  it('separates cancelled subscriptions and their pending payments without changing their stored status', () => {
    const { view } = setup();
    view.subscriptions.set([
      sub('active', 'ACTIVE'),
      sub('waiting', 'PENDING_PAYMENT'),
      sub('old', 'CANCELLED'),
    ]);
    view.payments.set([
      payment('p1', 'waiting'),
      payment('p2', 'old'),
      payment('p3', 'other-worker'),
    ]);
    expect(view.currentSubscriptions().map((s) => s.id)).toEqual(['active', 'waiting']);
    expect(view.subscriptionHistory().map((s) => s.id)).toEqual(['old']);
    expect(view.pendingPayments().map((p) => p.id)).toEqual(['p1', 'p3']);
    expect(view.paymentHistory()[0].status).toBe('PENDING');
    expect(view.paymentReference(view.payments()[0])).toBe('');
  });

  it('selects a plan without creating a subscription and prevents duplicate pending plans', () => {
    const { view, service } = setup();
    view.selectedPlan.set(plan);
    expect(service.subscribe).not.toHaveBeenCalled();
    view.subscriptions.set([sub('pending', 'PENDING_PAYMENT')]);
    view.subscribePlan(plan);
    expect(service.subscribe).not.toHaveBeenCalled();
    expect(view.planAction(plan)).toBe('Solicitud pendiente');
    view.subscriptions.set([]);
    view.subscribePlan(plan);
    expect(service.subscribe).toHaveBeenCalledExactlyOnceWith('pro');
    expect(view.selectedPlan()).toBeNull();
  });

  it.each(['YAPE', 'PLIN', 'CARD'] as const)(
    'requires review before a %s simulated purchase and shows its receipt',
    (method) => {
      const { view, service } = setup();
      view.simulationEnabled.set(true);
      view.choosePlan(plan);
      view.confirmSimulatedCheckout();
      expect(service.simulateCheckout).not.toHaveBeenCalled();
      view.choosePaymentMethod(method);
      view.confirmSimulatedCheckout();
      expect(service.simulateCheckout).not.toHaveBeenCalled();
      if (method === 'CARD')
        view.card = {
          holder: 'Ana Perez',
          number: '1234 5678 9012 3456',
          expiry: '12/30',
          cvv: '123',
        };
      view.reviewCheckout();
      view.confirmSimulatedCheckout();
      expect(service.simulateCheckout).toHaveBeenCalledExactlyOnceWith(
        'pro',
        method,
        expect.any(String),
      );
      expect(service.subscribe).not.toHaveBeenCalled();
      expect(view.checkoutReceipt()?.subscriptionId).toBe('new');
      expect(view.selectedPlan()).toBeNull();
      expect(view.loadAll).toHaveBeenCalled();
    },
  );

  it('blocks double clicks and retries a failed checkout with the same request ID', () => {
    const { view, service } = setup();
    const response = new Subject<SimulatedCheckoutReceipt>();
    service.simulateCheckout.mockReturnValue(response);
    view.simulationEnabled.set(true);
    view.choosePlan(plan);
    view.choosePaymentMethod('YAPE');
    view.reviewCheckout();
    view.confirmSimulatedCheckout();
    view.confirmSimulatedCheckout();
    expect(service.simulateCheckout).toHaveBeenCalledTimes(1);
    response.error(new Error('connection lost'));
    expect(view.busy()).toBe(false);
    expect(view.checkoutReceipt()).toBeNull();
    expect(view.checkoutError()).not.toBe('');
    view.confirmSimulatedCheckout();
    expect(service.simulateCheckout.mock.calls[1]).toEqual(service.simulateCheckout.mock.calls[0]);
  });

  it('leaves subscriptions unchanged when checkout is cancelled and keeps free activation separate', () => {
    const { view, service } = setup();
    view.simulationEnabled.set(true);
    view.choosePlan(plan);
    view.choosePaymentMethod('CARD');
    view.selectedPlan.set(null);
    view.confirmSimulatedCheckout();
    expect(service.simulateCheckout).not.toHaveBeenCalled();
    view.subscribePlan(plan);
    expect(service.subscribe).not.toHaveBeenCalled();
    view.subscribePlan({ ...plan, monthlyPrice: 0 });
    expect(service.subscribe).toHaveBeenCalledOnce();
  });

  it('renders method selection, review and confirmation with editable test card details', () => {
    const { service } = setup();
    const fixture = TestBed.createComponent(Benefits);
    const view = fixture.componentInstance;
    vi.spyOn(view, 'loadAll').mockImplementation(() => {});
    view.loading.set(false);
    fixture.detectChanges();
    view.simulationEnabled.set(true);
    view.choosePlan(plan);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const radios = el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.length).toBe(3);
    expect(el.querySelector('input:not([type="radio"])')).toBeNull();
    radios[2].click();
    fixture.detectChanges();
    const button = (text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      )!;
    expect(button('Continuar').disabled).toBe(true);
    const fields = el.querySelectorAll<HTMLInputElement>('.nx-card-fields input');
    for (const [index, value] of ['Ana Perez', '1234 5678 9012 3456', '12/30', '123'].entries()) {
      fields[index].value = value;
      fields[index].dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
    expect(button('Continuar').disabled).toBe(false);
    button('Continuar').click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Tarjeta');
    expect(el.textContent).toContain('Resumen de compra');
    expect(el.textContent).toContain('IGV incluido (18 %)');
    expect(el.textContent).toContain('S/ 1.83');
    expect(view.includedIgv(25)).toBe(3.81);
    expect(view.card.number).toBe('');
    expect(service.simulateCheckout).not.toHaveBeenCalled();
    button('Confirmar pago').click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Compra completada');
  });

  it('keeps payment references separate and blocks repeated confirmations while sending', () => {
    const { view, service } = setup(true);
    const response = new Subject<{}>();
    service.confirmOfflinePayment.mockReturnValue(response);
    view.offlineReferences = { first: ' YAPE-123 ', second: 'PLIN-456' };
    view.confirmOffline('first');
    view.confirmOffline('first');
    expect(service.confirmOfflinePayment).toHaveBeenCalledExactlyOnceWith('first', 'YAPE-123');
    response.next({});
    response.complete();
    expect(view.offlineReferences['first']).toBeUndefined();
    expect(view.offlineReferences['second']).toBe('PLIN-456');
    expect(view.busy()).toBe(false);
  });

  it('does not permit worker payment approval or rejection', () => {
    const { view, service } = setup();
    view.offlineReferences = { p: 'YAPE-123' };
    view.confirmOffline('p');
    view.rejectPayment('p');
    expect(service.confirmOfflinePayment).not.toHaveBeenCalled();
    expect(service.rejectPayment).not.toHaveBeenCalled();
  });

  it('retains the receipt and allows retry after a failed confirmation', () => {
    const { view, service, toast } = setup(true);
    service.confirmOfflinePayment.mockReturnValue(throwError(() => new Error('offline')));
    view.offlineReferences = { p: 'YAPE-123' };
    view.confirmOffline('p');
    expect(view.busy()).toBe(false);
    expect(view.offlineReferences['p']).toBe('YAPE-123');
    expect(toast.error).toHaveBeenCalled();
  });

  it('shows workers a closed history and no payment approval fields', () => {
    setup();
    const fixture = TestBed.createComponent(Benefits);
    const view = fixture.componentInstance;
    vi.spyOn(view, 'loadAll').mockImplementation(() => {});
    view.loading.set(false);
    view.subscriptions.set([sub('old', 'CANCELLED')]);
    view.payments.set([payment('pending', 'new')]);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('Mis solicitudes de pago');
    expect(element.querySelector('input[id^="reference-"]')).toBeNull();
    expect(element.querySelector('details')?.open).toBe(false);
    const navigation = element.querySelectorAll<HTMLButtonElement>('nav button');
    navigation[1].click();
    fixture.detectChanges();
    expect(element.textContent).toContain('Beneficios Colectivos');
    expect(element.textContent).not.toContain('Mis solicitudes de pago');
  });
});
