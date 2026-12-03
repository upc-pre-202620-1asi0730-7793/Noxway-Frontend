import { latLng } from 'leaflet';
import { JourneyRoute, formatJourneyDuration } from './journey-route';
import { CommonModule } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { catchError, finalize, forkJoin, of, timeout } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommunityService } from '../../../../community/infrastructure/community.service';
import { RouteRatingResource } from '../../../../community/domain/model/service-point.entity';
import {
  ReportCoordinates,
  ReportLocation,
} from '../../../../community/presentation/components/report-location/report-location';
import {
  CommuteResource,
  EmergencySeverity,
  SafetyIncidentResource,
  TelemetryPingResource,
} from '../../../domain/model/commute.entity';
import { CommuteService } from '../../../infrastructure/commute.service';
import { ActorContextService } from '../../../../shared/infrastructure/actor-context.service';
import { LanguageService } from '../../../../shared/infrastructure/language.service';
import { NotificationToastService } from '../../../../shared/infrastructure/notification-toast.service';
import { extractProblemMessage } from '../../../../shared/infrastructure/problem-detail.util';

@Component({
  selector: 'app-journey',
  standalone: true,
  imports: [CommonModule, FormsModule, ReportLocation, JourneyRoute],
  templateUrl: './journey.html',
  styleUrl: './journey.css',
})
export class Journey {
  private readonly router = inject(Router);
  private readonly commuteService = inject(CommuteService);
  private readonly communityService = inject(CommunityService);
  private readonly toast = inject(NotificationToastService);
  readonly actorContext = inject(ActorContextService);
  readonly languageService = inject(LanguageService);

  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly commutes = signal<CommuteResource[]>([]);
  readonly telemetry = signal<TelemetryPingResource[]>([]);
  readonly incidents = signal<SafetyIncidentResource[]>([]);
  readonly ratings = signal<RouteRatingResource[]>([]);

  readonly activeCommute = computed(
    () => this.commutes().find((item) => item.status !== 'ARRIVED') ?? null,
  );
  readonly historyCommutes = computed(() =>
    this.commutes().filter((item) => item.status === 'ARRIVED'),
  );
  readonly ratedCommuteIds = computed(
    () => new Set(this.ratings().map((rating) => rating.commuteId)),
  );

  // Start Commute form
  origin = '';
  destination = '';
  transport = 'Motocicleta';
  durationText = '';
  toleranceMinutes = 15;

  // Telemetry & Delay & Incident controls
  private readonly destroyRef = inject(DestroyRef);
  readonly pingLocation = signal<ReportCoordinates | null>(null);
  readonly pingSpeed = signal<number | null>(null);
  readonly routePoints = signal<[number, number][]>([]);
  readonly simulatedSpeed = signal(0);
  private simulationMovedAt = 0;
  private readonly simulatedPings = signal<(TelemetryPingResource & { simulated: true })[]>([]);
  readonly displayedPings = computed<(TelemetryPingResource & { simulated?: true })[]>(() =>
    [...this.simulatedPings(), ...this.telemetry()].sort((a, b) =>
      Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
    ),
  );
  readonly simulatedLocation = signal<ReportCoordinates | null>(null);
  readonly mapLocation = computed(() => this.simulatedLocation() ?? this.pingLocation());
  readonly gpsBusy = signal(false);
  readonly autoPing = signal(false);
  readonly gpsError = signal('');
  pingInterval = 30;
  private pingTimer?: ReturnType<typeof setInterval>;
  private gpsRequest = 0;

  delayMinutes = 15;
  incidentType: 'DELAY' | 'DEVIATION' | 'OTHER' = 'DELAY';
  readonly incidentSeverity = signal<EmergencySeverity>('CRITICAL');
  readonly lastPoliceAlert = signal<SafetyIncidentResource | null>(null);
  incidentDescription = '';

  // Route rating inline form
  ratingTargetId = signal<string | null>(null);
  ratingScore = 5;
  ratingComments = '';

