import type { GeoOrigin } from '../three/GeoMath';

export type QualityKey = 'low' | 'medium' | 'high';
export type CameraMode = 'orbit' | 'free';

export const APP_NAME = 'MOSCOW 3D';
export const STORAGE_KEY = 'moscow3d_v2_prefs';

/** Центр Москвы (для справки и якорной ENU-системы). */
export const GEO_ANCHOR: GeoOrigin = { lat: 55.7558, lon: 37.6173, h: 0 };

/** Стартовый вид: юг центра, взгляд на север в сторону Кремля. */
export const HOME_VIEW = {
  lon: 37.6173,
  lat: 55.7435,
  height: 3600,
  headingDeg: 0,
  pitchDeg: -38,
} as const;

export const OSM_IMAGERY_URL = 'https://tile.openstreetmap.org/';
export const OSM_MAX_LEVEL = 19;

/** TileJSON OpenFreeMap (векторные тайлы для 3D-слоя; используется на следующих этапах). */
export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

/** Опциональный токен Cesium ion (без него — OSM-подложка и эллипсоидный terrain). */
export const CESIUM_ION_TOKEN: string | undefined = (import.meta.env.VITE_CESIUM_ION_TOKEN as string | undefined)?.trim() || undefined;

export interface QualityPreset {
  key: QualityKey;
  label: string;
  hint: string;
  /** Масштаб разрешения Cesium (меньше — резче и тяжелее). */
  cesiumResolutionScale: number;
  /** Максимальная ошибка экранного пространства для глобуса/3D Tiles. */
  maximumScreenSpaceError: number;
  /** Бюджет пикселей слоя Three.js, млн пикселей. */
  threePixelBudgetMp: number;
  threeMaxPixelRatio: number;
  threeMinPixelRatio: number;
  shadows: boolean;
}

export const QUALITY_PRESETS: Record<QualityKey, QualityPreset> = {
  low: {
    key: 'low',
    label: 'Низкое',
    hint: 'Максимальная плавность: меньше пикселей, без теней',
    cesiumResolutionScale: 1.2,
    maximumScreenSpaceError: 4,
    threePixelBudgetMp: 2.2,
    threeMaxPixelRatio: 1,
    threeMinPixelRatio: 0.7,
    shadows: false,
  },
  medium: {
    key: 'medium',
    label: 'Среднее',
    hint: 'Баланс качества и производительности',
    cesiumResolutionScale: 1.0,
    maximumScreenSpaceError: 2.5,
    threePixelBudgetMp: 3.8,
    threeMaxPixelRatio: 1.35,
    threeMinPixelRatio: 0.75,
    shadows: false,
  },
  high: {
    key: 'high',
    label: 'Высокое',
    hint: 'Максимум детализации: суперсэмплинг и тени',
    cesiumResolutionScale: 0.9,
    maximumScreenSpaceError: 1.5,
    threePixelBudgetMp: 8.4,
    threeMaxPixelRatio: 2,
    threeMinPixelRatio: 1,
    shadows: true,
  },
};

export interface CityQualityPreset {
  /** Максимум одновременно отображаемых/загружаемых тайлов городской поверхности. */
  maxTiles: number;
  /** Высота камеры (м), до которой грузятся тайлы z14 (со зданиями). */
  z14MaxHeight: number;
  /** Высота камеры (м), до которой грузятся тайлы z13 (дальний обзор, без зданий). */
  z13MaxHeight: number;
  /** Максимальная горизонтальная дальность загрузки тайлов от точки под камерой, м. */
  maxRangeM: number;
  /** Наклонная дистанция до тайла (м), ближе которой нужен LOD1 зданий. */
  lod1DistM: number;
  /** Наклонная дистанция (м), ближе которой видны деревья. */
  treesDistM: number;
  /** Наклонная дистанция (м), ближе которой видны дорожная разметка, переходы и мелкие детали улиц. */
  markingsDistM: number;
  /** Наклонная дистанция (м), ближе которой генерируется LOD2 зданий (балконы, подъезды, карнизы); 0 — выкл. */
  lod2DistM: number;
  /** Бюджеты LOD2 на один тайл. */
  maxLod2Balconies: number;
  maxLod2Entrances: number;
  maxLod2Trims: number;
  /** Бюджет кэша загруженных тайлов (геометрия в памяти/GPU). */
  maxLoadedTiles: number;
  /** Максимум параллельных задач декодирования/загрузки. */
  maxWorkers: number;
  // --- D3: живой город (бюджеты при плотности 100%, дополнительно масштабируются высотой камеры) ---
  /** Максимум одновременно активных автомобилей (легковые, такси, фургоны, грузовики). */
  maxCars: number;
  /** Максимум одновременно активных пешеходов. */
  maxPedestrians: number;
  /** Максимум единиц общественного транспорта на дорогах (автобусы/электробусы). */
  maxTransit: number;
  /** Максимум поездов на ж/д путях. */
  maxRailVehicles: number;
  /** Максимум трамваев. */
  maxTrams: number;
  /** Базовый радиус активной симуляции вокруг камеры, м. */
  livingRadiusM: number;
  /** Дистанция, ближе которой транспорт/пешеходы рисуются детальной моделью, м. */
  livingDetailDistM: number;
  /** Поездов метро на линию в одном направлении. */
  metroTrainsPerDir: number;
}

