import type { StoreApi } from 'zustand/vanilla';
import type { AppState } from './store';
import type { CameraMode, QualityKey } from './config';
import type { WorldData } from '../world/types';
import type { CameraStatus } from '../cesium/CesiumScene';
import type { CesiumScene } from '../cesium/CesiumScene';
import type { ProjectionCheck, ThreeOverlay } from '../three/ThreeOverlay';
import type { GeoOrigin } from '../three/GeoMath';
import type { TileManager, TileManagerStatus } from '../city/TileManager';
import type { CityLayerStats } from '../three/layers/CityLayer';
import type { TimeOfDay } from '../three/atmosphere';
import type { Season, WeatherKind } from '../three/weather';
import type { RouteMode } from '../city/living/routing';
import type { LaneGraph } from '../city/living/graph';
import type { SearchItem } from '../world/search';
import type { BuildingAuditReport } from '../city/buildingAudit';
import type { LivingCityStats } from '../city/living/LivingCity';
import type { LivingSettings } from './store';

export interface DebugD3Stats {
  traffic: {
    cars: number;
    transit: number;
    routes: number;
    active: number;
    graphLanes: number;
    graphNodes: number;
    signalNodes: number;
    stoppedAtSignal: number;
  } | null;
  lights: { signalNodes: number; vehicleHeads: number; pedHeads: number } | null;
  pedestrians: { total: number; walking: number; waitingSignal: number; waitingTraffic: number; inTransition: number; rendered: number } | null;
  rail: {
    vehicles: number;
    trains: number;
    trams: number;
    lines: number;
    railLines: number;
    tramLines: number;
    platforms: number;
    tramRouteRefs?: string[];
    tramStopsReal?: number;
    tramStopsSimulated?: number;
  } | null;
  metro: { trains: number; lines: number; stations: number; trainsEnabled: boolean } | null;
  graphVersion: number | null;
}

export interface DebugD6Stats {
  labels: {
    total: number;
    byKind: Record<string, number>;
    sourceTotal?: number;
    sourceByKind?: Record<string, number>;
    debug?: {
      candidates: number;
      candByKind: Record<string, number>;
      onScreenByKind: Record<string, number>;
      collidedByKind: Record<string, number>;
      offscreenByKind: Record<string, number>;
      samples?: { kind: string; x: number; y: number; w: number; h: number; reason: string }[];
    };
  } | null;
  osm: {
    cellsLoaded: number;
    entrances: number;
    tramRoutes: number;
    tramStops: number;
    inflight: number;
    errors: number;
    lastError: string | null;
    cacheHits: number;
    networkLoads: number;
  } | null;
  coverage: string;
  tramRoutes: string[];
  tileKeys?: { all: string[]; displayed: string[] } | null;
  tramVehicles?: { id: number; x: number; y: number; z: number; routeText: string }[];
}

export interface DebugState {
  camera: CameraStatus;
  three: {
    fps: number;
    drawCalls: number;
    triangles: number;
    near: number;
    far: number;
    cameraHeight: number;
    currentOrigin: GeoOrigin;
    lastProjectionErrorPx: number;
  };
  sync: ProjectionCheck | null;
  syncSamples: number;
  syncMaxErrorPx: number;
  layers: AppState['layers'];
  cameraMode: CameraMode;
  quality: QualityKey;
  timeOfDay: TimeOfDay;
  timeHour: number;
  timeAuto: boolean;
  timeSpeed: number;
  weather: WeatherKind;
  season: Season;
  epoch: string;
  favorites: number;
  district: string | null;
  buildingAudit: {
    tiles: number;
    buildings: number;
    parts: number;
    invalidContours: number;
    duplicateCandidates: number;
    suspiciousOverlaps: number;
    outOfContour: number;
    outOfContourChecked: number;
  } | null;
  env: { hour: number; weather: string | null; season: string | null; particles: number };
  landmarks: { total: number; visible: number } | null;
  route: { ok: boolean; mode: RouteMode; distanceM: number; durationMin: number; pathPoints: number } | null;
  livingSettings: LivingSettings;
  selected: string | null;
  activeTour: string | null;
  flySpeed: number;
  city: {
    tiles: TileManagerStatus | null;
    layer: CityLayerStats | null;
    initError: string | null;
  };
  living: LivingCityStats | null;
  d3: DebugD3Stats;
  /** D6: подписи, OSM API (входы/трамвайные маршруты) и статистика покрытия. */
  d6: DebugD6Stats;
  /** D7.1: активная эталонная станция и статистика слоя. */
  d7?: {
    exploreStation: string | null;
    stations: { count: number; active: string | null; names: string[] } | null;
    generic: {
      total: number;
      built: number;
      active: string | null;
      cached: string[];
      byArchetype: Record<string, number>;
    } | null;
  };
}

