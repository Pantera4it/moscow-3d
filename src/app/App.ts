import { Raycaster, Vector2, Vector3 } from 'three';
import { appStore, type AppState, type LivingSettings } from './store';
import { GEO_ANCHOR } from './config';
import type { Moscow3dDebug } from './debug';
import { TileManager } from '../city/TileManager';
import { CITY_LAYER_KEYS, type BuildingInfo } from '../city/types';
import { CesiumScene, type CameraPose } from '../cesium/CesiumScene';
import { atmosphereAtHour } from '../three/atmosphere';
import {
  computeEnvironmentEffects,
  SEASON_PRESETS,
  WEATHER_PRESETS,
  type Season,
  type WeatherKind,
} from '../three/weather';
import { epochStyleLabel, epochYear } from '../world/epochs';
import { EXTRA_PLACES } from '../world/places';
import { buildDistrictIndex, findDistrict, type DistrictIndex } from '../world/districts';
import { measureDistrict, okrugForDistrict } from '../world/districtDirectory';
import type { BuildingAuditReport } from '../city/buildingAudit';
import { LivingCity, type LivingAgentInfo, type LivingInteractiveSystem, type LivingPickPoint } from '../city/living/LivingCity';
import {
  routeByCar,
  routeByMetro,
  routeSurfaceUnavailable,
  routeWalking,
  type RouteMode,
  type RouteResultView,
} from '../city/living/routing';
import { CityGraphKeeper } from '../city/living/CityGraphKeeper';
import { TrafficSystem } from '../city/living/TrafficSystem';
import { TrafficLightSystem } from '../city/living/TrafficLightSystem';
import { PedestrianSystem } from '../city/living/PedestrianSystem';
import { RailTransitSystem } from '../city/living/RailTransitSystem';
import { DistrictsLayer } from '../cesium/DistrictsLayer';
import { ThreeOverlay, type ProjectionCheck } from '../three/ThreeOverlay';
import { CityLayer } from '../three/layers/CityLayer';
import { MetroLayer } from '../three/layers/MetroLayer';
import { ReferenceStationsLayer, REFERENCE_STATION_NAMES, type ReferenceStationName } from '../three/layers/ReferenceStationsLayer';
import { GenericStationsLayer } from '../three/layers/GenericStationsLayer';
import { LandmarksLayer, type LandmarkPickInfo } from '../three/layers/LandmarksLayer';
import { RouteLayer } from '../three/layers/RouteLayer';
import { LivingLayer } from '../three/layers/LivingLayer';
import { SyncProbesLayer } from '../three/layers/SyncProbesLayer';
import { FreeFlyController, type FreeFlyState } from '../camera/FreeFlyController';
import { Ui, type UiActions } from '../interface/Ui';
import { LabelOverlay, type MapLabelItem } from '../interface/LabelOverlay';
import { POI_CATEGORIES, categorizePoi, type PoiCategoryId } from '../city/poiCategories';
import { OsmEnricher, type OsmEntrance } from '../city/osmEnrich';
import { loadWorldData } from '../world/data';
import { buildSearchIndex, normalizeSearchText, searchPlaces, type SearchItem } from '../world/search';
import { AddressGeocoder } from '../world/geocoder';
import type { Tour, WorldData } from '../world/types';
import { formatHeight, formatLat, formatLon } from '../utils/dom';
import { geodeticToThreeLocal, threeLocalToGeodetic } from '../three/GeoMath';

type AgentSystemKey = 'traffic' | 'pedestrians' | 'railTransit' | 'metro';

/** Точка для численной проверки синхронизации: шпиль Кремля (реальные координаты). */
const SYNC_PROBE = { lat: 55.7518, lon: 37.6176, height: 320 };
const TOUR_VIEW = { range: 1500, pitchDeg: -32, duration: 2.4 };
const PLACE_VIEW = { duration: 1.8 };

const PARK_LABEL_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6l4.1 5.2H9.7l3 4H8.7V14H7.3v-3.2H3.3l3-4H2.1z" fill="currentColor"/></svg>`;
const TRAM_STOP_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="1.8" width="10" height="9.6" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 7h10M5.2 13.6l1.6-2.2M10.8 13.6l-1.6-2.2M5.8 4.4h4.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const ENTRANCE_LABEL_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 14V2h7v12M3 14h10M6.5 8h3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

function streetClassLabel(cls: string, subclass: string): string {
  if (cls === 'motorway') return 'Магистраль';
  if (cls === 'trunk') return 'Магистральная улица';
  if (cls === 'primary') return 'Главная улица';
  if (cls === 'secondary') return 'Улица районного значения';
  if (cls === 'tertiary') return 'Улица местного значения';
  if (cls === 'minor') return 'Обычная улица';
  if (cls === 'service') return 'Проезд / служебная дорога';
  if (cls === 'track') return 'Грунтовая дорога';
  if (cls === 'pedestrian' || subclass === 'pedestrian') return 'Пешеходная улица';
  if (cls === 'cycleway' || subclass === 'cycleway') return 'Велодорожка';
  if (cls === 'steps' || subclass === 'steps') return 'Лестница';
  if (cls === 'footway' || subclass === 'footway' || cls === 'path') return 'Пешеходная дорожка';
  if (cls === 'bridge') return 'Мост';
  return cls || subclass || 'Дорога';
}

function entranceTypeLabel(type: string): string {
  switch (type) {
    case 'main':
      return 'главный вход';
    case 'staircase':
      return 'подъезд';
    case 'home':
      return 'вход в жилой дом';
    case 'service':
    case 'loading':
      return 'служебный вход';
    case 'emergency':
      return 'запасной выход';
    case 'exit':
      return 'выход';
    case 'yes':
      return 'вход';
    default:
      return type ? `вход (${type})` : 'вход';
  }
}

function mustGet(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Не найден элемент #${id}`);
  return el;
}

