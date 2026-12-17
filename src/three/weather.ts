/**
 * Погода и сезоны D4 (без зависимости от Three.js/Cesium).
 *
 * Модуль задаёт пресеты погоды и сезонов и вычисляет суммарные визуальные эффекты,
 * которые применяют ThreeOverlay (свет, дымка, частицы), CityLayer (тонирование
 * материалов, сезонная листва) и CesiumScene (тонирование подложки). Всё — визуальная
 * процедурная интерпретация, не метеорологические данные.
 */

export type WeatherKind = 'clear' | 'cloudy' | 'overcast' | 'rain' | 'snow' | 'fog';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface WeatherPreset {
  key: WeatherKind;
  label: string;
  hint: string;
  /** Облачность 0..1 (влияет на свет и дымку). */
  cloud: number;
  /** Множитель плотности тумана/дымки Three. */
  fogMul: number;
  /** Множитель яркости солнца и полусферного света. */
  lightMul: number;
  /** Мокрые поверхности 0..1 (дождь). */
  wetness: number;
  /** Снежный покров от погоды 0..1. */
  snowCover: number;
  particles: 'rain' | 'snow' | null;
  /** Тонирование подложки OSM (множители). */
  osmBrightMul: number;
  osmSatMul: number;
  /** Полупрозрачная «вуаль» поверх сцены (цвет CSS и альфа 0..1). */
  veilColor: string;
  veilAlpha: number;
  /** Сдвиг цвета тумана к этому цвету (0..1 по cloud/weather). */
  fogTint: string;
  fogTintMix: number;
}

export const WEATHER_ORDER: WeatherKind[] = ['clear', 'cloudy', 'overcast', 'rain', 'snow', 'fog'];

export const WEATHER_PRESETS: Record<WeatherKind, WeatherPreset> = {
  clear: {
    key: 'clear',
    label: 'Ясно',
    hint: 'Ясное небо, полная видимость, без осадков',
    cloud: 0.05,
    fogMul: 1,
    lightMul: 1,
    wetness: 0,
    snowCover: 0,
    particles: null,
    osmBrightMul: 1,
    osmSatMul: 1,
    veilColor: '#0a1220',
    veilAlpha: 0,
    fogTint: '#c9d6e4',
    fogTintMix: 0,
  },
  cloudy: {
    key: 'cloudy',
    label: 'Облачно',
    hint: 'Переменная облачность, мягкий свет',
    cloud: 0.45,
    fogMul: 1.2,
    lightMul: 0.9,
    wetness: 0,
    snowCover: 0,
    particles: null,
    osmBrightMul: 0.97,
    osmSatMul: 0.92,
    veilColor: '#c7d2de',
    veilAlpha: 0.035,
    fogTint: '#c4ced9',
    fogTintMix: 0.35,
  },
  overcast: {
    key: 'overcast',
    label: 'Пасмурно',
    hint: 'Плотная облачность, приглушённый свет и дымка',
    cloud: 0.85,
    fogMul: 1.7,
    lightMul: 0.7,
    wetness: 0.15,
    snowCover: 0,
    particles: null,
    osmBrightMul: 0.87,
    osmSatMul: 0.76,
    veilColor: '#9aa6b4',
    veilAlpha: 0.09,
    fogTint: '#a9b4c0',
    fogTintMix: 0.65,
  },
  rain: {
    key: 'rain',
    label: 'Дождь',
    hint: 'Дождь, мокрые поверхности, пониженная видимость; частицы — умеренно',
    cloud: 0.92,
    fogMul: 2.0,
    lightMul: 0.6,
    wetness: 1,
    snowCover: 0,
    particles: 'rain',
    osmBrightMul: 0.78,
    osmSatMul: 0.68,
    veilColor: '#5d6875',
    veilAlpha: 0.12,
    fogTint: '#8793a0',
    fogTintMix: 0.75,
  },
  snow: {
    key: 'snow',
    label: 'Снег',
    hint: 'Снегопад, снежный покров, приглушённый свет; частицы — умеренно',
    cloud: 0.9,
    fogMul: 2.2,
    lightMul: 0.74,
    wetness: 0.2,
    snowCover: 1,
    particles: 'snow',
    osmBrightMul: 0.95,
    osmSatMul: 0.58,
    veilColor: '#dfe7ef',
    veilAlpha: 0.1,
    fogTint: '#d5dde6',
    fogTintMix: 0.7,
  },
  fog: {
    key: 'fog',
    label: 'Туман',
    hint: 'Сильный туман: малая видимость, плотная дымка',
    cloud: 0.9,
    fogMul: 4.2,
    lightMul: 0.66,
    wetness: 0.35,
    snowCover: 0,
    particles: null,
    osmBrightMul: 0.8,
    osmSatMul: 0.62,
    veilColor: '#c6cdd5',
    veilAlpha: 0.18,
    fogTint: '#c2c9d1',
    fogTintMix: 0.9,
  },
};

