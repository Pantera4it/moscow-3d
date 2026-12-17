/**
 * Атмосфера и время суток D2/D4: непрерывная солнечная модель по часу и сезону
 * (рассвет, утро, день, закат, ночь) + именованные пресеты для UI.
 *
 * Используется ThreeOverlay (свет, тени, дымка, частицы), CityLayer (свечение окон,
 * фонари, сезонная листва) и CesiumScene (тонирование подложки и неба).
 * Положение солнца — упрощённая астрономическая модель для широты Москвы;
 * это визуальная процедурная реконструкция, а не точные эфемериды.
 */
import { SEASON_PRESETS, type Season } from './weather';

export type TimePreset = 'dawn' | 'morning' | 'day' | 'sunset' | 'night';
export type TimeOfDay = TimePreset;

export const TIME_OF_DAY_ORDER: TimePreset[] = ['dawn', 'morning', 'day', 'sunset', 'night'];

/** Характерные часы для пресетов (местное солнечное время, ч). */
export const TIME_PRESET_HOURS: Record<TimePreset, number> = {
  dawn: 5.5,
  morning: 9.5,
  day: 13.5,
  sunset: 19.5,
  night: 23.5,
};

export const TIME_PRESET_META: Record<TimePreset, { label: string; hint: string }> = {
  dawn: { label: 'Рассвет', hint: 'Низкое солнце, розово-золотистый свет, фонари ещё горят' },
  morning: { label: 'Утро', hint: 'Ясный утренний свет, длинные тени, окна и фонари гаснут' },
  day: { label: 'День', hint: 'Дневное освещение, лёгкая дымка у горизонта' },
  sunset: { label: 'Закат', hint: 'Тёплый низкий свет, зажигаются окна и фонари' },
  night: { label: 'Ночь', hint: 'Ночной город: светящиеся окна, фонари, луна и тёмная подложка' },
};

export interface AtmospherePreset {
  key: TimeOfDay;
  label: string;
  hint: string;
  /** Час, соответствующий пресету/расчёту (0..24). */
  hour: number;
  /** Полусферный свет (небо / земля), интенсивность. */
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  /** Направленный свет (солнце/луна): цвет, интенсивность, азимут (от севера по часовой) и высота, градусы. */
  sunColor: number;
  sunIntensity: number;
  sunAzimuthDeg: number;
  sunElevationDeg: number;
  /** Фактическое положение солнца (для диагностики) даже когда светит луна. */
  actualSunAzimuthDeg: number;
  actualSunElevationDeg: number;
  /** Экспоненциальная дымка Three.js: цвет и плотность. */
  fogColor: number;
  fogDensity: number;
  /** 0 — день, 1 — ночь: свечение окон и фонарей. */
  night: number;
  /** Цвет плафона фонаря (в дневном режиме — выключен). */
  lampColor: number;
  /** Тонирование растровой подложки OSM в Cesium. */
  osmBrightness: number;
  osmSaturation: number;
  osmGamma: number;
  /** Цвета фона Cesium и базовой поверхности глобуса. */
  background: string;
  baseColor: string;
}

const MOSCOW_LAT_DEG = 55.7558;
const DEG = Math.PI / 180;

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Линейная интерполяция 0xRRGGBB. */
export function lerpHex(a: number, b: number, t: number): number {
  const k = clamp(t, 0, 1);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(lerp(ar, br, k));
  const g = Math.round(lerp(ag, bg, k));
  const bl = Math.round(lerp(ab, bb, k));
  return (r << 16) | (g << 8) | bl;
}

function lerpCssHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.replace('#', ''), 16);
  const pb = parseInt(b.replace('#', ''), 16);
  return `#${lerpHex(pa, pb, t).toString(16).padStart(6, '0')}`;
}

/** Ближайший именованный пресет к часу (для подсветки кнопок/сохранения). */
export function hourToPreset(hour: number): TimePreset {
  const h = ((hour % 24) + 24) % 24;
  if (h < 4.5 || h >= 21.5) return 'night';
  if (h < 7.5) return 'dawn';
  if (h < 11) return 'morning';
  if (h < 17) return 'day';
  return 'sunset';
}

/** Нормализует час в диапазон [0, 24). */
export function normalizeHour(hour: number): number {
  if (!Number.isFinite(hour)) return 12;
  return ((hour % 24) + 24) % 24;
}

/**
 * Непрерывная атмосфера для заданного часа (0..24) и сезона.
 * Возвращает те же поля, что и пресет (key — ближайший пресет, label/hint — его мета).
 */