  constructor() {
    this.destroyRef.onDestroy(() => this.stopAutoPing());
    effect(() => {
      this.actorContext.revision();
      this.activeCommute()?.id;
      untracked(() => {
        this.stopAutoPing();
        this.pingLocation.set(null);
        this.simulatedLocation.set(null);
        this.simulatedPings.set([]);
        this.pingSpeed.set(null);
        this.gpsError.set('');
      });
    });

    effect(() => {
      this.actorContext.revision();
      untracked(() => this.loadAll());
    });
  }

  loadAll(): void {
    this.loading.set(true);
    this.errorMessage.set(null);

    forkJoin({
      commutes: this.commuteService.getMyCommutes(0, 25).pipe(catchError(() => of(null))),
      ratings: this.communityService.myRatings().pipe(catchError(() => of([]))),
    }).subscribe(({ commutes, ratings }) => {
      const list = commutes?.items ?? [];
      this.commutes.set(list);
      this.ratings.set(ratings);
      const current = list.find((item) => item.status !== 'ARRIVED');
      if (current) {
        this.loadActiveDetails(current.id);
      } else {
        this.telemetry.set([]);
        this.incidents.set([]);
      }
      this.loading.set(false);
    });
  }

  private loadActiveDetails(commuteId: string): void {
    forkJoin({
      pings: this.commuteService.getTelemetry(commuteId).pipe(catchError(() => of([]))),
      incidents: this.commuteService.getIncidents(commuteId).pipe(catchError(() => of([]))),
    }).subscribe(({ pings, incidents }) => {
      this.telemetry.set(pings);
      this.incidents.set(incidents);
    });
  }

  updateRouteField(field: 'origin' | 'destination' | 'transport', value: string): void {
    if (this[field].trim() !== value.trim()) this.applyRouteEstimate(null);
    this[field] = value;
  }

  applyRouteEstimate(minutes: number | null): void {
    if (this.activeCommute() || (minutes !== null && !Number.isFinite(minutes))) return;
    if (minutes === null) {
      this.durationText = '';
      return;
    }
    this.durationText = formatJourneyDuration(minutes);
  }

  get totalDurationMinutes(): number | null {
    const value = this.durationText.trim();
    const match = /^(\d+)h(?:\s*(\d{1,2})m)?$/i.exec(value);
    const minutes = match ? Number(match[2] ?? 0) : Number(/^\d+m?$/i.test(value) ? value.replace(/m$/i, '') : NaN);
    const total = Number(match?.[1] ?? 0) * 60 + minutes;
    return Number.isSafeInteger(total) && total > 0 && (!match || minutes < 60) ? total : null;
  }

