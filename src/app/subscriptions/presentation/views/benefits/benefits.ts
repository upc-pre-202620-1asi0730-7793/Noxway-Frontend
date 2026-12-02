import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EMPTY, catchError, expand, finalize, forkJoin, of, reduce } from 'rxjs';
import {
  BenefitClaimResource,
  CollectiveBenefitResource,
  PaymentTransactionResource,
  PlanResource,
  SimulatedCheckoutReceipt,
  SimulatedPaymentMethod,
  ReferralRewardResource,
  SubscriptionInvitationResource,
  SubscriptionMemberResource,
  SubscriptionResource,
} from '../../../domain/model/collective-benefit.entity';
import { SubscriptionsService } from '../../../infrastructure/subscriptions.service';
import { ActorContextService } from '../../../../shared/infrastructure/actor-context.service';
import { LanguageService } from '../../../../shared/infrastructure/language.service';
import { NotificationToastService } from '../../../../shared/infrastructure/notification-toast.service';
import { extractProblemMessage } from '../../../../shared/infrastructure/problem-detail.util';

@Component({
  selector: 'app-benefits',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './benefits.html',
  styleUrl: './benefits.css',
})
export class Benefits {
  private readonly subService = inject(SubscriptionsService);
  private readonly toast = inject(NotificationToastService);
  readonly actorContext = inject(ActorContextService);
  readonly languageService = inject(LanguageService);

  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly section = signal<'plans' | 'benefits' | 'family'>('plans');
  readonly selectedPlan = signal<PlanResource | null>(null);
  readonly simulationEnabled = signal(false);
  readonly paymentMethod = signal<SimulatedPaymentMethod | null>(null);
  readonly checkoutStep = signal<'method' | 'review'>('method');
  readonly checkoutError = signal('');
  readonly checkoutReceipt = signal<SimulatedCheckoutReceipt | null>(null);
  readonly paymentMethods: SimulatedPaymentMethod[] = ['YAPE', 'PLIN', 'CARD'];
  card = { holder: '', number: '', expiry: '', cvv: '' };
  private checkoutRequestId = '';
  readonly cancelTarget = signal<string | null>(null);
  readonly currentSubscriptions = computed(() =>
    this.subscriptions().filter(
      (sub) => sub.status === 'ACTIVE' || sub.status === 'PENDING_PAYMENT',
    ),
  );
  readonly subscriptionHistory = computed(() =>
    this.subscriptions().filter(
      (sub) => sub.status !== 'ACTIVE' && sub.status !== 'PENDING_PAYMENT',
    ),
  );
  readonly pendingPayments = computed(() =>
    this.payments().filter((pay) => pay.status === 'PENDING' && !this.isCancelledPayment(pay)),
  );
  readonly paymentHistory = computed(() =>
    this.payments().filter((pay) => pay.status !== 'PENDING' || this.isCancelledPayment(pay)),
  );

  readonly plans = signal<PlanResource[]>([]);
  readonly subscriptions = signal<SubscriptionResource[]>([]);
  readonly payments = signal<PaymentTransactionResource[]>([]);
  readonly benefits = signal<CollectiveBenefitResource[]>([]);
  readonly claims = signal<BenefitClaimResource[]>([]);
  readonly myReferralCode = signal<string>('');
  readonly rewards = signal<ReferralRewardResource[]>([]);
  readonly invitations = signal<SubscriptionInvitationResource[]>([]);
  readonly familyMembers = signal<SubscriptionMemberResource[]>([]);

  readonly ownedFamilySub = computed(
    () =>
      this.subscriptions().find(
        (sub) => sub.planCode === 'FAMILY_CREW' && sub.status === 'ACTIVE' && sub.owner,
      ) ?? null,
  );

  offlineReferences: Record<string, string> = {};
  inviteWorkerEmail = '';
  referralCodeInput = '';

