import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import {
  circleMarker,
  divIcon,
  marker,
  layerGroup,
  map,
  polyline,
  tileLayer,
  type LayerGroup,
  type Map,
} from 'leaflet';
import { LanguageService } from '../../../../shared/infrastructure/language.service';

export interface ReportCoordinates {
  lat: number;
  lon: number;
}

@Component({
  selector: 'app-report-location',
  standalone: true,
  template: `
    <div
      #map
      class="nx-location-map"
      [attr.aria-label]="
        languageService.ui(tracking() ? 'Mapa de seguimiento GPS' : 'Mapa del lugar del aviso')
      "
    ></div>
    @if (!tracking()) {
      <div class="nx-location-footer">
        <button type="button" class="nx-btn nx-btn-secondary nx-btn-sm" (click)="selectCenter()">
          {{ languageService.ui('Marcar el centro del mapa') }}
        </button>
        @if (location(); as point) {
          <p class="nx-location-status" role="status">
            {{ languageService.ui('Ubicación marcada') }} · {{ point.lat.toFixed(5) }},
            {{ point.lon.toFixed(5) }}
          </p>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 10px;
    }
    .nx-location-map {
      height: 220px;
      border-radius: 10px;
      border: 1px solid var(--nx-border-strong);
      isolation: isolate;
      background: var(--nx-surface-inset);
    }
    .nx-location-footer {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .nx-location-status {
      margin: 0;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--nx-primary-soft-text);
    }
  `,
})
export class ReportLocation implements AfterViewInit, OnDestroy {
  readonly languageService = inject(LanguageService);

  private readonly container = viewChild.required<ElementRef<HTMLDivElement>>('map');
  private leafletMap?: Map;
  private markers?: LayerGroup;
  private readonly routeLayer = signal<LayerGroup | null>(null);
  private resizeTimer?: ReturnType<typeof setTimeout>;

  readonly movable = input(false);
  readonly tracking = input(false);
  readonly route = input<[number, number][]>([]);
  readonly location = model<ReportCoordinates | null>(null);
  readonly initialCenter = input<ReportCoordinates>({ lat: -12.0464, lon: -77.0428 });

  constructor() {
    effect(() => {
      const layer = this.routeLayer();
      const points = this.route();
      layer?.clearLayers();
      if (!layer || points.length < 2) return;
      const line = polyline(points, { color: '#2563eb', weight: 5 }).addTo(layer);
      this.leafletMap?.fitBounds(line.getBounds(), { padding: [20, 20], maxZoom: 16 });
    });

    effect(() => {
      const point = this.location();
      const movable = this.movable();
      this.markers?.clearLayers();
      if (point && this.markers && movable) {
        const pin = marker([point.lat, point.lon], {
          draggable: true,
          alt: this.languageService.ui('Simular ubicación'),
          icon: divIcon({
            className: '',
            html: '<span style="display:block;width:18px;height:18px;border:2px solid white;border-radius:50%;background:#2563eb"></span>',
            iconSize: [18, 18],
            iconAnchor: [9, 9],
          }),
        }).addTo(this.markers);
        pin.on('dragend', () => {
          const { lat, lng } = pin.getLatLng().wrap();
          this.select(lat, lng);
        });
      } else if (point && this.markers) {
        circleMarker([point.lat, point.lon], {
          radius: 9,
          color: '#ffffff',
          weight: 2,
          fillColor: '#2563eb',
          fillOpacity: 1,
        }).addTo(this.markers);
      }
    });
  }

  ngAfterViewInit(): void {
    const startPoint = this.location() ?? this.initialCenter();
    this.leafletMap = map(this.container().nativeElement).setView(
      [startPoint.lat, startPoint.lon],
      14,
    );
    tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(this.leafletMap);
    this.routeLayer.set(layerGroup().addTo(this.leafletMap));
    this.markers = layerGroup().addTo(this.leafletMap);

    const existing = this.location();
    if (existing) {
      circleMarker([existing.lat, existing.lon], {
        radius: 9,
        color: '#ffffff',
        weight: 2,
        fillColor: '#2563eb',
        fillOpacity: 1,
      }).addTo(this.markers);
    }

    this.leafletMap.on('click', ({ latlng }) => {
      if (this.tracking() && !this.movable()) return;
      const wrapped = latlng.wrap();
      this.select(wrapped.lat, wrapped.lng);
    });

    // Ensure Leaflet measures container geometry properly after modal opens
    this.resizeTimer = setTimeout(() => this.leafletMap?.invalidateSize(), 60);
  }

  selectCenter(): void {
    const center = this.leafletMap?.getCenter().wrap();
    if (center) {
      this.select(center.lat, center.lng);
    }
  }

  private select(lat: number, lon: number): void {
    this.location.set({
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    });
  }

  ngOnDestroy(): void {
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
    }
    this.leafletMap?.remove();
    this.leafletMap = undefined;
  }
}