export interface SeasonPreset {
  key: Season;
  label: string;
  hint: string;
  /** День года для солнечного склонения (15 — зима, 105 — весна, 196 — лето, 288 — осень). */
  dayOfYear: number;
  /** Цвет листвы лиственных деревьев. */
  deciduousCrown: string;
  /** Цвет хвои. */
  coniferCrown: string;
  /** Множитель цвета травы/парков (RGB). */
  parkTint: [number, number, number];
  /** Множитель цвета землепользования (RGB). */
  landuseTint: [number, number, number];
  /** Базовый снежный/морозный покров сезона 0..1 (зимой — лёгкий). */
  snowBase: number;
  /** Цветовой оттенок сезона для освещения/подложки (необязательно). */
  ambientTint: [number, number, number];
}

export const SEASON_ORDER: Season[] = ['spring', 'summer', 'autumn', 'winter'];

export const SEASON_PRESETS: Record<Season, SeasonPreset> = {
  spring: {
    key: 'spring',
    label: 'Весна',
    hint: 'Свежая светлая зелень, удлиняющийся день',
    dayOfYear: 105,
    deciduousCrown: '#7fb768',
    coniferCrown: '#3f7f55',
    parkTint: [1.04, 1.08, 0.99],
    landuseTint: [1.0, 1.02, 0.99],
    snowBase: 0,
    ambientTint: [1.0, 1.01, 0.99],
  },
  summer: {
    key: 'summer',
    label: 'Лето',
    hint: 'Густая тёмно-зелёная листва, высокое солнце',
    dayOfYear: 196,
    deciduousCrown: '#5d8c4b',
    coniferCrown: '#356844',
    parkTint: [1.0, 1.0, 1.0],
    landuseTint: [1.0, 1.0, 1.0],
    snowBase: 0,
    ambientTint: [1.0, 1.0, 1.0],
  },
  autumn: {
    key: 'autumn',
    label: 'Осень',
    hint: 'Золотая и рыжая листва, приглушённая зелень',
    dayOfYear: 288,
    deciduousCrown: '#c98632',
    coniferCrown: '#4b6f4a',
    parkTint: [1.1, 0.96, 0.8],
    landuseTint: [1.04, 0.98, 0.9],
    snowBase: 0,
    ambientTint: [1.02, 0.99, 0.94],
  },
  winter: {
    key: 'winter',
    label: 'Зима',
    hint: 'Заснеженные/припорошённые кроны, холодные оттенки, низкое солнце',
    dayOfYear: 15,
    deciduousCrown: '#aeb9bd',
    coniferCrown: '#3d5f55',
    parkTint: [0.95, 0.98, 1.05],
    landuseTint: [0.92, 0.95, 1.02],
    snowBase: 0.38,
    ambientTint: [0.97, 0.99, 1.04],
  },
};

/** Суммарные эффекты для рендера (weather + season). */
export interface EnvironmentEffects {
  weather: WeatherKind;
  season: Season;
  cloud: number;
  fogMul: number;
  lightMul: number;
  wetness: number;
  snowCover: number;
  particles: 'rain' | 'snow' | null;
  osmBrightMul: number;
  osmSatMul: number;
  veilColor: string;
  veilAlpha: number;
  fogTint: string;
  fogTintMix: number;
  deciduousCrown: string;
  coniferCrown: string;
  parkTint: [number, number, number];
  landuseTint: [number, number, number];
  ambientTint: [number, number, number];
}

export function computeEnvironmentEffects(weather: WeatherKind, season: Season): EnvironmentEffects {
  const w = WEATHER_PRESETS[weather];
  const s = SEASON_PRESETS[season];
  const snowCover = Math.max(0, Math.min(1, w.snowCover + s.snowBase * (1 - 0.55 * w.wetness) * (w.key === 'rain' ? 0.2 : 1)));
  return {
    weather: w.key,
    season: s.key,
    cloud: w.cloud,
    fogMul: w.fogMul,
    lightMul: w.lightMul,
    wetness: w.wetness,
    snowCover,
    particles: w.particles,
    osmBrightMul: w.osmBrightMul,
    osmSatMul: w.osmSatMul,
    veilColor: w.veilColor,
    veilAlpha: w.veilAlpha,
    fogTint: w.fogTint,
    fogTintMix: w.fogTintMix,
    deciduousCrown: s.deciduousCrown,
    coniferCrown: s.coniferCrown,
    parkTint: s.parkTint,
    landuseTint: s.landuseTint,
    ambientTint: s.ambientTint,
  };
}