  constructor() {
    effect(() => {
      this.actorContext.revision();
      this.clearCard();
      this.selectedPlan.set(null);
      this.checkoutReceipt.set(null);
      this.paymentMethod.set(null);
      this.checkoutError.set('');
      this.cancelTarget.set(null);
      this.offlineReferences = {};
      untracked(() => this.loadAll());
    });
  }

  loadAll(): void {
    this.loading.set(true);
    const showAllPayments = this.actorContext.isAdmin();

    forkJoin({
      simulation: this.subService
        .getSimulationAvailability()
        .pipe(catchError(() => of({ enabled: false }))),
      plans: this.subService.getPlans().pipe(catchError(() => of([]))),
      subscriptions: this.subService.getMySubscriptions().pipe(catchError(() => of([]))),
      payments: this.subService.getPayments(0, 25, showAllPayments).pipe(
        expand((page) =>
          page.items.length > 0 && (page.page + 1) * page.size < page.total
            ? this.subService.getPayments(page.page + 1, 25, showAllPayments)
            : EMPTY,
        ),
        reduce((items, page) => [...items, ...page.items], [] as PaymentTransactionResource[]),
        catchError(() => of([])),
      ),
      benefits: this.subService.getBenefits().pipe(catchError(() => of([]))),
      claims: this.subService.getMyClaims().pipe(catchError(() => of([]))),
      referralCode: this.subService.getReferralCode().pipe(catchError(() => of(null))),
      rewards: this.subService.getReferralRewards().pipe(catchError(() => of([]))),
      invitations: this.subService.getInvitations().pipe(catchError(() => of([]))),
    }).subscribe((res) => {
      this.simulationEnabled.set(res.simulation.enabled);
      this.plans.set(res.plans);
      this.subscriptions.set(res.subscriptions);
      this.payments.set(res.payments);
      this.benefits.set(res.benefits);
      this.claims.set(res.claims);
      this.myReferralCode.set(res.referralCode?.code ?? '');
      this.rewards.set(res.rewards);
      this.invitations.set(res.invitations);

      const familyOwnerSub = res.subscriptions.find(
        (sub) => sub.planCode === 'FAMILY_CREW' && sub.status === 'ACTIVE' && sub.owner,
      );
      if (familyOwnerSub) {
        this.subService
          .getMembers(familyOwnerSub.id)
          .pipe(catchError(() => of([])))
          .subscribe((members) => this.familyMembers.set(members));
      } else {
        this.familyMembers.set([]);
      }
      this.loading.set(false);
    });
  }