export function atmosphereAtHour(hourInput: number, season: Season = 'summer'): AtmospherePreset {
  const hour = normalizeHour(hourInput);
  const dayOfYear = SEASON_PRESETS[season].dayOfYear;
  const lat = MOSCOW_LAT_DEG * DEG;
  const decl = 23.44 * DEG * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365);
  const H = (hour - 12) * 15 * DEG;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinDecl = Math.sin(decl);
  const cosDecl = Math.cos(decl);
  const sinEl = clamp(sinLat * sinDecl + cosLat * cosDecl * Math.cos(H), -1, 1);
  const elRad = Math.asin(sinEl);
  const elDeg = elRad / DEG;
  let azDeg =
    Math.atan2(Math.sin(H), Math.cos(H) * sinLat - Math.tan(decl) * cosLat) / DEG + 180;
  azDeg = ((azDeg % 360) + 360) % 360;

  // Дневная/сумеречная/ночная фазы
  const dayF = smoothstep(-6, 10, elDeg); // 0 — ночь, 1 — день
  const golden = Math.exp(-Math.pow((elDeg - 3) / 9, 2)); // тёплый низкий свет у горизонта
  const night = clamp(1 - smoothstep(-8, 5, elDeg), 0, 1);

  // Свет: днём — солнце, ночью — луна (иначе направление не определено)
  const useSun = elDeg >= 0;
  const lightAz = useSun ? azDeg : 140;
  const lightEl = useSun ? Math.max(elDeg, 0.6) : 34;

  const hemiSky = dayF >= 0.5
    ? lerpHex(0xe2b592, 0xcfe3ff, (dayF - 0.5) * 2)
    : lerpHex(0x3a4a6b, 0xe2b592, dayF * 2);
  const hemiGround = dayF >= 0.5
    ? lerpHex(0x3b2f2c, 0x4a4238, (dayF - 0.5) * 2)
    : lerpHex(0x14161d, 0x3b2f2c, dayF * 2);

  const hemiIntensity = dayF >= 0.5
    ? lerp(0.92, 1.35, (dayF - 0.5) * 2)
    : lerp(0.62, 0.92, dayF * 2);

  const sunColor = useSun ? lerpHex(0xff9d5c, 0xfff1dc, smoothstep(0, 28, elDeg)) : 0x9db4d8;
  const sunIntensity = useSun
    ? lerp(0.35, 2.6, smoothstep(0, 25, elDeg)) * (1 - 0.25 * golden)
    : 0.42 * night;

  const fogColor = dayF >= 0.5
    ? lerpHex(0xcda489, 0xc9d6e4, (dayF - 0.5) * 2)
    : lerpHex(0x141b2b, 0xcda489, dayF * 2);
  const fogDensity = lerp(0.00018, 0.0001, dayF) + golden * 0.00002;

  const lampColor = dayF >= 0.5
    ? lerpHex(0xffd48a, 0xcfc8b6, (dayF - 0.5) * 2)
    : lerpHex(0xffe2a6, 0xffd48a, dayF * 2);

  const osmBrightness = lerp(0.32, 0.92, dayF);
  const osmSaturation = lerp(0.42, 0.88, dayF);
  const osmGamma = lerp(1.05, 1.0, dayF);

  const background = dayF >= 0.5
    ? lerpCssHex('#0e0b14', '#040911', (dayF - 0.5) * 2)
    : lerpCssHex('#02050c', '#0e0b14', dayF * 2);
  const baseColor = dayF >= 0.5
    ? lerpCssHex('#1b1619', '#0b1622', (dayF - 0.5) * 2)
    : lerpCssHex('#0a1220', '#1b1619', dayF * 2);

  const key = hourToPreset(hour);
  const meta = TIME_PRESET_META[key];

  return {
    key,
    label: meta.label,
    hint: meta.hint,
    hour,
    hemiSky,
    hemiGround,
    hemiIntensity,
    sunColor,
    sunIntensity,
    sunAzimuthDeg: lightAz,
    sunElevationDeg: lightEl,
    actualSunAzimuthDeg: azDeg,
    actualSunElevationDeg: elDeg,
    fogColor,
    fogDensity,
    night,
    lampColor,
    osmBrightness,
    osmSaturation,
    osmGamma,
    background,
    baseColor,
  };
}

/** Именованные пресеты (для UI/совместимости с D2): значения берутся из непрерывной модели. */
export const ATMOSPHERE: Record<TimeOfDay, AtmospherePreset> = {
  dawn: atmosphereAtHour(TIME_PRESET_HOURS.dawn, 'summer'),
  morning: atmosphereAtHour(TIME_PRESET_HOURS.morning, 'summer'),
  day: atmosphereAtHour(TIME_PRESET_HOURS.day, 'summer'),
  sunset: atmosphereAtHour(TIME_PRESET_HOURS.sunset, 'summer'),
  night: atmosphereAtHour(TIME_PRESET_HOURS.night, 'summer'),
};