/**
 * Бюджеты городской поверхности по качеству. Тайлы z14 тяжёлые (в центре Москвы
 * ~2300 зданий и несколько МБ геометрии), поэтому количество тайлов и дальность
 * загрузки ограничены, а LOD1 запрашивается только для ближних тайлов.
 */
export const CITY_QUALITY: Record<QualityKey, CityQualityPreset> = {
  low: {
    maxTiles: 8,
    z14MaxHeight: 4500,
    z13MaxHeight: 11000,
    maxRangeM: 6500,
    lod1DistM: 1500,
    treesDistM: 1500,
    markingsDistM: 3000,
    lod2DistM: 0,
    maxLod2Balconies: 0,
    maxLod2Entrances: 0,
    maxLod2Trims: 0,
    maxLoadedTiles: 10,
    maxWorkers: 2,
    maxCars: 70,
    maxPedestrians: 60,
    maxTransit: 2,
    maxRailVehicles: 1,
    maxTrams: 1,
    livingRadiusM: 520,
    livingDetailDistM: 150,
    metroTrainsPerDir: 1,
  },
  medium: {
    maxTiles: 14,
    z14MaxHeight: 6000,
    z13MaxHeight: 14000,
    maxRangeM: 8500,
    lod1DistM: 2400,
    treesDistM: 2400,
    markingsDistM: 4500,
    lod2DistM: 450,
    maxLod2Balconies: 800,
    maxLod2Entrances: 240,
    maxLod2Trims: 1400,
    maxLoadedTiles: 18,
    maxWorkers: 3,
    maxCars: 160,
    maxPedestrians: 170,
    maxTransit: 4,
    maxRailVehicles: 2,
    maxTrams: 2,
    livingRadiusM: 680,
    livingDetailDistM: 260,
    metroTrainsPerDir: 1,
  },
  high: {
    maxTiles: 22,
    z14MaxHeight: 8000,
    z13MaxHeight: 18000,
    maxRangeM: 11000,
    lod1DistM: 3600,
    treesDistM: 3600,
    markingsDistM: 6500,
    lod2DistM: 750,
    maxLod2Balconies: 1700,
    maxLod2Entrances: 460,
    maxLod2Trims: 2600,
    maxLoadedTiles: 28,
    maxWorkers: 4,
    maxCars: 280,
    maxPedestrians: 300,
    maxTransit: 6,
    maxRailVehicles: 3,
    maxTrams: 3,
    livingRadiusM: 880,
    livingDetailDistM: 420,
    metroTrainsPerDir: 2,
  },
};

/** Максимальный зум векторных тайлов OpenFreeMap (z14 — единственный со зданиями и высотами). */
export const CITY_MAX_ZOOM = 14;

/** Подбирает pixelRatio для Three.js с учётом размера окна и профиля качества. */
export function computeThreePixelRatio(quality: QualityKey, widthCss: number, heightCss: number): number {
  const preset = QUALITY_PRESETS[quality];
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const area = Math.max(1, widthCss * heightCss);
  const budget = preset.threePixelBudgetMp * 1_000_000;
  const budgetRatio = Math.sqrt(budget / area);
  // Не выше реального devicePixelRatio (без лишнего суперсэмплинга на обычных экранах)
  // и не выше предела профиля качества.
  const deviceCap = Math.min(dpr, preset.threeMaxPixelRatio);
  return Math.max(preset.threeMinPixelRatio, Math.min(deviceCap, budgetRatio));
}

export function assetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}${relativePath.replace(/^\/+/, '')}`;
}