  subscribePlan(plan: PlanResource): void {
    if (this.busy() || this.loading() || this.planUnavailable(plan)) return;
    if (this.simulationEnabled() && plan.monthlyPrice > 0) return;
    this.busy.set(true);
    this.subService.subscribe(plan.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.selectedPlan.set(null);
        this.toast.success(`Suscripción ${plan.name} creada`);
        this.loadAll();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(extractProblemMessage(err, 'No se pudo crear suscripción.'));
      },
    });
  }

  choosePlan(plan: PlanResource): void {
    if (this.busy() || this.loading() || this.planUnavailable(plan)) return;
    this.clearCard();
    this.selectedPlan.set(plan);
    this.paymentMethod.set(null);
    this.checkoutStep.set('method');
    this.checkoutError.set('');
    this.checkoutReceipt.set(null);
    this.checkoutRequestId = crypto.randomUUID();
  }

  choosePaymentMethod(method: SimulatedPaymentMethod): void {
    if (this.busy()) return;
    this.clearCard();
    this.paymentMethod.set(method);
    this.checkoutError.set('');
    this.checkoutRequestId = crypto.randomUUID();
  }

  clearCard(): void {
    this.card = { holder: '', number: '', expiry: '', cvv: '' };
  }

  cardIsValid(): boolean {
    return (
      this.card.holder.trim().length >= 2 &&
      /^\d{13,19}$/.test(this.card.number.replace(/ /g, '')) &&
      /^(0[1-9]|1[0-2])\/\d{2}$/.test(this.card.expiry) &&
      /^\d{3,4}$/.test(this.card.cvv)
    );
  }

  reviewCheckout(): void {
    if (this.busy() || !this.selectedPlan() || !this.paymentMethod()) return;
    if (this.paymentMethod() === 'CARD' && !this.cardIsValid()) return;
    this.clearCard();
    this.checkoutStep.set('review');
  }

  includedIgv(total: number): number {
    return Math.round((Math.round(total * 100) * 18) / 118) / 100;
  }

  paymentMethodLabel(method: SimulatedPaymentMethod): string {
    return method === 'CARD'
      ? this.languageService.ui('Tarjeta')
      : method === 'YAPE'
        ? 'Yape'
        : 'Plin';
  }

  confirmSimulatedCheckout(): void {
    const plan = this.selectedPlan();
    const method = this.paymentMethod();
    if (
      this.busy() ||
      this.loading() ||
      !this.simulationEnabled() ||
      !plan ||
      !method ||
      this.checkoutStep() !== 'review' ||
      !this.checkoutRequestId ||
      this.planUnavailable(plan)
    )
      return;
    this.busy.set(true);
    this.checkoutError.set('');
    this.subService
      .simulateCheckout(plan.id, method, this.checkoutRequestId)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (receipt) => {
          this.checkoutReceipt.set(receipt);
          this.selectedPlan.set(null);
          this.toast.success(this.languageService.ui('Compra completada. Tu plan está activo.'));
          this.loadAll();
        },
        error: () => {
          this.checkoutError.set(
            this.languageService.ui(
              'No se pudo confirmar la compra. Puedes reintentar o actualizar para consultar el estado de tu plan.',
            ),
          );
        },
      });
  }

  requestPayment(subId: string): void {
    if (this.busy() || this.loading() || this.hasPendingPayment(subId)) return;
    this.busy.set(true);
    this.subService
      .requestPayment(subId)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.toast.success(this.languageService.ui('Orden de pago offline generada.'));
          this.loadAll();
        },
        error: (err) => this.toast.error(extractProblemMessage(err, 'Error al solicitar pago.')),
      });
  }

  cancelSub(subId: string): void {
    if (this.busy() || this.loading()) return;
    this.busy.set(true);
    this.subService
      .cancelSubscription(subId)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.cancelTarget.set(null);
          this.toast.info(this.languageService.ui('Suscripción cancelada.'));
          this.loadAll();
        },
        error: (err) => this.toast.error(extractProblemMessage(err, 'Error al cancelar.')),
      });
  }

  hasPendingPayment(subscriptionId: string): boolean {
    return this.payments().some(
      (pay) => pay.subscriptionId === subscriptionId && pay.status === 'PENDING',
    );
  }

  confirmOffline(paymentId: string): void {
    if (!this.actorContext.isAdmin() || this.busy() || this.loading()) return;
    const reference = (this.offlineReferences[paymentId] ?? '').trim();
    if (!reference) {
      this.toast.error(
        this.languageService.ui('Ingresa una referencia única de comprobante (ej. YAPE-987654).'),
      );
      return;
    }

    this.busy.set(true);
    this.subService
      .confirmOfflinePayment(paymentId, reference)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          delete this.offlineReferences[paymentId];
          this.toast.success(this.languageService.ui('Pago offline confirmado y plan activado.'));
          this.loadAll();
        },
        error: (err) => this.toast.error(extractProblemMessage(err, 'Solo Admin confirma pagos.')),
      });
  }

  rejectPayment(paymentId: string): void {
    if (!this.actorContext.isAdmin() || this.busy() || this.loading()) return;
    this.busy.set(true);
    this.subService
      .rejectPayment(paymentId)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.toast.info(this.languageService.ui('Pago rechazado.'));
          this.loadAll();
        },
        error: (err) => this.toast.error(extractProblemMessage(err, 'Solo Admin rechaza pagos.')),
      });
  }

  isCancelledPayment(payment: PaymentTransactionResource): boolean {
    return this.subscriptions().some(
      (sub) => sub.id === payment.subscriptionId && sub.status === 'CANCELLED',
    );
  }

  planUnavailable(plan: PlanResource): boolean {
    return (
      !plan.active ||
      this.currentSubscriptions().some(
        (sub) =>
          (sub.planId === plan.id && sub.status === 'PENDING_PAYMENT') ||
          (sub.status === 'ACTIVE' &&
            new Date(sub.endsAt).getTime() > Date.now() &&
            (sub.planId === plan.id || sub.monthlyPrice > 0 || plan.monthlyPrice === 0)),
      )
    );
  }

  planAction(plan: PlanResource): string {
    if (
      this.currentSubscriptions().some(
        (sub) => sub.planId === plan.id && sub.status === 'PENDING_PAYMENT',
      )
    ) {
      return 'Solicitud pendiente';
    }
    if (
      this.currentSubscriptions().some(
        (sub) =>
          sub.planId === plan.id &&
          sub.status === 'ACTIVE' &&
          new Date(sub.endsAt).getTime() > Date.now(),
      )
    )
      return 'Plan actual';
    return this.planUnavailable(plan) ? 'No disponible' : 'Elegir plan';
  }

  paymentReference(payment: PaymentTransactionResource): string {
    return payment.reference?.startsWith('PENDING-') ? '' : payment.reference;
  }

  claimBenefit(benefitId: string): void {
    this.subService.claimBenefit(benefitId).subscribe({
      next: (claim) => {
        this.toast.success(`Cupón generado: ${claim.code}`);
        this.loadAll();
      },
      error: (err) =>
        this.toast.error(extractProblemMessage(err, 'Tu plan actual no incluye este beneficio.')),
    });
  }

  inviteCrewMember(): void {
    const sub = this.ownedFamilySub();
    if (!sub || !this.inviteWorkerEmail.trim()) return;

    this.subService.inviteMember(sub.id, this.inviteWorkerEmail.trim()).subscribe({
      next: () => {
        this.inviteWorkerEmail = '';
        this.toast.success(this.languageService.ui('Trabajador invitado al grupo familiar.'));
        this.loadAll();
      },
      error: (err) => this.toast.error(extractProblemMessage(err, 'No se pudo invitar.')),
    });
  }

  removeCrewMember(memberId: string): void {
    this.subService.removeMember(memberId).subscribe({
      next: () => {
        this.toast.info(this.languageService.ui('Miembro removido.'));
        this.loadAll();
      },
      error: (err) => this.toast.error(extractProblemMessage(err, 'Error al remover miembro.')),
    });
  }

  respondInvitation(id: string, accept: boolean): void {
    const req$ = accept
      ? this.subService.acceptInvitation(id)
      : this.subService.rejectInvitation(id);
    req$.subscribe({
      next: () => {
        this.toast.success(accept ? 'Invitación aceptada' : 'Invitación rechazada');
        this.loadAll();
      },
      error: (err) => this.toast.error(extractProblemMessage(err, 'Error procesando invitación.')),
    });
  }

  applyReferralCode(): void {
    const code = this.referralCodeInput.trim();
    if (!code) return;

    this.subService.useReferralCode(code).subscribe({
      next: () => {
        this.referralCodeInput = '';
        this.toast.success(this.languageService.ui('Código de referido aplicado.'));
        this.loadAll();
      },
      error: (err) =>
        this.toast.error(extractProblemMessage(err, 'Código inválido o ya utilizado.')),
    });
  }

  redeemReward(rewardId: string): void {
    this.subService.redeemReward(rewardId).subscribe({
      next: () => {
        this.toast.success(this.languageService.ui('Recompensa de días extra canjeada.'));
        this.loadAll();
      },
      error: (err) => this.toast.error(extractProblemMessage(err, 'Error al canjear recompensa.')),
    });
  }
}