function nextFrame(): Promise<void> {
  // setTimeout, а не requestAnimationFrame: запуск не должен зависеть от частоты кадров
  // (в фоновой/свёрнутой вкладке rAF может быть приостановлен).
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function fmtHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.min(59, Math.round((h - hh) * 60));
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Корневой orchestrator приложения.
 *
 * Запуск: данные → интерфейс → Cesium → Three-слой → геослои → контроллеры → диагностика.
 * Все изменения состояния идут через appStore; App связывает store с Cesium, Three,
 * камерой и UI. Никаких «мёртвых» кнопок: каждый элемент интерфейса имеет обработчик.
 */
export class App {
  private data: WorldData | null = null;
private index: SearchItem[] = [];
  private readonly geocoder = new AddressGeocoder();
  private highlightTimer = 0;
  private ui: Ui | null = null;
  private cesium: CesiumScene | null = null;
  private overlay: ThreeOverlay | null = null;
  private districts: DistrictsLayer | null = null;
  private metro: MetroLayer | null = null;
  private stationsLayer: ReferenceStationsLayer | null = null;
  private genericStations: GenericStationsLayer | null = null;
  private probes: SyncProbesLayer | null = null;
  private city: CityLayer | null = null;
  private landmarksLayer: LandmarksLayer | null = null;
  private routeLayer: RouteLayer | null = null;
  private districtIndex: DistrictIndex | null = null;
  private cameraHistory: CameraPose[] = [];
  private dynamicCache: { version: number; epoch: string; items: SearchItem[] } | null = null;
  private lastRoute: RouteResultView | null = null;
  private coverageVersion = -1;
  private coverageShowReal = false;
  private selectedDistrictName: string | null = null;
  private lastAuditReport: BuildingAuditReport | null = null;
  // D6: слой подписей, OSM API-обогащение и кэш статистики покрытия
  private labels: LabelOverlay | null = null;
  private osmEnricher: OsmEnricher | null = null;
  private labelStaticDirty = true;
  private labelDataVersion = -1;
  private labelLayersRef: unknown = null;
  private lastOsmRequestAt = 0;
  private coverageCache: { sig: string; text: string } | null = null;
  private living: LivingCity | null = null;
  private livingLayer: LivingLayer | null = null;
  private graphKeeper: CityGraphKeeper | null = null;
  private traffic: TrafficSystem | null = null;
  private lighting: TrafficLightSystem | null = null;
  private peds: PedestrianSystem | null = null;
  private rail: RailTransitSystem | null = null;
  private selectedAgent: { system: AgentSystemKey; agentId: number } | null = null;
  private agentCardAccum = 0;
  private tileManager: TileManager | null = null;
  private cityInitError: string | null = null;
  private freeFly: FreeFlyController | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private unsubscribeFrame: (() => void) | null = null;
  private latestSync: ProjectionCheck | null = null;
  private syncSamples = 0;
  private syncMaxErrorPx = 0;
  private started = false;

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.setBoot('Загрузка справочных данных…', 10);
      const data = await loadWorldData();
      this.data = data;
      this.districtIndex = buildDistrictIndex(data.districts.districts);

      const index = buildSearchIndex(data);
      this.index = index;

      this.setBoot('Сборка интерфейса…', 28);
      await nextFrame();
      const actions: UiActions = {
        pickPlace: (item) => this.pickPlace(item),
        flyHome: () => this.flyHome(),
        startTour: (tour) => this.startTour(tour),
        tourPrev: () => this.tourPrev(),
        tourNext: () => this.tourNext(),
        tourStop: () => this.stopTour(),
        setCameraMode: (mode) => appStore.getState().setCameraMode(mode),
        cameraBack: () => this.cameraBack(),
        buildRoute: (from, to, mode) => this.buildRoute(from, to, mode),
        clearRoute: () => this.clearRoute(),
        searchItems: (query, limit) => this.searchItems(query, limit),
        geocodeAddress: (query, limit) => this.geocodeAddress(query, limit),
        selectDistrict: (name) => {
          this.selectDistrict(name);
        },
        auditBuildings: () => {
          this.runBuildingAudit();
        },
        exploreStation: (name) => {
          this.exploreStation(name);
        },
        exitStation: () => {
          this.exitStation();
        },
      };
      const ui = new Ui(actions, index, index, data.catalog.tours, data);
      this.ui = ui;
      this.labels = new LabelOverlay(document.getElementById('ui-root') ?? document.body);

      this.setBoot('Инициализация CesiumJS: OSM-подложка и эллипсоид…', 44);
      await nextFrame();
      const cesiumContainer = mustGet('cesium-container');
      const creditsContainer = mustGet('cesium-credits');
      const cesium = new CesiumScene(cesiumContainer, creditsContainer);
      this.cesium = cesium;
      cesium.applyQuality(appStore.getState().quality);

      this.setBoot('Запуск слоя Three.js и синхронизация камер…', 62);
      await nextFrame();
      const threeContainer = mustGet('three-layer');
      const overlay = new ThreeOverlay(threeContainer);
      this.overlay = overlay;
      overlay.setQuality(appStore.getState().quality);
      overlay.attach(cesium.viewer);
      const initialEnv = appStore.getState();
      const initialAtmo = atmosphereAtHour(initialEnv.timeHour, initialEnv.season);
      const initialFx = computeEnvironmentEffects(initialEnv.weather, initialEnv.season);
      cesium.applyAtmosphere(initialAtmo, initialFx);
      overlay.applyEnvironment(initialAtmo, initialFx);

      this.setBoot('Построение геослоёв: районы, метро, маяки…', 78);
      await nextFrame();
      this.districts = new DistrictsLayer(cesium.viewer, data.districts);
      this.metro = new MetroLayer(data.metro, data.epochs);
      this.metro.setQuality(appStore.getState().quality);
      overlay.addLayer('metro3d', this.metro);
      // D7.1: три эталонные станции (показываются в подземном режиме)
      this.stationsLayer = new ReferenceStationsLayer(data.metro);
      overlay.addLayer('stations3d', this.stationsLayer);
      // D7.4: универсальные (ленивые) интерьеры всех остальных станций метро
      this.genericStations = new GenericStationsLayer(data.metro);
      overlay.addLayer('stationsGeneric3d', this.genericStations);
      this.probes = new SyncProbesLayer();
      overlay.addLayer('syncProbes', this.probes);
      this.landmarksLayer = new LandmarksLayer(data.catalog.landmarks, EXTRA_PLACES, data.epochs);
      overlay.addLayer('landmarks', this.landmarksLayer);
      this.routeLayer = new RouteLayer();
      overlay.addLayer('route', this.routeLayer);

      this.setBoot('Городская поверхность: Three.js-слой и TileJSON OpenFreeMap…', 82);
      await nextFrame();
      const cityLayer = new CityLayer();
      this.city = cityLayer;
      cityLayer.setQuality(appStore.getState().quality);
      cityLayer.setNightFactor(initialAtmo.night);
      cityLayer.setEnvironment(initialEnv.season, initialEnv.weather);
      overlay.addLayer('city', cityLayer);
      this.living = new LivingCity();
      const tileManager = new TileManager({
        anchor: GEO_ANCHOR,
        onTileReady: (payload) => {
          this.city?.addTile(payload);
          this.living?.addTile(payload);
          this.labelStaticDirty = true;
        },
        onTileRemoved: (key) => {
          this.city?.removeTile(key);
          this.living?.removeTile(key);
          this.labelStaticDirty = true;
        },
        onDisplayedTiles: (keys) => {
          this.city?.setDisplayedTiles(keys);
          this.living?.setDisplayedTiles(keys);
          this.labelStaticDirty = true;
        },
      });
      this.tileManager = tileManager;
      try {
        await tileManager.init();
        tileManager.setQuality(appStore.getState().quality);
      } catch (error) {
        this.cityInitError = error instanceof Error ? error.message : String(error);
        console.warn('[MOSCOW3D] Векторные тайлы OpenFreeMap недоступны:', error);
      }

      // --- D3: живой город (дорсеть/трафик, светофоры, пешеходы, рельсы/трамваи) ---
      this.setBoot('Живой город D3: граф полос, транспорт, пешеходы, светофоры…', 88);
      await nextFrame();
      this.livingLayer = new LivingLayer();
      overlay.addLayer('living', this.livingLayer);
      if (this.living) {
        const keeper = new CityGraphKeeper(this.living);
        this.graphKeeper = keeper;
        const q = appStore.getState().quality;
        this.traffic = new TrafficSystem(keeper, q);
        this.lighting = new TrafficLightSystem(keeper, () => this.traffic?.getSimTime() ?? 0);
        this.peds = new PedestrianSystem(keeper, q);
        this.rail = new RailTransitSystem(this.living, q);
        this.osmEnricher = new OsmEnricher(() => this.onOsmExtrasUpdated());
        this.peds.setCrossingSafe((nodeId, lookahead) => this.traffic?.isCrossingSafe(nodeId, lookahead) ?? true);
        for (const sys of [this.traffic, this.lighting, this.peds, this.rail]) {
          this.livingLayer.root.add(sys.root);
          this.living.registerSystem(sys);
        }
      }

      // Применяем сохранённые настройки слоёв
      const initial = appStore.getState();
      this.applyLayers(initial.layers);
      this.applyLivingSettings(initial.living);
      this.applyEpoch(initial.epoch);
      this.applyEnvironment(initial.timeHour, initial.season, initial.weather);

      // Выбор агентов D3 кликом по карте
      this.installAgentPicking(cesiumContainer);

      // Режим свободного полёта
      this.freeFly = new FreeFlyController(cesium.viewer, cesiumContainer, {
        getSpeed: () => appStore.getState().flySpeed,
        onSpeedRequest: (speed) => appStore.getState().setFlySpeed(speed),
        onStateChange: (state: FreeFlyState) => this.ui?.setFlightState(state),
      });

      this.wireStore();
      this.wireDiagnostics();
      this.installDebugApi();
      window.addEventListener('beforeunload', () => this.dispose());

      if (initial.cameraMode === 'free') this.freeFly.enter();

      this.setBoot('Готово', 100);
      ui.finishBoot();
      if (this.cityInitError) {
        appStore
          .getState()
          .showToast(
            `MOSCOW 3D запущен, но векторные тайлы города недоступны: ${this.cityInitError}`,
            'warn',
          );
      } else {
        appStore
          .getState()
          .showToast(
            `MOSCOW 3D запущен: ${this.districts.districtCount} районов · ${this.metro.lineCount} линий метро · ${this.metro.stationCount} станций · городская поверхность D2 · живой город D3`,
            'ok',
          );
      }
    } catch (error) {
      this.fail(error);
    }
  }

  // ---------------------------------------------------------------------------
  // Загрузочный экран
  // ---------------------------------------------------------------------------

  private setBoot(text: string, progress: number): void {
    if (this.ui) {
      this.ui.setBootStatus(text, progress);
      return;
    }
    const status = document.getElementById('boot-status');
    const bar = document.getElementById('boot-progress');
    if (status) status.textContent = text;
    if (bar) bar.style.width = `${progress}%`;
  }

  private fail(error: unknown): void {
    console.error('[MOSCOW3D] Ошибка запуска:', error);
    const message = error instanceof Error ? error.message : String(error);
    const text = `Не удалось запустить приложение:\n${message}`;
    if (this.ui) {
      this.ui.showBootError(text);
      return;
    }
    const overlay = document.getElementById('boot-overlay');
    const status = document.getElementById('boot-status');
    if (overlay) {
      overlay.hidden = false;
      overlay.classList.add('error');
    }
    if (status) status.textContent = text;
  }

  // ---------------------------------------------------------------------------
  // Действия интерфейса
  // ---------------------------------------------------------------------------

  private pickPlace(item: SearchItem): void {
    const state = appStore.getState();
    if (state.cameraMode === 'free') state.setCameraMode('orbit');
    if (state.activeTour) state.stopTour();
    this.pushCameraHistory();
    appStore.getState().select(item);
    this.cesium?.flyTo({
      lat: item.lat,
      lon: item.lon,
      altitude: item.altitude,
      range: item.range,
      pitchDeg: item.pitchDeg,
      headingDeg: 0,
      duration: PLACE_VIEW.duration,
    });
  }

  /** D7.1–D7.4: «Исследовать станцию» — вход в подземный зал эталонной или универсальной станции. */
  private exploreStation(name: string): void {
    const refLayer = this.stationsLayer;
    const genLayer = this.genericStations;
    const refTarget = refLayer?.getExploreTarget(name) ?? null;
    const genTarget = refTarget ? null : genLayer?.getExploreTarget(name) ?? null;
    const target = refTarget ?? genTarget;
    if (!target) {
      appStore.getState().showToast(`Станция «${name}» не найдена в каталоге метро`, 'warn');
      return;
    }
    const state = appStore.getState();
    if (state.cameraMode === 'free') state.setCameraMode('orbit');
    if (state.activeTour) state.stopTour();
    this.pushCameraHistory();
    // Включаем подземный режим и активируем нужную станцию
    appStore.getState().setExploreStation(target.name);
    appStore.getState().setLiving({ metroUnderground: true });
    if (refTarget && refLayer) {
      genLayer?.setSuppressed(true);
      genLayer?.setActiveStation(null);
      refLayer.setSuppressed(false);
      refLayer.setActiveStation(target.name as ReferenceStationName);
    } else if (genTarget && genLayer) {
      refLayer?.setSuppressed(true);
      refLayer?.setActiveStation(null);
      genLayer.setSuppressed(false);
      genLayer.setActiveStation(genTarget.name);
    }
    // Камера — внутрь зала: на уровне платформы, взгляд вдоль платформы.
    this.cesium?.setView(target.lat, target.lon, target.eyeHeight, target.headingDeg, -2);
    appStore.getState().setCameraMode('free');
    appStore
      .getState()
      .showToast(`Станция «${target.name}»: свободный осмотр (Esc — выйти на поверхность)`, 'ok');
  }

  /** D7.1–D7.4: возврат из станции на поверхность Москвы. */
  private exitStation(restoreView = true): void {
    const state = appStore.getState();
    const refLayer = this.stationsLayer;
    const genLayer = this.genericStations;
    if (!state.exploreStation && !refLayer?.getActiveStation() && !genLayer?.getActiveStation()) return;
    if (state.cameraMode === 'free') state.setCameraMode('orbit');
    state.setExploreStation(null);
    refLayer?.setActiveStation(null);
    refLayer?.setSuppressed(false);
    genLayer?.setActiveStation(null);
    genLayer?.setSuppressed(false);
    state.setLiving({ metroUnderground: false });
    // Возвращаем прежний вид (история камеры) либо домашний вид
    if (restoreView) {
      this.cameraBack();
    } else {
      this.flyHome();
    }
    appStore.getState().showToast('Возврат на поверхность Москвы', 'info');
  }

  private flyHome(): void {
    const state = appStore.getState();
    if (state.cameraMode === 'free') state.setCameraMode('orbit');
    if (state.activeTour) state.stopTour();
    this.pushCameraHistory();
    state.select(null);
    this.cesium?.setHomeView(true);
  }

  private pushCameraHistory(): void {
    const pose = this.cesium?.getCameraPose();
    if (!pose) return;
    const last = this.cameraHistory[this.cameraHistory.length - 1];
    if (
      last &&
      Math.abs(last.lat - pose.lat) < 1e-7 &&
      Math.abs(last.lon - pose.lon) < 1e-7 &&
      Math.abs(last.height - pose.height) < 1
    ) {
      return;
    }
    this.cameraHistory.push(pose);
    if (this.cameraHistory.length > 30) this.cameraHistory.shift();
  }

  private cameraBack(): void {
    const pose = this.cameraHistory.pop();
    if (!pose) {
      appStore.getState().showToast('История камеры пуста', 'info');
      return;
    }
    if (appStore.getState().cameraMode === 'free') appStore.getState().setCameraMode('orbit');
    this.cesium?.flyToPose(pose, 1.15);
  }

  // ---------------------------------------------------------------------------
  // D4: поиск по загруженному городу и маршруты
  // ---------------------------------------------------------------------------

  private getDynamicSearchItems(): SearchItem[] {
    const city = this.city;
    if (!city) return [];
    const version = city.getDataVersion();
    const epoch = appStore.getState().epoch;
    if (this.dynamicCache && this.dynamicCache.version === version && this.dynamicCache.epoch === epoch) {
      return this.dynamicCache.items;
    }
    const items = city.getDynamicSearchItems();
    this.dynamicCache = { version, epoch, items };
    return items;
  }

  private searchItems(query: string, limit: number): SearchItem[] {
    const q = query.trim();
    if (!q) return [];
    const lim = Math.max(1, Math.min(limit, 50));
    const base = searchPlaces(this.index, q, lim);
    const dyn = this.getDynamicSearchItems();
    if (!dyn.length) return base;
    const dynMatches = searchPlaces(dyn, q, lim);
    const out: SearchItem[] = [];
    const seen = new Set<string>();
    for (const it of [...base, ...dynMatches]) {
      if (out.length >= lim) break;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push(it);
    }
    return out;
  }

  /** D8: адресный поиск по всей Москве через внешний геокодер (с кэшем). */
  private async geocodeAddress(query: string, limit: number): Promise<SearchItem[]> {
    const lim = Math.max(1, Math.min(limit, 8));
    return this.geocoder.search(query, lim);
  }

  /**
   * D8: подсветка контура выбранного здания. Для локального здания контур берём
   * сразу; для адреса из внешнего геокодера — повторяем попытку, пока после
   * перелёта не подгрузится тайл OpenMapTiles с этим зданием.
   */
  private highlightSelectedBuilding(item: SearchItem | null): void {
    window.clearInterval(this.highlightTimer);
    const city = this.city;
    if (!city) return;
    city.clearHighlight();
    if (!item || item.kind !== 'building') return;
    const m = /^building:([^:]+):(\d+)$/.exec(item.id);
    if (m && city.highlightBuilding(m[1], Number(m[2]))) return;
    let tries = 0;
    const id = item.id;
    this.highlightTimer = window.setInterval(() => {
      tries++;
      const sel = appStore.getState().selected;
      if (!sel || sel.id !== id || this.city !== city) {
        window.clearInterval(this.highlightTimer);
        return;
      }
      if (city.highlightBuildingAt(item.lat, item.lon)) {
        window.clearInterval(this.highlightTimer);
      } else if (tries > 14) {
        window.clearInterval(this.highlightTimer);
      }
    }, 600);
  }

  private resolveRoutePoint(text: string): SearchItem | null {
    const q = text.trim();
    if (!q) return null;
    const all = [...this.index, ...this.getDynamicSearchItems()];
    const idMatch = all.find((it) => it.id === q);
    if (idMatch) return idMatch;
    const nq = normalizeSearchText(q);
    const exact = all.find((it) => normalizeSearchText(it.title) === nq);
    if (exact) return exact;
    return searchPlaces(all, q, 1)[0] ?? null;
  }

  private buildRoute(from: string, to: string, mode: RouteMode): boolean {
    const toast = appStore.getState().showToast;
    const a = this.resolveRoutePoint(from);
    if (!a) {
      toast(`Точка отправления не найдена: «${from.trim() || '—'}». Укажите место из поиска.`, 'warn');
      return false;
    }
    const b = this.resolveRoutePoint(to);
    if (!b) {
      toast(`Точка назначения не найдена: «${to.trim() || '—'}». Укажите место из поиска.`, 'warn');
      return false;
    }
    const labels = { from: a.title, to: b.title };
    let result: RouteResultView;
    if (mode === 'surface') {
      result = routeSurfaceUnavailable(a.title, b.title);
    } else if (mode === 'metro') {
      result = this.data
        ? routeByMetro(this.data.metro, a.lat, a.lon, b.lat, b.lon, labels)
        : routeSurfaceUnavailable(a.title, b.title);
    } else {
      const graph = this.traffic?.getGraph() ?? null;
      if (!graph) {
        result = {
          ok: false,
          mode,
          title: mode === 'car' ? 'Маршрут на автомобиле' : 'Пеший маршрут',
          fromLabel: a.title,
          toLabel: b.title,
          distanceM: 0,
          durationMin: 0,
          steps: [],
          warnings: ['Дорожный граф ещё не загружен: дождитесь загрузки z14-тайлов вокруг маршрута или приблизьте камеру к нужному району.'],
          path: [],
          color: mode === 'car' ? '#ff9d4d' : '#54d67a',
        };
      } else if (mode === 'car') {
        result = routeByCar(graph, a.lat, a.lon, b.lat, b.lon, labels);
      } else {
        result = routeWalking(graph, a.lat, a.lon, b.lat, b.lon, labels);
      }
    }
    this.lastRoute = result;
    this.routeLayer?.setRoute(result.ok && result.path.length >= 2 ? result : null);
    this.ui?.showRouteResult(result);
    if (!result.ok) toast(result.warnings[0] ?? 'Маршрут не построен', 'warn');
    return result.ok;
  }

  private clearRoute(): void {
    this.lastRoute = null;
    this.routeLayer?.clear();
    this.ui?.showRouteResult(null);
  }

  // ---------------------------------------------------------------------------
  // D5: навигация по районам (реальные границы OSM) и аудит зданий
  // ---------------------------------------------------------------------------

  /**
   * D5: перелёт к району по реальным границам из districts.json: центр габаритов контура,
   * дистанция/наклон подбираются по размеру района; камера всегда остаётся выше земли.
   * Возвращает false, если район не найден.
   */
  private selectDistrict(name: string | null): boolean {
    if (!name) {
      this.selectedDistrictName = null;
      this.districts?.setSelectedDistrict(null);
      this.ui?.showDistrictInfo(null);
      return true;
    }
    const d = this.data?.districts.districts.find((x) => x.n === name);
    if (!d) {
      appStore.getState().showToast(`Район «${name}» не найден в districts.json`, 'warn');
      return false;
    }
    const state = appStore.getState();
    if (state.cameraMode === 'free') state.setCameraMode('orbit');
    if (state.activeTour) state.stopTour();
    this.pushCameraHistory();
    const m = measureDistrict(d);
    const range = Math.max(1500, Math.min(9000, m.spanM * 1.25 + 350));
    const pitchDeg = m.spanM > 3600 ? -62 : -50;
    this.cesium?.flyTo({
      lat: m.centerLat,
      lon: m.centerLon,
      altitude: 0,
      range,
      pitchDeg,
      headingDeg: 0,
      duration: 1.6,
    });
    this.districts?.setSelectedDistrict(d.n);
    this.selectedDistrictName = d.n;
    const ok = okrugForDistrict(d.n);
    this.ui?.showDistrictInfo(d.n, {
      okrug: ok ? `${ok.code} · ${ok.name}` : undefined,
      areaKm2: d.a,
      spanM: m.spanM,
    });
    return true;
  }

  /** D5: аудит зданий по отображаемым тайлам; результат — в панель диагностики и debug API. */
  private runBuildingAudit(): BuildingAuditReport | null {
    if (!this.city) return null;
    const report = this.city.auditBuildings();
    this.lastAuditReport = report;
    this.ui?.showBuildingAudit(report);
    const issues = report.duplicateCandidates + report.invalidContours + report.suspiciousOverlaps + report.outOfContour;
    appStore.getState().showToast(
      `Аудит зданий: ${report.buildings} зд. в ${report.tiles} тайлах · дубли ${report.duplicateCandidates} · контуры ${report.invalidContours} · пересечения ${report.suspiciousOverlaps} · вне контура ${report.outOfContour}`,
      issues === 0 ? 'ok' : 'info',
    );
    return report;
  }

  /**
   * D5: процедурные заглушки ориентиров скрываются поверх реальных OSM-зданий
   * (и снова показываются, если слой зданий выключен или тайлы ещё не загружены).
   */
  private updateLandmarkCoverage(force = false): void {
    const city = this.city;
    const lm = this.landmarksLayer;
    if (!city || !lm) return;
    const st = appStore.getState();
    const showReal = st.layers.buildings && !st.living.metroUnderground;
    const version = city.getDataVersion();
    if (!force && version === this.coverageVersion && showReal === this.coverageShowReal) return;
    this.coverageVersion = version;
    this.coverageShowReal = showReal;
    lm.setOsmBuildingCoverage(showReal ? (lat, lon) => city.hasDisplayedBuildingsNear(lat, lon, 120) : null);
  }

  // ---------------------------------------------------------------------------
  // D6: подписи, OSM API-обогащение (входы и трамвайные маршруты), карточки POI
  // ---------------------------------------------------------------------------

  /** Новые данные OSM API (входы/трамвайные маршруты) — обновляем маршруты трамваев и подписи. */
  private onOsmExtrasUpdated(): void {
    if (!this.osmEnricher) return;
    const routes = this.osmEnricher.getLoadedCells().flatMap((c) => c.data.tramRoutes);
    this.rail?.setOsmTramRoutes(routes);
    this.labelStaticDirty = true;
    this.coverageCache = null;
  }

  /** Создаёт статический список подписей по текущим данным и переключателям слоёв. */
  private buildLabelItems(st: AppState): MapLabelItem[] {
    const items: MapLabelItem[] = [];
    const city = this.city;
    if (!city) return items;
    const layers = st.layers;
    const src = city.getLabelSources();

    if (layers.streetLabels) {
      let i = 0;
      for (const s of src.streets) {
        const rank = s.rank;
        // D6: главные улицы важнее большинства POI на обзорном виде; мелкие — вблизи
        const priority = 40 + Math.round(rank * 8);
        const maxHeight = rank >= 6 ? 9000 : rank >= 4 ? 4200 : rank >= 3 ? 2200 : 1400;
        const maxDistM = rank >= 6 ? 5200 : rank >= 4 ? 2800 : 1100;
        items.push({
          key: `street:${s.tileKey}:${i++}`,
          kind: 'street',
          text: s.name,
          x: s.x,
          y: s.y,
          z: s.z,
          dirX: s.dirX,
          dirZ: s.dirZ,
          priority,
          maxHeight,
          maxDistM,
          onClick: () => this.selectStreet(s.name, s.lat, s.lon, s.cls, s.subclass, s.lengthM),
        });
      }
    }

    if (layers.houseNumbers) {
      let i = 0;
      for (const h of src.houses) {
        const x = h.x;
        const y = h.y + 2;
        const z = h.z;
        items.push({
          key: `house:${h.tileKey}:${i++}`,
          kind: 'house',
          text: h.housenumber,
          x,
          y,
          z,
          priority: 22,
          maxHeight: 1300,
          maxDistM: 620,
          onClick: () => this.selectAddressPoint(x, z, h.housenumber, h.street, h.lat, h.lon),
        });
      }
    }

    if (layers.parkLabels) {
      const seen = new Map<string, { name: string; x: number; y: number; z: number; lat: number; lon: number; areaM2: number }>();
      for (const p of src.parks) {
        const k = p.name.trim().toLowerCase();
        const prev = seen.get(k);
        if (!prev || p.areaM2 > prev.areaM2) seen.set(k, p);
      }
      // Именованные POI-парки без полигона в park-слое (реальные точки OSM)
      for (const p of src.pois) {
        if (!p.name) continue;
        if (!(p.cls === 'park' || p.cls === 'garden' || p.subclass === 'park' || p.cls === 'cemetery')) continue;
        const k = p.name.trim().toLowerCase();
        if (seen.has(k)) continue;
        const loc = geodeticToThreeLocal(p.lat, p.lon, 0, GEO_ANCHOR);
        seen.set(k, { name: p.name, x: loc.x, y: loc.y, z: loc.z, lat: p.lat, lon: p.lon, areaM2: 0 });
      }
      let i = 0;
      for (const p of seen.values()) {
        const area = p.areaM2;
        const priority = area > 200000 ? 118 : area > 30000 ? 108 : area > 0 ? 92 : 80;
        const maxHeight = area > 30000 ? 9000 : 4200;
        const maxDistM = area > 30000 ? 6500 : 2600;
        items.push({
          key: `park:${i++}`,
          kind: 'park',
          text: p.name,
          x: p.x,
          y: p.y,
          z: p.z,
          icon: PARK_LABEL_ICON,
          color: '#8fe39c',
          priority,
          maxHeight,
          maxDistM,
          onClick: () => this.selectPark(p.name, p.lat, p.lon, p.areaM2),
        });
      }
    }

    // Учреждения: только реальные именованные POI OSM, категории — по class/subclass
    let poiIdx = 0;
    for (const p of src.pois) {
      if (!p.name) continue;
      const cat = categorizePoi(p.cls, p.subclass, p.name);
      if (!cat) continue;
      const meta = POI_CATEGORIES[cat];
      if (!layers[meta.layerKey]) continue;
      const loc = geodeticToThreeLocal(p.lat, p.lon, 0, GEO_ANCHOR);
      const lat = p.lat;
      const lon = p.lon;
      items.push({
        key: `poi:${p.tileKey}:${poiIdx++}`,
        kind: 'poi',
        text: p.name,
        x: loc.x,
        y: loc.y + 1.5,
        z: loc.z,
        icon: meta.icon,
        color: meta.color,
        priority: meta.priority,
        maxHeight: meta.maxHeight,
        maxDistM: 1300 + meta.maxHeight * 0.8,
        onClick: () => this.selectPoi(p.cls, p.subclass, p.name, lat, lon, cat),
      });
    }

    if (layers.tramStops) {
      let i = 0;
      for (const stp of src.tramStops) {
        const name = stp.name && stp.name.trim() ? stp.name.trim() : 'Трамвайная остановка';
        const geo = threeLocalToGeodetic({ x: stp.x, y: stp.y, z: stp.z }, GEO_ANCHOR);
        const x = stp.x;
        const y = stp.y + 3.2;
        const z = stp.z;
        items.push({
          key: `tramstop:${stp.tileKey}:${i++}`,
          kind: 'tramStop',
          text: name,
          x,
          y,
          z,
          icon: TRAM_STOP_ICON,
          color: '#ffb0a1',
          priority: 110,
          maxHeight: 2300,
          maxDistM: 2200,
          onClick: () => this.selectTramStop(name, geo.lat, geo.lon),
        });
      }
    }

    if (layers.entrances && this.osmEnricher) {
      const seenEntr = new Set<number>();
      for (const cell of this.osmEnricher.getLoadedCells()) {
        for (const e of cell.data.entrances) {
          if (seenEntr.has(e.id)) continue;
          seenEntr.add(e.id);
          const loc = geodeticToThreeLocal(e.lat, e.lon, 0, GEO_ANCHOR);
          items.push({
            key: `entrance:${e.id}`,
            kind: 'entrance',
            text: entranceTypeLabel(e.type),
            x: loc.x,
            y: loc.y + 2,
            z: loc.z,
            icon: ENTRANCE_LABEL_ICON,
            color: '#b9dcff',
            priority: 44,
            maxHeight: 700,
            maxDistM: 430,
            onClick: () => this.selectEntrance(e),
          });
        }
      }
    }

    return items;
  }

  /** Каждый кадр: загрузка OSM API по необходимости, обновление подписей и динамических трамваев. */
  private updateD6Frame(frame: { cameraHeight: number }, st: AppState, simX: number, simZ: number, focus: { lat: number; lon: number } | null): void {
    const overlay = this.overlay;
    const labels = this.labels;
    if (!overlay || !labels) return;
    const underground = st.living.metroUnderground;
    labels.setVisible(!underground);
    if (underground) return;

    const now = performance.now();
    if (this.osmEnricher && focus && now - this.lastOsmRequestAt > 700 && frame.cameraHeight <= 2800) {
      const want = st.layers.entrances || st.layers.tramVehicles || st.layers.tramTracks || st.layers.tramStops;
      if (want) {
        this.lastOsmRequestAt = now;
        this.osmEnricher.request(focus.lat, focus.lon);
      }
    }

    const cityVersion = this.city?.getDataVersion() ?? -1;
    if (this.labelStaticDirty || this.labelDataVersion !== cityVersion || this.labelLayersRef !== st.layers) {
      this.labelDataVersion = cityVersion;
      this.labelLayersRef = st.layers;
      this.labelStaticDirty = false;
      labels.setItems(this.buildLabelItems(st));
    }

    const dynamic: MapLabelItem[] = [];
    if (st.layers.tramVehicles) {
      for (const v of this.rail?.getTramLabelVehicles() ?? []) {
        dynamic.push({
          key: `tram:${v.id}`,
          kind: 'tram',
          text: v.routeText,
          x: v.x,
          y: v.y,
          z: v.z,
          priority: 130,
          maxHeight: 2300,
          maxDistM: 1500,
          onClick: () => this.selectTramById(v.id),
        });
      }
    }

    labels.update({
      cameraHeight: frame.cameraHeight,
      centerX: simX,
      centerZ: simZ,
      project: (x, y, z) => overlay.projectAnchorPoint(x, y, z),
      dynamic,
      selectedKey: null,
    });
  }

  private selectTramById(id: number): void {
    const info = this.rail?.describeAgent(id);
    if (!info) return;
    appStore.getState().select(this.agentInfoToItem('railTransit', info));
  }

  private selectStreet(name: string, lat: number, lon: number, cls: string, subclass: string, lengthM: number): void {
    const district = findDistrict(this.districtIndex, lat, lon);
    const clsLabel = streetClassLabel(cls, subclass);
    const facts: [string, string][] = [
      ['Класс дороги (OSM)', clsLabel],
      ['Участок подписи', `${Math.round(lengthM)} м`],
    ];
    if (subclass) facts.push(['Подкласс (OSM)', subclass]);
    if (district) facts.push(['Район (по границам OSM)', district]);
    const item: SearchItem = {
      id: `street:${lat.toFixed(5)}:${lon.toFixed(5)}:${name}`,
      title: name,
      subtitle: `Улица · ${clsLabel}`,
      kind: 'street',
      kindLabel: 'Улица',
      lat,
      lon,
      altitude: 0,
      range: 520,
      pitchDeg: -32,
      description: 'Название и класс улицы — из слоя transportation_name OpenMapTiles (OpenStreetMap). Подпись повёрнута вдоль линии дороги; ширина, тротуары и цвета — процедурная визуализация.',
      facts,
      warn: 'Показаны только улицы загруженных тайлов; часть мелких проездов может отсутствовать в данных OpenMapTiles.',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles',
    };
    appStore.getState().select(item);
  }

  private selectAddressPoint(x: number, z: number, housenumber: string, street: string | null, lat: number, lon: number): void {
    const hit = this.city?.pickBuildingAt(x, z);
    if (hit) {
      appStore.getState().select(this.buildingToItem(hit.tileKey, hit.buildingIndex, hit.info));
      return;
    }
    const district = findDistrict(this.districtIndex, lat, lon);
    const addr = street ? `${street}, ${housenumber}` : `дом ${housenumber}`;
    const facts: [string, string][] = [['Номер дома', housenumber]];
    if (street) facts.push(['Улица', street]);
    if (district) facts.push(['Район (по границам OSM)', district]);
    appStore.getState().select({
      id: `address:${lat.toFixed(5)}:${lon.toFixed(5)}:${housenumber}`,
      title: addr,
      subtitle: 'Адресная точка OSM',
      kind: 'building',
      kindLabel: 'Адрес',
      lat,
      lon,
      altitude: 0,
      range: 300,
      pitchDeg: -28,
      description: 'Реальная адресная точка (узел housenumber OpenMapTiles). Контур здания в загруженных тайлах не найден — показан только адрес.',
      facts,
      warn: 'Здание в загруженных тайлах не найдено; данные адреса — OpenStreetMap.',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles',
    });
  }

  private selectPark(name: string, lat: number, lon: number, areaM2: number): void {
    const district = findDistrict(this.districtIndex, lat, lon);
    const facts: [string, string][] = [['Тип', areaM2 > 0 ? 'Зелёная зона (полигон OSM)' : 'Парк / сквер (POI OSM)']];
    if (areaM2 > 0) facts.push(['Площадь (в тайле, оценка)', `${(areaM2 / 10000).toFixed(1)} га`]);
    if (district) facts.push(['Район (по границам OSM)', district]);
    appStore.getState().select({
      id: `park:${lat.toFixed(5)}:${lon.toFixed(5)}:${name}`,
      title: name,
      subtitle: 'Зелёная зона · OpenStreetMap',
      kind: 'park',
      kindLabel: 'Парк',
      lat,
      lon,
      altitude: 0,
      range: 900,
      pitchDeg: -35,
      description: 'Название зелёной зоны — из OpenMapTiles/OpenStreetMap. Границы и площадь известны только для полигонов park; для POI-парков показана реальная точка OSM. Дополнительные сведения (часы работы, инфраструктура) в загруженных тайлах отсутствуют.',
      facts,
      warn: areaM2 > 0
        ? 'Площадь рассчитана по контуру в пределах тайла (может быть обрезана); данные ограничены OpenMapTiles.'
        : 'Полигон парка в загруженных тайлах не найден — показана реальная точка POI park/garden; площадь неизвестна.',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles',
    });
  }

  private selectPoi(cls: string, subclass: string, name: string, lat: number, lon: number, cat: PoiCategoryId): void {
    const meta = POI_CATEGORIES[cat];
    const district = findDistrict(this.districtIndex, lat, lon);
    const facts: [string, string][] = [
      ['Категория', meta.label],
      ['Класс OSM', subclass ? `${cls}/${subclass}` : cls],
    ];
    if (district) facts.push(['Район (по границам OSM)', district]);
    facts.push(['Координаты OSM', `${lat.toFixed(6)}, ${lon.toFixed(6)}`]);
    appStore.getState().select({
      id: `poi:${lat.toFixed(6)}:${lon.toFixed(6)}:${name}`,
      title: name,
      subtitle: meta.label,
      kind: 'organization',
      kindLabel: meta.label,
      lat,
      lon,
      altitude: 0,
      range: 360,
      pitchDeg: -30,
      description: `Реальный объект OpenStreetMap (POI). Категория и значок определены по тегам class/subclass; здание и его облик — из реальных контуров зданий OSM, стилизация фасада процедурная.`,
      facts,
      warn: 'Точка POI в OSM может быть приблизительной (центроид или узел); этажность и конкретный подъезд не указаны. Подпись и значок — визуальная интерпретация категории.',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles',
    });
  }

  private selectTramStop(name: string, lat: number, lon: number): void {
    const routes = this.rail?.getTramRouteRefs() ?? [];
    const facts: [string, string][] = [['Тип', 'Трамвайная остановка (POI tram_stop OSM)']];
    if (routes.length) facts.push(['Маршруты (OSM, загруженные для зоны)', routes.join(', ')]);
    const district = findDistrict(this.districtIndex, lat, lon);
    if (district) facts.push(['Район (по границам OSM)', district]);
    appStore.getState().select({
      id: `tramstop:${lat.toFixed(6)}:${lon.toFixed(6)}:${name}`,
      title: name,
      subtitle: 'Трамвайная остановка · OpenStreetMap',
      kind: 'transport',
      kindLabel: 'Трамвайная остановка',
      lat,
      lon,
      altitude: 0,
      range: 320,
      pitchDeg: -28,
      description: 'Остановка из реального POI tram_stop OpenMapTiles. Навес/знак — процедурная стилизация; расписание и маршруты в MVT не содержатся (номера маршрутов подгружаются из OSM API, если доступны).',
      facts,
      warn: routes.length ? 'Расписание отсутствует; номера маршрутов — из OSM API для загруженной области.' : 'Расписание и номера маршрутов не загружены (нет данных OSM API для этой зоны).',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles',
    });
  }

  private selectEntrance(e: OsmEntrance): void {
    const addr = [e.street, e.housenumber].filter(Boolean).join(', ');
    const facts: [string, string][] = [
      ['Тип входа (OSM)', e.type],
      ['Координаты OSM', `${e.lat.toFixed(6)}, ${e.lon.toFixed(6)}`],
    ];
    if (addr) facts.push(['Адрес из OSM', addr]);
    if (e.name) facts.push(['Название', e.name]);
    const district = findDistrict(this.districtIndex, e.lat, e.lon);
    if (district) facts.push(['Район (по границам OSM)', district]);
    appStore.getState().select({
      id: `entrance:${e.id}`,
      title: `Вход в здание: ${entranceTypeLabel(e.type)}`,
      subtitle: addr || 'Реальный вход из OpenStreetMap',
      kind: 'building',
      kindLabel: 'Вход в здание',
      lat: e.lat,
      lon: e.lon,
      altitude: 0,
      range: 220,
      pitchDeg: -26,
      description: 'Реальная точка входа (тег entrance) из OpenStreetMap, загруженная через OSM API. Автоматически сгенерированные входы не добавляются; если реальных точек нет, подписи входа отсутствуют.',
      facts,
      warn: 'Принадлежность входа к конкретному зданию определяется по координатам приблизительно; данные загружаются только для области просмотра при приближении камеры.',
      source: '© OpenStreetMap contributors (ODbL), OSM API',
    });
  }

  /** Текст статистики покрытия D6 для панели диагностики (кэшируется по версиям данных). */
  private getCoverageDiagnosticsText(): string {
    const city = this.city;
    if (!city || !this.osmEnricher) return '—';
    const dataVersion = city.getDataVersion();
    const st = this.osmEnricher.getStatus();
    const rs = this.rail?.getStats();
    const sig = `${dataVersion}|${st.cellsLoaded}|${st.entrances}|${st.tramRoutes}|${st.errors}|${rs?.tramRouteRefs.join(',') ?? ''}|${rs?.tramStopsReal ?? 0}`;
    if (this.coverageCache && this.coverageCache.sig === sig) return this.coverageCache.text;
    const c = city.getCoverageStats();
    const routes = rs?.tramRouteRefs ?? [];
    const notes: string[] = [];
    if (st.entrances === 0) {
      notes.push(st.errors > 0 ? `входы в здания: OSM API ошибка (${st.lastError ?? 'сеть'})` : 'входы в здания: подгружаются при приближении (OSM API)');
    } else {
      notes.push('входы в здания: только загруженные ячейки OSM API вокруг центра обзора (не вся Москва)');
    }
    if (routes.length === 0) {
      notes.push(st.tramRoutes > 0
        ? 'маршруты трамваев не сопоставлены с загруженными путями (в зоне может не быть трамвайных линий)'
        : 'маршруты трамваев: не загружены (OSM API/зона вне сети)');
    }
    const text =
      `Улицы: имён ${c.namedStreets.length} · дорожных объектов ${c.roadObjects} · подписей ${c.streetLabels} · ` +
      `адреса: точек ${c.addressPoints} (зданий с номером ${c.buildingsWithAddress}) · парков: именованных ${c.namedParks} (полигонов ${c.parksTotal}, POI-парков ${c.parkPois}) · ` +
      `POI: больниц ${c.poisByLayer.poiHospitals}, поликлиник ${c.poisByLayer.poiClinics}, аптек ${c.poisByLayer.poiPharmacies}, полиции ${c.poisByLayer.poiPolice}, ` +
      `магазинов ${c.poisByLayer.poiShops}, рынков ${c.poisByLayer.poiMarkets}, школ ${c.poisByLayer.poiSchools}, других ${c.poisByLayer.poiOther} · ` +
      `входы OSM API: ${st.entrances} (ячеек ${st.cellsLoaded}, ошибок ${st.errors}) · трамвай: остановок ${c.tramStops} (реальных ${rs?.tramStopsReal ?? 0}), ` +
      `маршруты: ${routes.length ? routes.join(', ') : '—'}` +
      (notes.length ? ` · Неполно: ${notes.join('; ')}` : '');
    this.coverageCache = { sig, text };
    return text;
  }

  private startTour(tour: Tour): void {
    if (!tour.steps.length) return;
    if (appStore.getState().cameraMode === 'free') appStore.getState().setCameraMode('orbit');
    appStore.getState().startTour(tour);
    appStore.getState().showToast(`Тур «${tour.name}»: точка 1 из ${tour.steps.length}`, 'info');
  }

  private tourNext(): void {
    const tour = appStore.getState().activeTour;
    if (!tour) return;
    if (tour.index >= tour.steps.length - 1) {
      this.stopTour();
      appStore.getState().showToast(`Тур «${tour.name}» завершён`, 'ok');
    } else {
      appStore.getState().setTourStep(tour.index + 1);
    }
  }

  private tourPrev(): void {
    const tour = appStore.getState().activeTour;
    if (!tour) return;
    if (tour.index > 0) appStore.getState().setTourStep(tour.index - 1);
  }

  private stopTour(): void {
    if (appStore.getState().activeTour) appStore.getState().stopTour();
  }

  // ---------------------------------------------------------------------------
  // Связь состояния с движками
  // ---------------------------------------------------------------------------

  private applyLayers(layers: AppState['layers']): void {
    const underground = appStore.getState().living.metroUnderground;
    this.cesium?.applyUndergroundMode(underground);
    this.cesium?.setImageryVisible(layers.osm);
    this.districts?.setVisible(layers.districts && !underground);
    const exploringStation = appStore.getState().exploreStation != null;
    this.overlay?.setLayerVisible('metro3d', layers.metro3d && !exploringStation);
    // D7.1: эталонные станции видны в подземном режиме (и только при включённом метро)
    this.overlay?.setLayerVisible('stations3d', layers.metro3d && underground);
    this.overlay?.setLayerVisible('stationsGeneric3d', layers.metro3d && underground);
    this.overlay?.setLayerVisible('syncProbes', layers.syncProbes && !underground);
    this.overlay?.setLayerVisible('landmarks', layers.landmarks && !underground);
    this.overlay?.setLayerVisible('route', !underground);
    // В подземном режиме метро поверхность и наземный живой город скрываются
    this.overlay?.setLayerVisible('city', !underground);
    this.overlay?.setLayerVisible('living', !underground);
    if (this.city) {
      for (const key of CITY_LAYER_KEYS) this.city.setLayerVisible(key, layers[key]);
      // D6: отдельные переключатели трамвайных путей и трамвайных остановок
      this.city.setTramTracksVisible(layers.tramTracks);
      this.city.setTramStopsVisible(layers.tramStops);
    }
    this.rail?.setTramLayerVisible(layers.tramVehicles);
    this.labels?.setVisible(!underground);
    this.labelStaticDirty = true;
    this.coverageCache = null;
    // Если все слои городской поверхности выключены — не тратим сеть и CPU на загрузку тайлов
    this.tileManager?.setPaused(!CITY_LAYER_KEYS.some((key) => layers[key]));
    this.updateLandmarkCoverage(true);
  }

  /** Применение настроек «живого города» D3 к системам симуляции и слоям. */
  private applyLivingSettings(living: LivingSettings): void {
    const density = living.trafficDensity / 100;
    const paused = living.simulationPaused;
    this.traffic?.setSettings({
      carsEnabled: living.carsEnabled,
      transitEnabled: living.transitEnabled,
      density,
      paused,
    });
    this.lighting?.setEnabled(living.trafficLightsEnabled);
    this.lighting?.setPaused(paused);
    this.peds?.setSettings({
      enabled: living.pedestriansEnabled,
      density: living.pedestrianDensity / 100,
      paused,
    });
    this.rail?.setSettings({
      trainsEnabled: living.trainsEnabled,
      tramsEnabled: living.tramsEnabled,
      density,
      paused,
    });
    if (this.metro) {
      this.metro.setTrainsEnabled(living.metroTrainsEnabled);
      this.metro.setDensity(density);
      this.metro.setPaused(paused);
    }
    if (this.cesium && this.cesium.isUnderground() !== living.metroUnderground) {
      this.applyLayers(appStore.getState().layers);
    }
  }

  /** D4: свет/дымка/частицы/сезоны Three и Cesium по часу, сезону и погоде. */
  private applyEnvironment(hour: number, season: Season, weather: WeatherKind): void {
    const preset = atmosphereAtHour(hour, season);
    const fx = computeEnvironmentEffects(weather, season);
    this.cesium?.applyAtmosphere(preset, fx);
    this.overlay?.applyEnvironment(preset, fx);
    this.city?.setNightFactor(preset.night);
    this.city?.setEnvironment(season, weather);
  }

  /** D4: историческая эпоха — застройка, метро и ориентиры. */
  private applyEpoch(key: string): void {
    const epochs = this.data?.epochs;
    const year = epochs ? epochYear(epochs, key) : null;
    this.city?.setEpochYear(year);
    this.metro?.setEpochYear(year);
    this.landmarksLayer?.setEpochYear(year);
    this.dynamicCache = null;
  }

  private wireStore(): void {
    this.unsubscribeStore = appStore.subscribe((state, prev) => {
      if (state.quality !== prev.quality) {
        this.cesium?.applyQuality(state.quality);
        this.overlay?.setQuality(state.quality);
        this.city?.setQuality(state.quality);
        this.tileManager?.setQuality(state.quality);
        this.traffic?.setQuality(state.quality);
        this.peds?.setQuality(state.quality);
        this.rail?.setQuality(state.quality);
        this.metro?.setQuality(state.quality);
      }
      if (
        state.timeHour !== prev.timeHour ||
        state.season !== prev.season ||
        state.weather !== prev.weather
      ) {
        this.applyEnvironment(state.timeHour, state.season, state.weather);
      }
      if (state.epoch !== prev.epoch) {
        this.applyEpoch(state.epoch);
      }
      if (state.layers !== prev.layers) {
        this.applyLayers(state.layers);
      }
      if (state.exploreStation !== prev.exploreStation) {
        this.applyLayers(state.layers);
      }
      if (state.living !== prev.living) {
        this.applyLivingSettings(state.living);
        // D7.1–D7.4: если подземный режим выключили вручную — выходим из режима исследования станции
        if (!state.living.metroUnderground && state.exploreStation) {
          appStore.getState().setExploreStation(null);
          this.stationsLayer?.setActiveStation(null);
          this.stationsLayer?.setSuppressed(false);
          this.genericStations?.setActiveStation(null);
          this.genericStations?.setSuppressed(false);
          if (state.cameraMode === 'free') appStore.getState().setCameraMode('orbit');
        }
      }
      if (state.selected !== prev.selected) {
        const sel = state.selected;
        if (!sel || !sel.id.startsWith('agent:')) this.selectedAgent = null;
        this.highlightSelectedBuilding(sel);
      }
      if (state.cameraMode !== prev.cameraMode) {
        if (state.cameraMode === 'free') {
          // Ручное управление и тур/автополёт несовместимы — тур останавливаем
          if (state.activeTour) appStore.getState().stopTour();
          this.freeFly?.enter();
        } else {
          this.freeFly?.exit();
        }
      }
      if (state.activeTour && state.activeTour !== prev.activeTour) {
        this.flyToTourStep(state.activeTour);
      }
    });
  }

  private flyToTourStep(tour: NonNullable<AppState['activeTour']>): void {
    const step = tour.steps[tour.index];
    if (!step) return;
    this.pushCameraHistory();
    this.cesium?.flyTo({
      lat: step.ll[0],
      lon: step.ll[1],
      altitude: 0,
      range: TOUR_VIEW.range,
      pitchDeg: TOUR_VIEW.pitchDeg,
      headingDeg: 0,
      duration: TOUR_VIEW.duration,
    });
  }

  // ---------------------------------------------------------------------------
  // Диагностика и HUD
  // ---------------------------------------------------------------------------

  private wireDiagnostics(): void {
    const overlay = this.overlay;
    const cesium = this.cesium;
    const ui = this.ui;
    if (!overlay || !cesium || !ui) return;

    let syncAccum = 1;
    let hudAccum = 0;

    this.unsubscribeFrame = overlay.onFrame((frame) => {
      syncAccum += frame.dt;
      hudAccum += frame.dt;

      // D4: автоматическое течение времени (игровых минут за секунду → часов за кадр)
      const stBefore = appStore.getState();
      if (stBefore.timeAuto && frame.dt > 0) {
        appStore.getState().advanceTime((frame.dt * stBefore.timeSpeed) / 60);
      }
      const stNow = appStore.getState();
      const nightNow = atmosphereAtHour(stNow.timeHour, stNow.season).night;

      const canvas = cesium.viewer.scene.canvas;
      this.tileManager?.update(cesium.viewer.camera, canvas.clientWidth, canvas.clientHeight);
      this.updateLandmarkCoverage();
      // Центр активной симуляции — точка обзора в центре экрана (как и выбор тайлов),
      // а не точка под камерой: при взгляде под углом она может быть вне кадра и тайлов.
      const focus = this.tileManager?.getViewFocus();
      let simX = frame.cameraX;
      let simZ = frame.cameraZ;
      if (focus) {
        const p = geodeticToThreeLocal(focus.lat, focus.lon, 0, GEO_ANCHOR);
        simX = p.x;
        simZ = p.z;
      }
      this.living?.update({
        time: frame.time,
        dt: frame.dt,
        night: nightNow,
        cameraHeight: frame.cameraHeight,
        cameraX: simX,
        cameraZ: simZ,
      });
      // D6: подписи карты, OSM API (входы/трамвайные маршруты), динамические номера трамваев
      this.updateD6Frame(frame, stNow, simX, simZ, focus ?? null);
      this.agentCardAccum += frame.dt;
      if (this.agentCardAccum >= 0.45) {
        this.agentCardAccum = 0;
        this.refreshAgentCard();
      }

      if (syncAccum >= 0.35) {
        syncAccum = 0;
        const check = overlay.verifyProjection(SYNC_PROBE.lat, SYNC_PROBE.lon, SYNC_PROBE.height);
        this.latestSync = check;
        if (check && Number.isFinite(check.deltaPx)) {
          this.syncSamples++;
          if (check.deltaPx > this.syncMaxErrorPx) this.syncMaxErrorPx = check.deltaPx;
        }
      }

      if (hudAccum >= 0.2) {
        hudAccum = 0;
        const stats = overlay.stats;
        ui.setFps(stats.fps);

        const cam = cesium.getCameraStatus();
        ui.setStatusCamera(
          `${formatLat(cam.lat)} · ${formatLon(cam.lon)} · ${formatHeight(cam.height)} · курс ${normalizeDegrees(cam.headingDeg).toFixed(0)}° · наклон ${cam.pitchDeg.toFixed(0)}°`,
        );

        const check = this.latestSync;
        if (!check) {
          ui.setSyncReadout('—', false);
        } else if (!check.cesium) {
          ui.setSyncReadout('за камерой', false);
        } else {
          const ok = check.deltaPx <= 1;
          ui.setSyncReadout(`Δ ${check.deltaPx.toFixed(3)} px ${ok ? '✓' : '✗'}`, ok);
        }

        ui.setDiagnostics(
          `H ${formatHeight(stats.cameraHeight)} · near ${stats.near.toFixed(2)} · far ${Math.round(stats.far).toLocaleString('ru-RU')} м`,
          `${stats.drawCalls} draw · ${(stats.triangles / 1000).toFixed(1)}k tri · ×${overlay.pixelRatioValue.toFixed(2)}`,
        );

        const cityStatus = this.tileManager?.getStatus();
        if (cityStatus) {
          const layerStats = this.city?.getStats();
          const zoomText = cityStatus.targetZoom != null ? `z${cityStatus.targetZoom}` : '—';
          const mb = layerStats ? ` · ${(layerStats.geometryBytes / 1048576).toFixed(1)} МБ` : '';
          ui.setCityDiagnostics(
            `${zoomText} · ${cityStatus.displayedTiles}/${cityStatus.loadedTiles} тайлов · ${layerStats?.buildings ?? 0} зд. · ${layerStats?.trees ?? 0} дер. · ${layerStats?.stops ?? 0} ост. · ${layerStats?.lamps ?? 0} фон.${mb}`,
            cityStatus.lastError
              ? `ошибка: ${cityStatus.lastError}`
              : `${cityStatus.loading ? 'загрузка' : 'готово'} · очередь ${cityStatus.queued} · ${cityStatus.activeJobs}/${cityStatus.maxWorkers} · кэш ${cityStatus.cacheHits} · ${Math.round(cityStatus.avgDecodeMs)} мс`,
          );
        }
        ui.setLivingDiagnostics(this.getLivingDiagnosticsText());
        const envInfo = overlay.getEnvironmentInfo();
        const lmStats = this.landmarksLayer?.getStats();
        const weatherLabel = WEATHER_PRESETS[stNow.weather]?.label ?? stNow.weather;
        const seasonLabel = SEASON_PRESETS[stNow.season]?.label ?? stNow.season;
        const epochLabel = this.data?.epochs.meta[stNow.epoch]?.label ?? stNow.epoch;
        ui.setEnvDiagnostics(
          `${fmtHour(stNow.timeHour)} · ${weatherLabel} · ${seasonLabel} · эпоха: ${epochLabel} · частиц ${envInfo.particles} · ориентиров ${lmStats?.visible ?? 0}/${lmStats?.total ?? 0} · избранное ${stNow.favorites.length}${this.lastRoute ? ` · маршрут: ${this.lastRoute.ok ? 'построен' : 'не построен'}` : ''}`,
        );
        const bs = this.city?.getBuildingStatsSummary();
        if (bs) {
          ui.setBuildingDiagnostics(
            `${bs.buildings} · частей ${bs.parts} · без высоты ${bs.noHeight} · макс ${Math.round(bs.maxHeight)} м · тайлов ${bs.tiles}`,
          );
        }
        ui.setCoverageDiagnostics(this.getCoverageDiagnosticsText());
      }
    });
  }

  private getLivingDiagnosticsText(): string {
    const parts: string[] = [];
    const ts = this.traffic?.getStats();
    if (ts) parts.push(`авто ${ts.cars} · ОТ ${ts.transit} (маршр. ${ts.routes}) · полос ${ts.graphLanes} · светофор. узлов ${ts.signalNodes}`);
    const ps = this.peds?.getStats();
    if (ps) parts.push(`пеш. ${ps.total} (ждут свет ${ps.waitingSignal})`);
    const rs = this.rail?.getStats();
    if (rs) parts.push(`ж/д ${rs.trains} · трамв. ${rs.trams}`);
    const ms = this.metro?.getStats();
    if (ms) parts.push(`метро ${ms.trains}`);
    const ls = this.lighting?.getStats();
    if (ls) parts.push(`светофоров ${ls.vehicleHeads}+${ls.pedHeads}`);
    return parts.join(' · ') || '—';
  }

  // ---------------------------------------------------------------------------
  // D3: выбор транспорта/пешеходов/поездов мышью и карточки
  // ---------------------------------------------------------------------------

  private getInteractiveSystems(): { key: AgentSystemKey; system: LivingInteractiveSystem }[] {
    const out: { key: AgentSystemKey; system: LivingInteractiveSystem }[] = [];
    if (this.traffic) out.push({ key: 'traffic', system: this.traffic });
    if (this.peds) out.push({ key: 'pedestrians', system: this.peds });
    if (this.rail) out.push({ key: 'railTransit', system: this.rail });
    if (this.metro) out.push({ key: 'metro', system: this.metro });
    return out;
  }

  private installAgentPicking(container: HTMLElement): void {
    let downX = 0;
    let downY = 0;
    let downT = 0;
    let downButton = -1;
    let downId = -1;
    container.addEventListener(
      'pointerdown',
      (e) => {
        downX = e.clientX;
        downY = e.clientY;
        downT = performance.now();
        downButton = e.button;
        downId = e.pointerId;
      },
      true,
    );
    container.addEventListener(
      'pointerup',
      (e) => {
        if (downButton !== 0 || e.button !== 0 || e.pointerId !== downId) return;
        if (performance.now() - downT > 700) return;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
        const state = appStore.getState();
        if (state.cameraMode === 'free' || document.pointerLockElement) return;
        const rect = container.getBoundingClientRect();
        this.pickAt(e.clientX - rect.left, e.clientY - rect.top);
      },
      true,
    );
  }

  /** D4: выбор объекта кликом — агент D3 → ориентир/вокзал/мост → здание. */
  private pickAt(x: number, y: number): void {
    if (this.pickAgentAt(x, y)) return;
    const overlay = this.overlay;
    const cesium = this.cesium;
    if (!overlay || !cesium) return;
    const state = appStore.getState();
    const underground = state.living.metroUnderground;
    if (underground) return;

    const canvas = cesium.viewer.scene.canvas;
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    const ndc = new Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1);
    const raycaster = new Raycaster();
    raycaster.setFromCamera(ndc, overlay.camera);

    const tryLandmark = (): boolean => {
      if (!this.landmarksLayer || !state.layers.landmarks) return false;
      const hit = this.landmarksLayer.pickByRay(raycaster);
      if (!hit) return false;
      const item = this.landmarkPickToItem(hit);
      if (!item) return false;
      appStore.getState().select(item);
      return true;
    };

    if (tryLandmark()) return;

    if (this.city && state.layers.buildings) {
      const hit = this.city.pickBuildingByRay(raycaster);
      if (hit) {
        appStore.getState().select(this.buildingToItem(hit.tileKey, hit.buildingIndex, hit.info));
        return;
      }
    }

    const geo = cesium.pickEllipsoidAtCanvas(x, y);
    if (geo) {
      const local = geodeticToThreeLocal(geo.lat, geo.lon, 0, GEO_ANCHOR);
      if (this.city && state.layers.buildings) {
        const hit2 = this.city.pickBuildingAt(local.x, local.z);
        if (hit2) {
          appStore.getState().select(this.buildingToItem(hit2.tileKey, hit2.buildingIndex, hit2.info));
          return;
        }
      }
      // Запасной вариант для крупных ориентиров: ближайший якорь в пределах 18 px
      if (this.landmarksLayer && state.layers.landmarks) {
        let best: LandmarkPickInfo | null = null;
        let bestD = 18 * 18;
        for (const pt of this.landmarksLayer.getPickables()) {
          const p = overlay.projectAnchorPoint(pt.x, pt.y, pt.z);
          if (!p || !p.onScreen) continue;
          const d = (p.x - x) ** 2 + (p.y - y) ** 2;
          if (d <= bestD) {
            bestD = d;
            best = pt;
          }
        }
        if (best) {
          const item = this.landmarkPickToItem(best);
          if (item) appStore.getState().select(item);
        }
      }
    }
  }

  private landmarkPickToItem(p: LandmarkPickInfo): SearchItem | null {
    const extra = EXTRA_PLACES.find((e) => e.id === p.id);
    if (extra) {
      const geo = threeLocalToGeodetic({ x: p.x, y: 0, z: p.z }, GEO_ANCHOR);
      const district = findDistrict(this.districtIndex, geo.lat, geo.lon);
      const facts: [string, string][] = [...extra.facts];
      if (district) facts.push(['Район (по границам OSM)', district]);
      return {
        id: extra.id,
        title: extra.name,
        subtitle: extra.kind === 'bridge' ? 'Мост' : 'Железнодорожный вокзал',
        kind: extra.kind,
        kindLabel: extra.kind === 'bridge' ? 'Мост' : 'Вокзал',
        lat: extra.lat,
        lon: extra.lon,
        altitude: 0,
        range: 620,
        pitchDeg: -24,
        description: extra.desc,
        facts,
        warn: extra.warn,
        source: 'Справочные данные D4 (приближённые координаты, датировка и модель)',
      };
    }
    const lm = this.data?.catalog.landmarks.find((l) => l.name === p.name);
    if (!lm) return null;
    const district = findDistrict(this.districtIndex, lm.lat, lm.lon);
    const facts: [string, string][] = [...lm.facts];
    if (district) facts.push(['Район (по границам OSM)', district]);
    return {
      id: `landmark-pick:${lm.builder}`,
      title: lm.name,
      subtitle: lm.kind,
      kind: 'landmark',
      kindLabel: 'Достопримечательность',
      lat: lm.lat,
      lon: lm.lon,
      altitude: 0,
      range: 700,
      pitchDeg: -24,
      description: lm.desc,
      facts,
      warn: lm.warn,
      source: lm.source,
    };
  }

  private buildingToItem(tileKey: string, buildingIndex: number, b: BuildingInfo): SearchItem {
    const addr = b.houseNumber && b.nearestStreet
      ? `${b.nearestStreet}, ${b.houseNumber}`
      : b.houseNumber
        ? `дом ${b.houseNumber}`
        : null;
    const name = addr ?? (b.poiNames.length ? b.poiNames[0] : `Здание (${Math.round(b.height)} м)`);
    const district = findDistrict(this.districtIndex, b.centroidLat, b.centroidLon);
    const facts: [string, string][] = [];
    if (addr) facts.push(['Адрес', addr]);
    if (b.poiNames.length) facts.push(['Название / POI', b.poiNames.join(', ')]);
    facts.push(['Высота', `${Math.round(b.height)} м ${b.hasDataHeight ? '(render_height OSM)' : '(визуальная оценка)'}`]);
    facts.push(['Этажность (оценка)', `≈ ${b.floorsEst}`]);
    facts.push(['Тип здания (процедурно)', epochStyleLabel(b.style)]);
    if (b.nearestStreet) facts.push(['Улица', b.nearestStreet]);
    if (district) facts.push(['Район (по границам OSM)', district]);
    if (b.isPart) facts.push(['Часть 3D-модели', `render_min_height ${b.minHeight} м`]);
    facts.push(['Год постройки', 'нет данных в MVT-тайлах']);
    facts.push(['Тайл / индекс', `${tileKey} · #${buildingIndex}`]);
    return {
      id: `building:${tileKey}:${buildingIndex}`,
      title: name,
      subtitle: `Здание${b.nearestStreet ? ` · ${b.nearestStreet}` : ''} · ${Math.round(b.height)} м`,
      kind: 'building',
      kindLabel: addr ? 'Здание / адрес' : 'Здание',
      lat: b.centroidLat,
      lon: b.centroidLon,
      altitude: 0,
      range: 360,
      pitchDeg: -28,
      description: `Здание из загруженного тайла ${tileKey}. Контур и высота — OpenStreetMap/OpenMapTiles; архитектурный стиль, этажность и форма крыши — процедурная оценка.`,
      facts,
      warn: 'Год постройки в MVT-тайлах отсутствует; стиль и этажность — процедурные оценки; контур может быть обрезан границей тайла.',
      source: '© OpenStreetMap contributors (ODbL), OpenMapTiles; атрибуция по загруженным тайлам.',
      aliases: [b.nearestStreet ?? '', b.houseNumber ?? '', ...b.poiNames],
    };
  }

  /** Поиск ближайшего к экранной точке (CSS px) агента D3 и открытие карточки. */
  private pickAgentAt(x: number, y: number): { system: AgentSystemKey; agentId: number } | null {
    const overlay = this.overlay;
    if (!overlay) return null;
    const underground = appStore.getState().living.metroUnderground;
    let best: { system: AgentSystemKey; agentId: number } | null = null;
    let bestD = 26 * 26;
    for (const { key, system } of this.getInteractiveSystems()) {
      if (underground && key !== 'metro') continue;
      const points: LivingPickPoint[] = system.getPickables();
      for (const pt of points) {
        const p = overlay.projectAnchorPoint(pt.x, pt.y, pt.z);
        if (!p || !p.onScreen) continue;
        const dx = p.x - x;
        const dy = p.y - y;
        const d = dx * dx + dy * dy;
        if (d <= bestD) {
          bestD = d;
          best = { system: key, agentId: pt.agentId };
        }
      }
    }
    if (!best) return null;
    const info = this.describeAgentBySystem(best.system, best.agentId);
    if (!info) return null;
    this.selectedAgent = best;
    appStore.getState().select(this.agentInfoToItem(best.system, info));
    return best;
  }

  private describeAgentBySystem(system: AgentSystemKey, agentId: number): LivingAgentInfo | null {
    switch (system) {
      case 'traffic':
        return this.traffic?.describeAgent(agentId) ?? null;
      case 'pedestrians':
        return this.peds?.describeAgent(agentId) ?? null;
      case 'railTransit':
        return this.rail?.describeAgent(agentId) ?? null;
      case 'metro':
        return this.metro?.describeAgent(agentId) ?? null;
      default:
        return null;
    }
  }

  private agentInfoToItem(system: AgentSystemKey, info: LivingAgentInfo): SearchItem {
    const geo = threeLocalToGeodetic({ x: info.x, y: info.y, z: info.z }, GEO_ANCHOR);
    return {
      id: `agent:${system}:${info.agentId}`,
      title: info.title,
      subtitle: info.subtitle,
      kind: 'transport',
      kindLabel: info.kindLabel,
      lat: geo.lat,
      lon: geo.lon,
      altitude: Math.max(0, geo.h),
      range: 240,
      pitchDeg: -26,
      description: info.description,
      facts: info.facts,
      warn: info.warn,
      source: info.source,
    };
  }

  private refreshAgentCard(): void {
    const sel = this.selectedAgent;
    if (!sel) return;
    const current = appStore.getState().selected;
    const expectedId = `agent:${sel.system}:${sel.agentId}`;
    if (!current || current.id !== expectedId) {
      this.selectedAgent = null;
      return;
    }
    const info = this.describeAgentBySystem(sel.system, sel.agentId);
    if (!info) return;
    appStore.getState().select(this.agentInfoToItem(sel.system, info));
  }

  private getAgentScreenSample(): { system: AgentSystemKey; agentId: number; x: number; y: number }[] {
    const overlay = this.overlay;
    if (!overlay) return [];
    const underground = appStore.getState().living.metroUnderground;
    const out: { system: AgentSystemKey; agentId: number; x: number; y: number }[] = [];
    for (const { key, system } of this.getInteractiveSystems()) {
      if (underground && key !== 'metro') continue;
      for (const pt of system.getPickables()) {
        const p = overlay.projectAnchorPoint(pt.x, pt.y, pt.z);
        if (p && p.onScreen) out.push({ system: key, agentId: pt.agentId, x: p.x, y: p.y });
      }
    }
    return out;
  }

  private installDebugApi(): void {
    if (!this.cesium || !this.overlay || !this.data) return;
    const cesium = this.cesium;
    const overlay = this.overlay;
    const debug: Moscow3dDebug = {
      data: this.data,
      store: appStore,
      viewer: cesium.viewer,
      overlay,
      tileManager: this.tileManager,
      verifySync: () => overlay.verifyProjection(SYNC_PROBE.lat, SYNC_PROBE.lon, SYNC_PROBE.height),
      selectPlace: (id: string) => {
        const item = this.index.find((p) => p.id === id);
        if (!item) return false;
        this.pickPlace(item);
        return true;
      },
      setCameraMode: (mode) => appStore.getState().setCameraMode(mode),
      setTimeOfDay: (mode) => appStore.getState().setTimeOfDay(mode),
      setTimeHour: (hour) => appStore.getState().setTimeHour(hour),
      setWeather: (weather) => appStore.getState().setWeather(weather),
      setSeason: (season) => appStore.getState().setSeason(season),
      setEpoch: (key) => appStore.getState().setEpoch(key),
      cameraBack: () => this.cameraBack(),
      buildRoute: (from, to, mode) => this.buildRoute(from, to, mode),
      clearRoute: () => this.clearRoute(),
      pickAt: (x, y) => this.pickAt(x, y),
      searchItems: (query, limit = 14) => this.searchItems(query, limit),
      geocodeAddress: (query, limit = 6) => this.geocodeAddress(query, limit),
      getCityHighlight: () => (this.city ? { active: this.city.hasHighlight() } : null),
      selectDistrict: (name) => this.selectDistrict(name),
      auditBuildings: () => this.runBuildingAudit(),
      getGraph: () => this.traffic?.getGraph() ?? null,
      pickProbe: (x, y) => {
        const ov = this.overlay;
        const cs = this.cesium;
        const city = this.city;
        if (!ov || !cs || !city) return null;
        const canvas = cs.viewer.scene.canvas;
        const ndc = new Vector2((x / Math.max(1, canvas.clientWidth)) * 2 - 1, -(y / Math.max(1, canvas.clientHeight)) * 2 + 1);
        const rc = new Raycaster();
        rc.setFromCamera(ndc, ov.camera);
        const rayHit = city.pickBuildingByRay(rc);
        const lmHit = this.landmarksLayer?.pickByRay(rc) ?? null;
        const geo = cs.pickEllipsoidAtCanvas(x, y);
        let at: string | null = null;
        if (geo) {
          const local = geodeticToThreeLocal(geo.lat, geo.lon, 0, GEO_ANCHOR);
          const h2 = city.pickBuildingAt(local.x, local.z);
          if (h2) at = `${h2.tileKey}:${h2.buildingIndex}`;
        }
        const dir = ov.camera.getWorldDirection(new Vector3());
        return {
          ray: rayHit ? `${rayHit.tileKey}:${rayHit.buildingIndex}` : null,
          lm: lmHit ? lmHit.name : null,
          geo,
          at,
          camPos: ov.camera.position.toArray().map((v) => Math.round(v)),
          camDir: dir.toArray().map((v) => +v.toFixed(2)),
        };
      },
      setLiving: (partial) => appStore.getState().setLiving(partial),
      exploreStation: (name: string) => this.exploreStation(name),
      exitStation: () => this.exitStation(),
      getStationsStats: () => this.stationsLayer?.getStats() ?? null,
      getGenericStationsStats: () => this.genericStations?.getStats() ?? null,
      auditGenericStations: () => this.genericStations?.auditAll() ?? null,
      getStationMeta: (name: string) => this.genericStations?.getStationMeta(name) ?? null,
      pickAgentAt: (x, y) => this.pickAgentAt(x, y),
      getAgentScreenSample: () => this.getAgentScreenSample(),
      flyTo: (lat, lon, range = 1200, pitchDeg = -35) =>
        cesium.flyTo({ lat, lon, altitude: 0, range, pitchDeg, headingDeg: 0 }),
      setView: (lat, lon, height, headingDeg = 0, pitchDeg = -35) => {
        cesium.setView(lat, lon, height, headingDeg, pitchDeg);
        this.tileManager?.invalidate();
      },
      getState: () => {
        const state = appStore.getState();
        const stats = overlay.stats;
        return {
          camera: cesium.getCameraStatus(),
          three: {
            fps: stats.fps,
            drawCalls: stats.drawCalls,
            triangles: stats.triangles,
            near: stats.near,
            far: stats.far,
            cameraHeight: stats.cameraHeight,
            currentOrigin: stats.currentOrigin,
            lastProjectionErrorPx: stats.lastProjectionErrorPx,
          },
          sync: this.latestSync,
          syncSamples: this.syncSamples,
          syncMaxErrorPx: this.syncMaxErrorPx,
          layers: state.layers,
          cameraMode: state.cameraMode,
          quality: state.quality,
          timeOfDay: state.timeOfDay,
          timeHour: state.timeHour,
          timeAuto: state.timeAuto,
          timeSpeed: state.timeSpeed,
          weather: state.weather,
          season: state.season,
          epoch: state.epoch,
          favorites: state.favorites.length,
          district: this.selectedDistrictName,
          buildingAudit: this.lastAuditReport
            ? {
                tiles: this.lastAuditReport.tiles,
                buildings: this.lastAuditReport.buildings,
                parts: this.lastAuditReport.parts,
                invalidContours: this.lastAuditReport.invalidContours,
                duplicateCandidates: this.lastAuditReport.duplicateCandidates,
                suspiciousOverlaps: this.lastAuditReport.suspiciousOverlaps,
                outOfContour: this.lastAuditReport.outOfContour,
                outOfContourChecked: this.lastAuditReport.outOfContourChecked,
              }
            : null,
          env: overlay.getEnvironmentInfo(),
          landmarks: this.landmarksLayer?.getStats() ?? null,
          route: this.lastRoute
            ? {
                ok: this.lastRoute.ok,
                mode: this.lastRoute.mode,
                distanceM: this.lastRoute.distanceM,
                durationMin: this.lastRoute.durationMin,
                pathPoints: this.lastRoute.path.length,
              }
            : null,
          livingSettings: state.living,
          selected: state.selected?.id ?? null,
          activeTour: state.activeTour?.name ?? null,
          flySpeed: state.flySpeed,
          city: {
            tiles: this.tileManager?.getStatus() ?? null,
            layer: this.city?.getStats() ?? null,
            initError: this.cityInitError,
          },
          living: this.living?.getStats() ?? null,
          d3: {
            traffic: this.traffic?.getStats() ?? null,
            lights: this.lighting?.getStats() ?? null,
            pedestrians: this.peds?.getStats() ?? null,
            rail: this.rail?.getStats() ?? null,
            metro: this.metro?.getStats() ?? null,
            graphVersion: this.traffic?.getGraph()?.version ?? null,
          },
          d6: {
            labels: this.labels?.getVisibleStats() ?? null,
            osm: this.osmEnricher?.getStatus() ?? null,
            coverage: this.getCoverageDiagnosticsText(),
            tramRoutes: this.rail?.getTramRouteRefs() ?? [],
            tileKeys: this.city?.getTileKeysDebug() ?? null,
            tramVehicles: this.rail?.getTramLabelVehicles() ?? [],
          },
          d7: {
            exploreStation: state.exploreStation,
            stations: this.stationsLayer?.getStats() ?? null,
            generic: this.genericStations?.getStats() ?? null,
          },
        };
      },
    };
    window.__MOSCOW3D__ = debug;
  }

  dispose(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.unsubscribeFrame?.();
    this.unsubscribeFrame = null;
    this.freeFly?.dispose();
    this.freeFly = null;
    this.tileManager?.dispose();
    this.tileManager = null;
    this.selectedAgent = null;
    this.graphKeeper?.dispose();
    this.graphKeeper = null;
    this.traffic = null;
    this.lighting = null;
    this.peds = null;
    this.rail = null;
    this.living?.dispose();
    this.living = null;
    this.livingLayer = null;
    this.overlay?.dispose();
    this.overlay = null;
    this.stationsLayer = null;
    this.genericStations = null;
    this.city = null;
    this.districts?.dispose();
    this.districts = null;
    this.cesium?.destroy();
    this.cesium = null;
    this.ui?.dispose();
    this.ui = null;
    if (window.__MOSCOW3D__) delete window.__MOSCOW3D__;
  }
}

