import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { VectorTile } from '@mapbox/vector-tile';
import { CRS, latLng, type LatLng, type LatLngBounds } from 'leaflet';
import { PbfReader } from 'pbf';
import {
  catchError,
  forkJoin,
  from,
  map,
  mergeMap,
  Observable,
  of,
  scan,
  shareReplay,
  switchMap,
  tap,
  timeout,
} from 'rxjs';

const POI_ZOOM = 14;
export const NEARBY_RADIUS_METERS = 3000;
const TILE_COUNT = 2 ** POI_ZOOM;
const ALLOWED_OSM_CATEGORIES = new Set(['pharmacy', 'supermarket', 'fuel']);

export type OsmPoiCategory = 'pharmacy' | 'supermarket' | 'fuel';

export interface NearbyPlace {
  id: string;
  category: string;
  name: string;
  lat: number;
  lon: number;
  distance: number;
  openAllDay?: boolean;
}

/**
 * Decodes an OpenFreeMap MVT vector tile buffer into POI records within the target radius.
 */
export function decodePoiVectorTile(
  data: ArrayBuffer,
  x: number,
  y: number,
  center: LatLng,
  radiusMeters = NEARBY_RADIUS_METERS,
  zoom = POI_ZOOM,
): NearbyPlace[] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers['poi'];
  if (!layer) return [];

  const places: NearbyPlace[] = [];
  for (let index = 0; index < layer.length; index++) {
    const feature = layer.feature(index);
    const category = String(feature.properties['subclass'] ?? feature.properties['class'] ?? '');
    if (!ALLOWED_OSM_CATEGORIES.has(category)) continue;

    const geometry = feature.toGeoJSON(x, y, zoom).geometry;
    if (geometry.type !== 'Point') continue;

    const [lon, lat] = geometry.coordinates;
    const distance = center.distanceTo(latLng(lat, lon));
    if (distance > radiusMeters) continue;

    const name = String(feature.properties['name'] ?? '');
    const id = `${category}/${lat.toFixed(5)}/${lon.toFixed(5)}/${name}`;
    places.push({
      id,
      category,
      name,
      lat,
      lon,
      distance,
      openAllDay: feature.properties['opening_hours'] === '24/7',
    });
  }
  return places;
}

@Injectable({ providedIn: 'root' })
export class NearbyPlacesService {
  private readonly http = inject(HttpClient);
  private readonly tileCache = new Map<string, NearbyPlace[]>();
  private readonly source = this.http
    .get<{ tiles: string[] }>('https://tiles.openfreemap.org/planet')
    .pipe(timeout(6000), shareReplay({ bufferSize: 1, refCount: true }));

  /** Load the visible map, progressively, without restricting results to a center radius. */
  loadBounds(bounds: LatLngBounds): Observable<NearbyPlace[]> {
    const center = bounds.getCenter();
    const tile = (lat: number, lon: number) =>
      CRS.EPSG3857.latLngToPoint(latLng(lat, lon), POI_ZOOM).divideBy(256).floor();
    const start = tile(bounds.getNorth(), bounds.getWest());
    const end = tile(bounds.getSouth(), bounds.getEast());
    const coordinates: { x: number; y: number }[] = [];
    for (let x = start.x; x <= end.x; x++) {
      for (let y = Math.max(0, start.y); y <= Math.min(TILE_COUNT - 1, end.y); y++) {
        coordinates.push({ x, y });
      }
    }
    const middle = tile(center.lat, center.lng);
    coordinates.sort(
      (a, b) =>
        Math.hypot(a.x - middle.x, a.y - middle.y) - Math.hypot(b.x - middle.x, b.y - middle.y),
    );

    return this.source.pipe(
      switchMap(({ tiles: [template] }) => {
        if (!template) throw new Error('Missing map tile source');
        return from(coordinates).pipe(
          mergeMap(({ x, y }) => {
            const wrappedX = ((x % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
            const url = template
              .replace('{z}', String(POI_ZOOM))
              .replace('{x}', String(wrappedX))
              .replace('{y}', String(y));
            const cached = this.tileCache.get(url);
            if (cached) return of({ places: cached, failed: false });
            return this.http.get(url, { responseType: 'arraybuffer' }).pipe(
              timeout(6000),
              map((data) =>
                data?.byteLength ? decodePoiVectorTile(data, wrappedX, y, center, Infinity) : [],
              ),
              tap((places) => {
                if (this.tileCache.size >= 1024) {
                  this.tileCache.delete(this.tileCache.keys().next().value!);
                }
                this.tileCache.set(url, places);
              }),
              map((places) => ({ places, failed: false })),
              catchError(() => of({ places: [] as NearbyPlace[], failed: true })),
            );
          }, 6),
          scan(
            (state, result) => {
              for (const place of result.places) {
                if (bounds.contains([place.lat, place.lon])) {
                  state.places.set(place.id, {
                    ...place,
                    distance: center.distanceTo(latLng(place.lat, place.lon)),
                  });
                }
              }
              state.completed++;
              if (result.failed) state.failed++;
              return state;
            },
            { places: new Map<string, NearbyPlace>(), completed: 0, failed: 0 },
          ),
          map((state) => {
            if (state.completed === coordinates.length && state.failed === state.completed) {
              throw new Error('Unable to load map tiles');
            }
            return [...state.places.values()].sort((a, b) => a.distance - b.distance);
          }),
        );
      }),
    );
  }

  load(center: LatLng): Observable<NearbyPlace[]> {
    const latitudeDelta = NEARBY_RADIUS_METERS / 111195;
    const longitudeDelta = latitudeDelta / Math.max(0.09, Math.cos((center.lat * Math.PI) / 180));
    const tile = (lat: number, lon: number) =>
      CRS.EPSG3857.latLngToPoint(latLng(lat, lon), POI_ZOOM).divideBy(256).floor();

    const start = tile(center.lat + latitudeDelta, center.lng - longitudeDelta);
    const end = tile(center.lat - latitudeDelta, center.lng + longitudeDelta);

    return this.source.pipe(
      switchMap(({ tiles: [template] }) => {
        if (!template) return of([]);

        const requests: Observable<NearbyPlace[]>[] = [];
        for (let x = start.x; x <= end.x; x++) {
          for (let y = Math.max(0, start.y); y <= Math.min(TILE_COUNT - 1, end.y); y++) {
            const wrappedX = ((x % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
            const url = template
              .replace('{z}', String(POI_ZOOM))
              .replace('{x}', String(wrappedX))
              .replace('{y}', String(y));
            requests.push(
              this.http.get(url, { responseType: 'arraybuffer' }).pipe(
                timeout(6000),
                map((data) =>
                  data?.byteLength ? decodePoiVectorTile(data, wrappedX, y, center) : [],
                ),
                catchError(() => of([] as NearbyPlace[])),
              ),
            );
          }
        }

        if (requests.length === 0) return of([]);

        return forkJoin(requests).pipe(
          map((groups) => {
            const unique = new Map(groups.flat().map((place) => [place.id, place]));
            return [...unique.values()].sort((a, b) => a.distance - b.distance);
          }),
        );
      }),
    );
  }
}
