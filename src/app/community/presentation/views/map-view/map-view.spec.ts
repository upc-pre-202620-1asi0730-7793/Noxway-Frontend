import '@angular/compiler';
import { signal } from '@angular/core';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommunityService } from '../../../infrastructure/community.service';
import { NearbyPlacesService } from '../../../infrastructure/nearby-places.service';
import { ActorContextService } from '../../../../shared/infrastructure/actor-context.service';
import { LanguageService } from '../../../../shared/infrastructure/language.service';
import { NotificationToastService } from '../../../../shared/infrastructure/notification-toast.service';
import { MapView } from './map-view';

if (!getTestBed().platform) {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
}

describe('Map coverage', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup() {
    const services = Array.from({ length: 125 }, (_, i) => ({
      id: String(i),
      name: `Servicio ${i}`,
      type: 'PHARMACY',
      latitude: i === 124 ? -11.9 : -12.05,
      longitude: -77.04,
      openingHours: [{ is24Hours: i % 2 === 0 }],
      openAtReference: i !== 123,
    }));
    const listServices = vi.fn(({ page, size }) =>
      of({
        items: services.slice(page * size, (page + 1) * size),
        page,
        size,
        total: services.length,
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        {
          provide: CommunityService,
          useValue: {
            listServices,
            listRiskZones: () =>
              of({
                items: [
                  {
                    id: 'risk',
                    status: 'ACTIVE',
                    latitude: -12.3,
                    longitude: -76.9,
                    riskLevel: 'HIGH',
                    description: 'Zona sur',
                  },
                ],
                page: 0,
                size: 50,
                total: 1,
              }),
            listPosts: () => of({ items: [], page: 0, size: 50, total: 0 }),
          },
        },
        { provide: NearbyPlacesService, useValue: {} },
        { provide: ActorContextService, useValue: { revision: signal(0) } },
        { provide: LanguageService, useValue: { ui: (text: string) => text } },
        { provide: NotificationToastService, useValue: {} },
      ],
    });
    const view = TestBed.runInInjectionContext(() => new MapView());
    view.loadBackendData();
    return { view, listServices };
  }

  it('keeps more than 60 markers across districts and paginates all community services', () => {
    const { view, listServices } = setup();
    expect(listServices).toHaveBeenCalledWith({ page: 1, size: 80 });
    expect(view.visibleItems()).toHaveLength(126);
    expect(view.visibleItems().some((item) => item.id === 'svc:124')).toBe(true);
    expect(view.visibleItems().some((item) => item.id === 'risk:risk')).toBe(true);
    expect(view.listedItems()).toHaveLength(100);
    view.showMorePlaces();
    expect(view.listedItems()).toHaveLength(126);
  });

  it('searches loaded places by name and category and excludes closed places when requested', () => {
    const { view } = setup();
    view.setPlaceQuery(' BOTÍCA Servicio 12 ');
    expect(
      view
        .visibleItems()
        .map((item) => item.id)
        .sort(),
    ).toEqual(['svc:112', 'svc:12', 'svc:120', 'svc:121', 'svc:122', 'svc:123', 'svc:124']);
    view.toggleOnlyOpenNow();
    expect(view.visibleItems().some((item) => item.id === 'svc:123')).toBe(false);
    expect(view.visibleItems()).toHaveLength(6);
  });

  it('retains category and 24-hour filters without restricting markers to the list page', () => {
    const { view } = setup();
    view.selectCategory({ tag: 'noxway', label: 'Puntos Noxway 24h' });
    view.toggleOnly24Hours();
    expect(view.visibleItems()).toHaveLength(63);
    expect(view.visibleItems().every((item) => item.openAllDay)).toBe(true);
    view.selectCategory({ tag: 'risk', label: 'Zonas de riesgo' });
    expect(view.visibleItems().map((item) => item.id)).toEqual(['risk:risk']);
  });
});