  startCommute(): void {
    if (!this.origin.trim() || !this.destination.trim()) {
      this.toast.error(this.languageService.ui('Ingresa origen y destino para iniciar el trayecto.'));
      return;
    }

    const duration = this.totalDurationMinutes;
    if (duration === null) return;

    this.busy.set(true);
    this.errorMessage.set(null);
    const now = new Date();
    const eta = new Date(now.getTime() + duration * 60_000);

    this.commuteService
      .startCommute({
        origin: this.origin.trim(),
        destination: this.destination.trim(),
        transport: this.transport.trim(),
        startTime: now.toISOString(),
        estimatedArrivalTime: eta.toISOString(),
        toleranceMinutes: Number(this.toleranceMinutes),
      })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.origin = '';
          this.destination = '';
          this.applyRouteEstimate(null);
          this.toast.success(this.languageService.ui('Trayecto seguro iniciado.'));
          this.loadAll();
        },
        error: (err) => {
          this.busy.set(false);
          const msg = extractProblemMessage(err, 'No se pudo iniciar el trayecto.');
          this.errorMessage.set(msg);
          this.toast.error(msg);
        },
      });
  }

  toggleLocationSimulation(): void {
    if (!this.simulatedLocation() && !this.routePoints().length) return;
    this.stopAutoPing();
    this.gpsError.set('');
    const origin = this.routePoints()[0];
    this.simulatedSpeed.set(0);
    this.simulationMovedAt = performance.now();
    this.simulatedLocation.set(this.simulatedLocation() ? null : { lat: origin[0], lon: origin[1] });
  }

  moveSimulatedLocation(point: ReportCoordinates | null): void {
    const previous = this.simulatedLocation();
    if (!previous || !point) return;

    const now = performance.now();
    const elapsedSeconds = Math.max(1, (now - this.simulationMovedAt) / 1000);
    const meters = latLng(previous.lat, previous.lon).distanceTo([point.lat, point.lon]);
    this.simulatedSpeed.set(Math.round((meters / elapsedSeconds) * 36) / 10);
    this.simulationMovedAt = now;
    this.simulatedLocation.set(point);
  }

  useMyLocationForPing(): void {
    this.readGps(false);
  }

  toggleAutoPing(): void {
    if (this.autoPing()) {
      this.stopAutoPing();
      return;
    }
    if (!this.activeCommute()) return;
    if (!this.simulatedLocation() && !navigator.geolocation) {
      this.gpsError.set('El GPS no está disponible en este navegador.');
      return;
    }
    this.autoPing.set(true);
    this.readGps(true);
    this.pingTimer = setInterval(() => this.readGps(true), this.pingInterval * 1000);
  }

  private stopAutoPing(): void {
    clearInterval(this.pingTimer);
    this.autoPing.set(false);
    this.gpsRequest++;
    this.gpsBusy.set(false);
  }

  private readGps(send: boolean): void {
    const trip = this.activeCommute();
    if (!trip || this.gpsBusy()) return;
    const simulated = this.simulatedLocation();
    if (simulated) {
      if (send) {
        const ping = {
          id: crypto.randomUUID(),
          commuteId: trip.id,
          latitude: simulated.lat,
          longitude: simulated.lon,
          speed: this.simulatedSpeed(),
          recordedAt: new Date().toISOString(),
          simulated: true as const,
        };
        this.simulatedPings.update((items) => [ping, ...items]);
      }
      return;
    }
    if (!navigator.geolocation) {
      this.gpsError.set('El GPS no está disponible en este navegador.');
      return;
    }
    const request = ++this.gpsRequest;
    const isCurrent = () => request === this.gpsRequest && trip.id === this.activeCommute()?.id;
    this.gpsBusy.set(true);
    this.gpsError.set('');
    navigator.geolocation.getCurrentPosition((position) => {
      if (!isCurrent()) return;
      const { latitude, longitude, speed } = position.coords;
      const kmh = speed !== null && Number.isFinite(speed) && speed >= 0
        ? Math.round(speed * 36) / 10 : null;
      this.pingLocation.set({ lat: latitude, lon: longitude });
      this.pingSpeed.set(kmh);
      if (!send) {
        this.gpsBusy.set(false);
        return;
      }
      this.commuteService.recordTelemetry(trip.id, {
        latitude, longitude, speed: kmh ?? 0,
        recordedAt: new Date(position.timestamp).toISOString(),
      }).pipe(
        timeout(15000),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => { if (isCurrent()) this.gpsBusy.set(false); }),
      ).subscribe({
        next: (ping) => {
          if (!isCurrent()) return;
          this.telemetry.update((items) => [ping, ...items]);
          if (!this.autoPing()) this.toast.success('GPS Ping registrado');
        },
        error: () => {
          if (isCurrent()) this.gpsError.set('No se pudo enviar el ping GPS.');
        },
      });
    }, (error) => {
      if (!isCurrent()) return;
      if (error.code === 1) this.stopAutoPing();
      this.gpsBusy.set(false);
      this.gpsError.set('No se pudo obtener tu ubicación. Revisa los permisos del GPS.');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  }

  openPingOnMap(ping: TelemetryPingResource): void {
    const active = this.activeCommute();
    const title = active ? `Ping GPS (${active.origin} -> ${active.destination})` : 'Ping GPS';
    void this.router.navigate(['/map'], {
      queryParams: {
        lat: ping.latitude,
        lng: ping.longitude,
        title,
      },
    });
  }

  sendPing(): void {
    this.readGps(true);
  }

  delayActiveCommute(): void {
    const active = this.activeCommute();
    if (!active) return;

    this.busy.set(true);
    this.commuteService.delayCommute(active.id, Number(this.delayMinutes)).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.info(`Demora reportada (+${this.delayMinutes} min)`);
        this.loadAll();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(extractProblemMessage(err, 'No se pudo reportar demora.'));
      },
    });
  }

  selectSeverity(severity: EmergencySeverity): void {
    this.incidentSeverity.set(severity);
  }

  severityLabel(severity?: string): string {
    if (severity === 'LOW') return this.languageService.ui('Grado 1 · Preventivo');
    if (severity === 'CRITICAL') return this.languageService.ui('Grado 3 · Crítico');
    return this.languageService.ui('Grado 2 · Urgente');
  }

  triggerIncident(): void {
    const active = this.activeCommute();
    if (!active) return;

    const severity = this.incidentSeverity();
    const type = severity === 'CRITICAL' ? 'SOS' : this.incidentType;
    const description = severity === 'CRITICAL'
      ? this.languageService.code('SOS')
      : this.incidentDescription.trim() || `Ping ${this.severityLabel(severity)} (${type})`;
    const position = this.pingLocation();
    this.busy.set(true);
    this.commuteService
      .triggerIncident(active.id, {
        type,
        severity,
        description,
        ...(position ? { latitude: position.lat, longitude: position.lon } : {}),
      })
      .subscribe({
        next: (created) => {
          this.busy.set(false);
          this.incidentDescription = '';
          if (created.policeDispatched && created.notifiedPoliceStation) {
            this.lastPoliceAlert.set(created);
            this.toast.error(
              `ALERTA CRÍTICA enviada al familiar asociado y a ${created.notifiedPoliceStation} (${created.policeDistanceKm ?? 0} km)`,
            );
          } else {
            this.lastPoliceAlert.set(null);
            this.toast.error(
              `Ping ${this.severityLabel(severity)} emitido al familiar asociado`,
            );
          }
          this.loadActiveDetails(active.id);
        },
        error: (err) => {
          this.busy.set(false);
          this.toast.error(extractProblemMessage(err, 'Error al emitir incidente.'));
        },
      });
  }

  resolveIncident(incidentId: string): void {
    const active = this.activeCommute();
    if (!active) return;

    this.commuteService.resolveIncident(incidentId).subscribe({
      next: () => {
        this.toast.success(this.languageService.ui('Incidente marcado como resuelto.'));
        this.loadActiveDetails(active.id);
      },
      error: (err) => this.toast.error(extractProblemMessage(err, 'Error al resolver incidente.')),
    });
  }

  arriveSafe(): void {
    const active = this.activeCommute();
    if (!active) return;

    this.busy.set(true);
    this.stopAutoPing();
    this.commuteService.arriveCommute(active.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.success(this.languageService.ui('Llegada segura confirmada.'));
        this.loadAll();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(extractProblemMessage(err, 'No se pudo confirmar llegada.'));
      },
    });
  }

  submitRouteRating(commuteId: string): void {
    this.busy.set(true);
    this.communityService
      .rateRoute({
        commuteId,
        score: Number(this.ratingScore),
        comments: this.ratingComments.trim(),
      })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.ratingTargetId.set(null);
          this.ratingComments = '';
          this.toast.success(this.languageService.ui('Calificación guardada.'));
          this.loadAll();
        },
        error: (err) => {
          this.busy.set(false);
          this.toast.error(extractProblemMessage(err, 'No se pudo calificar la ruta.'));
        },
      });
  }
}
