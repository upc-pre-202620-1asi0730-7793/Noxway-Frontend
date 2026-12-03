import { JourneyRoute } from './journey-route';
import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';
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
  pingLat = -12.0114;
  pingLng = -77.0612;
  readonly pingLocation = signal<ReportCoordinates | null>({
    lat: -12.0114,
    lon: -77.0612,
  });
  pingSpeed = 34;
  delayMinutes = 15;
  incidentType: 'SOS' | 'DELAY' | 'DEVIATION' | 'OTHER' = 'SOS';
  readonly incidentSeverity = signal<EmergencySeverity>('CRITICAL');
  readonly lastPoliceAlert = signal<SafetyIncidentResource | null>(null);
  incidentDescription = '';

  // Route rating inline form
  ratingTargetId = signal<string | null>(null);
  ratingScore = 5;
  ratingComments = '';

  constructor() {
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
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    this.durationText = hours ? `${hours}h${remainder ? `${remainder}m` : ''}` : `${remainder}m`;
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

  onPingLocationSelected(coords: ReportCoordinates | null): void {
    if (!coords) return;
    this.pingLat = Number(coords.lat.toFixed(5));
    this.pingLng = Number(coords.lon.toFixed(5));
    this.pingLocation.set({ lat: this.pingLat, lon: this.pingLng });
  }

  syncPingLocationFromInputs(): void {
    const lat = Number(this.pingLat);
    const lon = Number(this.pingLng);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      this.pingLocation.set({ lat, lon });
    }
  }

  useMyLocationForPing(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.onPingLocationSelected({ lat: -12.0464, lon: -77.0428 });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.onPingLocationSelected({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        });
        this.toast.info(this.languageService.ui('Ubicación GPS obtenida.'));
      },
      () => {
        this.onPingLocationSelected({ lat: -12.0464, lon: -77.0428 });
        this.toast.info(
          this.languageService.ui('Usando ubicación de referencia en Lima Centro.'),
        );
      },
      { enableHighAccuracy: true, timeout: 6000 },
    );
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
    const active = this.activeCommute();
    if (!active) return;

    this.busy.set(true);
    this.commuteService
      .recordTelemetry(active.id, {
        latitude: Number(this.pingLat),
        longitude: Number(this.pingLng),
        speed: Number(this.pingSpeed),
        recordedAt: new Date().toISOString(),
      })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.toast.success('GPS Ping registrado');
          this.loadActiveDetails(active.id);
        },
        error: (err) => {
          this.busy.set(false);
          this.toast.error(extractProblemMessage(err, 'Error al registrar ping GPS.'));
        },
      });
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
    if (severity === 'CRITICAL') {
      this.incidentType = 'SOS';
    }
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
    const description =
      this.incidentDescription.trim() ||
      `Ping ${this.severityLabel(severity)} (${this.incidentType})`;
    const lat = Number(this.pingLat);
    const lon = Number(this.pingLng);
    this.busy.set(true);
    this.commuteService
      .triggerIncident(active.id, {
        type: this.incidentType,
        severity,
        description,
        ...(Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : {}),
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