/**
 * Отладочный интерфейс, доступный в консоли браузера как window.__MOSCOW3D__.
 * Используется для автоматической проверки синхронизации Cesium ↔ Three и слоёв.
 */
export interface Moscow3dDebug {
  data: WorldData;
  store: StoreApi<AppState>;
  viewer: CesiumScene['viewer'];
  overlay: ThreeOverlay;
  tileManager: TileManager | null;
  /** Проверка проекции шпиля Кремля (реальные координаты) в Cesium и Three. */
  verifySync: () => ProjectionCheck | null;
  /** Выбрать место по id из поискового индекса (например, 'landmark:...'). */
  selectPlace: (id: string) => boolean;
  setCameraMode: (mode: CameraMode) => void;
  /** Время суток D2/D4: 'dawn' | 'morning' | 'day' | 'sunset' | 'night'. */
  setTimeOfDay: (mode: TimeOfDay) => void;
  /** D4: непрерывное время суток (часы 0..24). */
  setTimeHour: (hour: number) => void;
  /** D4: погода. */
  setWeather: (weather: WeatherKind) => void;
  /** D4: сезон. */
  setSeason: (season: Season) => void;
  /** D4: историческая эпоха (ключ epochs.json). */
  setEpoch: (key: string) => void;
  /** D4: вернуться к предыдущему положению камеры. */
  cameraBack: () => void;
  /** D4: построить маршрут между двумя точками (строки — названия/адреса из поиска). */
  buildRoute: (from: string, to: string, mode: RouteMode) => boolean;
  clearRoute: () => void;
  /** D4: выбор объекта кликом в экранных координатах (CSS px относительно canvas). */
  pickAt: (x: number, y: number) => void;
  /** D4: поиск с учётом загруженных тайлов города. */
  searchItems: (query: string, limit?: number) => SearchItem[];
  /** D8: адресный поиск по всей Москве (внешний геокодер с кэшем). */
  geocodeAddress: (query: string, limit?: number) => Promise<SearchItem[]>;
  /** D8: состояние подсветки выбранного здания (контур на карте). */
  getCityHighlight: () => { active: boolean } | null;
  /** D5: перелёт к району по названию из districts.json (null — снять выделение). */
  selectDistrict: (name: string | null) => boolean;
  /** D5: аудит зданий по отображаемым тайлам (дубли, контуры, пересечения, выход за контур). */
  auditBuildings: () => BuildingAuditReport | null;
  /** D4: текущий граф полос (для диагностики маршрутов). */
  getGraph: () => LaneGraph | null;
  /** D4: диагностика выбора объекта в экранной точке (луч Three + подложка Cesium). */
  pickProbe: (x: number, y: number) => {
    ray: string | null;
    lm: string | null;
    geo: { lat: number; lon: number } | null;
    at: string | null;
    camPos: number[];
    camDir: number[];
  } | null;
  /** Настройки живого города D3 (типы транспорта, плотность, пауза, подземный режим). */
  setLiving: (partial: Partial<LivingSettings>) => void;
  /** D7.1: войти внутрь эталонной станции метро («Исследовать станцию»). */
  exploreStation: (name: string) => void;
  /** D7.1: выйти из станции на поверхность Москвы. */
  exitStation: () => void;
  /** D7.1: статистика слоя эталонных станций. */
  getStationsStats: () => { count: number; active: string | null; names: string[] } | null;
  /** D7.4: статистика ленивого слоя универсальных станций. */
  getGenericStationsStats: () => {
    total: number;
    built: number;
    active: string | null;
    cached: string[];
    byArchetype: Record<string, number>;
  } | null;
  /** D7.4: аудит — построить и проверить все универсальные станции по очереди. */
  auditGenericStations: () => {
    total: number;
    built: number;
    failed: string[];
    minMeshes: number;
    archetypes: Record<string, number>;
  } | null;
  /** D7.4: метаданные универсальной станции (архетип, глубина, приближённость). */
  getStationMeta: (name: string) => {
    name: string;
    archetype: string;
    depth: number;
    baseHeight: number;
    approxDepth: boolean;
    approxType: boolean;
    transfer: boolean;
    lines: string[];
  } | null;
  /** Выбор агента D3 в экранных координатах (CSS px относительно canvas) для отладки/тестов. */
  pickAgentAt: (x: number, y: number) => { system: string; agentId: number } | null;
  /** Экранные координаты активных агентов D3 (для проверки кликом). */
  getAgentScreenSample: () => { system: string; agentId: number; x: number; y: number }[];
  flyTo: (lat: number, lon: number, range?: number, pitchDeg?: number) => void;
  /** Мгновенно поставить камеру: широта/долгота/высота (м над эллипсоидом), курс и наклон в градусах. */
  setView: (lat: number, lon: number, height: number, headingDeg?: number, pitchDeg?: number) => void;
  getState: () => DebugState;
}

declare global {
  interface Window {
    __MOSCOW3D__?: Moscow3dDebug;
  }
}
