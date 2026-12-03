import { DecimalPipe } from '@angular/common';
import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { circleMarker, layerGroup, map, polyline, tileLayer, type LayerGroup } from 'leaflet';
import { LanguageService } from '../../../../shared/infrastructure/language.service';

interface Place {
  lat: number;
  lon: number;
  label: string;
}

interface Route {
  points: [number, number][];
  distance: number;
  estimatedMinutes: number;
}

export function formatJourneyDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h${remainder}m` : `${hours}h`;
}

const costing: Record<string, string> = {
  Motocicleta: 'motorcycle',
  Bicicleta: 'bicycle',
  'Bus / Corredor': 'bus',
  'Auto / Taxi': 'auto',
  'A pie': 'pedestrian',
};

@Component({
  selector: 'app-journey-route',
  imports: [DecimalPipe],
  template: `
    <section class="nx-card">
      @if (matches(); as options) {
        <div class="route-choices">
          <label
            >{{ ui('Origen en el mapa') }}
            <select
              #from
              class="nx-select"
              [disabled]="busy()"
              (change)="drawRoute(options.from[+from.value], options.to[+to.value])"
            >
              @for (place of options.from; track $index) {
                <option [value]="$index">{{ place.label }}</option>
              }
            </select>
          </label>
          <label
            >{{ ui('Destino en el mapa') }}
            <select
              #to
              class="nx-select"
              [disabled]="busy()"
              (change)="drawRoute(options.from[+from.value], options.to[+to.value])"
            >
              @for (place of options.to; track $index) {
                <option [value]="$index">{{ place.label }}</option>
              }
            </select>
          </label>
        </div>
      }
      @if (busy()) {
        <p role="status">{{ ui('Buscando ruta…') }}</p>
      }
      @if (message()) {
        <p role="status">{{ ui(message()) }}</p>
      }
      @if (route(); as current) {
        <p>
          {{ current.distance / 1000 | number: '1.1-1' }} km
          @if (showDuration()) {
            · {{ ui('Duración estimada') }}: {{ formatDuration(current.estimatedMinutes) }}
          }
        </p>
        @if (transport() === 'Bus / Corredor') {
          <p class="nx-muted">
            {{ ui('Recorrido vial. Consulta las líneas y paradas de transporte por separado.') }}
          </p>
        }
        <div
          #routeMap
          class="route-map"
          role="region"
          [attr.aria-label]="ui('Mapa de la ruta')"
        ></div>
      }
    </section>
  `,
  styles: `
    .route-map {
      height: 320px;
      border-radius: 10px;
      isolation: isolate;
    }
    .route-choices {
      display: flex;
      align-items: end;
      flex-wrap: wrap;
      gap: 12px;
    }
    .route-choices label {
      display: grid;
      gap: 4px;
      flex: 1 1 240px;
      min-width: 0;
    }
  `,
})
export class JourneyRoute {
  readonly origin = input.required<string>();
  readonly destination = input.required<string>();
  readonly transport = input.required<string>();
  readonly showDuration = input(false);
  readonly userLocation = input<{ lat: number; lon: number } | null>(null);
  private readonly userLayer = signal<LayerGroup | null>(null);
  readonly formatDuration = formatJourneyDuration;
  readonly routePoints = output<[number, number][]>();
  readonly estimatedMinutes = output<number | null>();
  readonly accountRevision = input.required<number>();
  private readonly language = inject(LanguageService);
  private readonly container = viewChild<ElementRef<HTMLDivElement>>('routeMap');
  private readonly key = computed(() =>
    JSON.stringify([
      this.accountRevision(),
      this.origin().trim(),
      this.destination().trim(),
      this.transport(),
    ]),
  );
  private readonly candidates = signal<{ key: string; from: Place[]; to: Place[] } | null>(null);
  private readonly result = signal<{ key: string; route: Route } | null>(null);
  private readonly issue = signal<{ key: string; message: string } | null>(null);
  private readonly pending = signal<string | null>(null);

  readonly matches = computed(() =>
    this.candidates()?.key === this.key() ? this.candidates() : null,
  );
  readonly route = computed(() =>
    this.result()?.key === this.key() ? this.result()?.route : null,
  );
  readonly message = computed(() =>
    this.issue()?.key === this.key() ? (this.issue()?.message ?? '') : '',
  );
  readonly busy = computed(() => this.pending() === this.key());
  private activeRequest?: AbortController;

  constructor() {
    effect((cleanup) => {
      this.key();
      if (!untracked(() => this.origin().trim() && this.destination().trim())) return;
      const timer = setTimeout(() => void this.findPlaces(), 900);
      cleanup(() => {
        clearTimeout(timer);
        this.activeRequest?.abort();
      });
    });

    effect((cleanup) => {
      const element = this.container()?.nativeElement;
      const route = this.route();
      if (!element || !route) return;
      const leaflet = map(element, { scrollWheelZoom: false });
      tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(leaflet);
      const line = polyline(route.points, { color: '#2563eb', weight: 6 }).addTo(leaflet);
      circleMarker(route.points[0], { color: '#15803d', fillOpacity: 1 }).addTo(leaflet);
      circleMarker(route.points[route.points.length - 1], {
        color: '#b91c1c',
        fillOpacity: 1,
      }).addTo(leaflet);
      leaflet.fitBounds(line.getBounds(), { padding: [24, 24], maxZoom: 17 });
      this.userLayer.set(layerGroup().addTo(leaflet));
      cleanup(() => {
        this.userLayer.set(null);
        leaflet.remove();
      });
    });

    effect(() => {
      const layer = this.userLayer();
      const point = this.userLocation();
      layer?.clearLayers();
      if (layer && point) {
        circleMarker([point.lat, point.lon], {
          radius: 8,
          color: '#ffffff',
          weight: 2,
          fillColor: '#2563eb',
          fillOpacity: 1,
        }).addTo(layer);
      }
    });
  }

  ui(key: string): string {
    return this.language.ui(key);
  }

  private async findPlaces(): Promise<void> {
    await this.request(async (key, signal) => {
      this.candidates.set(null);
      this.result.set(null);
      this.routePoints.emit([]);
      const [from, to] = await Promise.all([
        this.search(this.origin(), signal),
        this.search(this.destination(), signal),
      ]);
      if (signal.aborted || key !== this.key()) return;
      if (!from.length || !to.length) {
        this.issue.set({
          key,
          message: 'No encontramos el origen o el destino. Prueba con una dirección y el distrito.',
        });
        return;
      }
      this.candidates.set({ key, from, to });
      await this.calculateRoute(from[0], to[0], key, signal);
    });
  }

  async drawRoute(from: Place | undefined, to: Place | undefined): Promise<void> {
    if (!from || !to || this.busy()) return;
    this.estimatedMinutes.emit(null);
    await this.request((key, signal) => this.calculateRoute(from, to, key, signal));
  }

  private async calculateRoute(
    from: Place,
    to: Place,
    key: string,
    signal: AbortSignal,
  ): Promise<void> {
    this.result.set(null);
    this.routePoints.emit([]);
    const profile = costing[this.transport()];
    if (!profile) throw new Error('Unsupported transport');
    const locations = [
      { lat: from.lat, lon: from.lon },
      { lat: to.lat, lon: to.lon },
    ];
    const params = new URLSearchParams({
      json: JSON.stringify({
        locations,
        costing: profile,
        format: 'osrm',
        shape_format: 'geojson',
      }),
    });
    const data = await this.get<{
      routes?: {
        geometry: { coordinates: [number, number][] };
        distance: number;
        duration: number;
      }[];
    }>('https://valhalla1.openstreetmap.de/route?' + params, signal);
    const route = data.routes?.[0];
    if (!route || route.geometry.coordinates.length < 2) throw new Error('Empty route');
    if (!signal.aborted && key === this.key()) {
      const points: [number, number][] = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      const estimatedMinutes = Math.max(1, Math.round(route.duration / 60));
      this.result.set({
        key,
        route: {
          points,
          distance: route.distance,
          estimatedMinutes,
        },
      });
      this.routePoints.emit(points);
      this.estimatedMinutes.emit(estimatedMinutes);
    }
  }

  private async request(work: (key: string, signal: AbortSignal) => Promise<void>): Promise<void> {
    const key = this.key();
    this.activeRequest?.abort();
    const request = new AbortController();
    this.activeRequest = request;
    this.pending.set(key);
    this.issue.set(null);
    try {
      await work(key, request.signal);
    } catch {
      if (!request.signal.aborted && this.key() === key)
        this.issue.set({
          key,
          message: 'No pudimos consultar la ruta. Revisa las direcciones o inténtalo de nuevo.',
        });
    } finally {
      if (this.activeRequest === request) this.pending.set(null);
    }
  }

  private async search(query: string, signal: AbortSignal): Promise<Place[]> {
    const params = new URLSearchParams({
      q: query.trim(),
      bbox: '-77.4,-12.6,-76.4,-11.5',
      limit: '5',
      lat: '-12.0464',
      lon: '-77.0428',
      zoom: '12',
    });
    const data = await this.get<{
      features: {
        geometry: { coordinates: [number, number] };
        properties: {
          name?: string;
          street?: string;
          housenumber?: string;
          district?: string;
          city?: string;
        };
      }[];
    }>('https://photon.komoot.io/api/?' + params, signal);
    return data.features
      .map(({ geometry, properties: p }) => ({
        lat: geometry.coordinates[1],
        lon: geometry.coordinates[0],
        label: [
          ...new Set(
            [
              p.name,
              [p.street, p.housenumber].filter(Boolean).join(' '),
              p.district,
              p.city,
            ].filter(Boolean),
          ),
        ].join(', '),
      }))
      .filter((place) => place.label && Number.isFinite(place.lat) && Number.isFinite(place.lon));
  }

  private async get<T>(url: string, signal: AbortSignal): Promise<T> {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error('Route provider unavailable');
    return response.json() as Promise<T>;
  }
}
