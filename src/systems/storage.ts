import { QUALITY_PRESETS, STORAGE_KEY, type QualityKey } from '../app/config';
import type { LayersState } from '../app/store';
import { DEFAULT_LIVING_SETTINGS, type LivingSettings } from '../app/living';
import { ATMOSPHERE, TIME_PRESET_HOURS, type TimeOfDay } from '../three/atmosphere';
import { SEASON_PRESETS, WEATHER_PRESETS, type Season, type WeatherKind } from '../three/weather';
import type { SearchItem } from '../world/search';

export interface PersistedPrefs {
  quality: QualityKey;
  flySpeed: number;
  timeOfDay: TimeOfDay;
  timeHour: number;
  timeAuto: boolean;
  timeSpeed: number;
  weather: WeatherKind;
  season: Season;
  epoch: string;
  layers: LayersState;
  living: LivingSettings;
  favorites: SearchItem[];
}

export const DEFAULT_PREFS: PersistedPrefs = {
  quality: 'medium',
  flySpeed: 80,
  timeOfDay: 'day',
  timeHour: TIME_PRESET_HOURS.day,
  timeAuto: false,
  timeSpeed: 20,
  weather: 'clear',
  season: 'summer',
  epoch: 'now',
  living: { ...DEFAULT_LIVING_SETTINGS },
  favorites: [],
  layers: {
    osm: true,
    districts: true,
    metro3d: true,
    syncProbes: false,
    landmarks: true,
    buildings: true,
    roads: true,
    water: true,
    parks: true,
    rail: true,
    landuse: true,
    trees: true,
    streetLabels: true,
    houseNumbers: true,
    entrances: true,
    parkLabels: true,
    poiHospitals: true,
    poiClinics: true,
    poiPharmacies: true,
    poiPolice: true,
    poiShops: true,
    poiMarkets: true,
    poiSchools: true,
    poiOther: true,
    tramTracks: true,
    tramVehicles: true,
    tramStops: true,
  },
};

function normalizeLegacyTod(value: unknown): TimeOfDay | null {
  if (value === 'evening') return 'sunset';
  if (typeof value === 'string' && value in ATMOSPHERE) return value as TimeOfDay;
  return null;
}

function sanitizeFavorites(raw: unknown): SearchItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SearchItem[] = [];
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue;
    const it = v as Partial<SearchItem>;
    if (typeof it.id !== 'string' || typeof it.title !== 'string') continue;
    if (typeof it.lat !== 'number' || typeof it.lon !== 'number') continue;
    if (!Number.isFinite(it.lat) || !Number.isFinite(it.lon)) continue;
    out.push({
      id: it.id,
      title: it.title,
      subtitle: typeof it.subtitle === 'string' ? it.subtitle : '',
      kind: (it.kind ?? 'landmark') as SearchItem['kind'],
      kindLabel: typeof it.kindLabel === 'string' ? it.kindLabel : 'Объект',
      lat: it.lat,
      lon: it.lon,
      altitude: typeof it.altitude === 'number' && Number.isFinite(it.altitude) ? it.altitude : 0,
      range: typeof it.range === 'number' && Number.isFinite(it.range) ? it.range : 800,
      pitchDeg: typeof it.pitchDeg === 'number' && Number.isFinite(it.pitchDeg) ? it.pitchDeg : -30,
      description: typeof it.description === 'string' ? it.description : '',
      facts: Array.isArray(it.facts) ? it.facts.filter((f): f is [string, string] => Array.isArray(f) && f.length >= 2) : [],
      warn: typeof it.warn === 'string' ? it.warn : undefined,
      source: typeof it.source === 'string' ? it.source : undefined,
      color: typeof it.color === 'string' ? it.color : undefined,
      lines: Array.isArray(it.lines) ? it.lines.filter((l): l is string => typeof l === 'string') : undefined,
      aliases: Array.isArray(it.aliases) ? it.aliases.filter((l): l is string => typeof l === 'string') : undefined,
    });
    if (out.length >= 60) break;
  }
  return out;
}

/** Читает настройки из localStorage, безопасно отфильтровывая некорректные значения. */
export function loadPrefs(): PersistedPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS, layers: { ...DEFAULT_PREFS.layers }, favorites: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedPrefs>;
    const quality: QualityKey = parsed.quality && parsed.quality in QUALITY_PRESETS ? parsed.quality : DEFAULT_PREFS.quality;
    const flySpeed =
      typeof parsed.flySpeed === 'number' && isFinite(parsed.flySpeed)
        ? Math.max(2, Math.min(600, parsed.flySpeed))
        : DEFAULT_PREFS.flySpeed;
    const todFromPrefs = normalizeLegacyTod(parsed.timeOfDay);
    const timeOfDay: TimeOfDay = todFromPrefs ?? DEFAULT_PREFS.timeOfDay;
    const timeHour =
      typeof parsed.timeHour === 'number' && Number.isFinite(parsed.timeHour)
        ? ((parsed.timeHour % 24) + 24) % 24
        : TIME_PRESET_HOURS[timeOfDay];
    const timeAuto = parsed.timeAuto === true;
    const timeSpeed =
      typeof parsed.timeSpeed === 'number' && Number.isFinite(parsed.timeSpeed)
        ? Math.max(1, Math.min(120, Math.round(parsed.timeSpeed)))
        : DEFAULT_PREFS.timeSpeed;
    const weather: WeatherKind =
      typeof parsed.weather === 'string' && parsed.weather in WEATHER_PRESETS ? (parsed.weather as WeatherKind) : DEFAULT_PREFS.weather;
    const season: Season =
      typeof parsed.season === 'string' && parsed.season in SEASON_PRESETS ? (parsed.season as Season) : DEFAULT_PREFS.season;
    const epoch: string = typeof parsed.epoch === 'string' && parsed.epoch ? parsed.epoch : DEFAULT_PREFS.epoch;
    const layers: LayersState = {
      osm: parsed.layers?.osm !== false,
      districts: parsed.layers?.districts !== false,
      metro3d: parsed.layers?.metro3d !== false,
      syncProbes: parsed.layers?.syncProbes === true,
      landmarks: parsed.layers?.landmarks !== false,
      buildings: parsed.layers?.buildings !== false,
      roads: parsed.layers?.roads !== false,
      water: parsed.layers?.water !== false,
      parks: parsed.layers?.parks !== false,
      rail: parsed.layers?.rail !== false,
      landuse: parsed.layers?.landuse !== false,
      trees: parsed.layers?.trees !== false,
      streetLabels: parsed.layers?.streetLabels !== false,
      houseNumbers: parsed.layers?.houseNumbers !== false,
      entrances: parsed.layers?.entrances !== false,
      parkLabels: parsed.layers?.parkLabels !== false,
      poiHospitals: parsed.layers?.poiHospitals !== false,
      poiClinics: parsed.layers?.poiClinics !== false,
      poiPharmacies: parsed.layers?.poiPharmacies !== false,
      poiPolice: parsed.layers?.poiPolice !== false,
      poiShops: parsed.layers?.poiShops !== false,
      poiMarkets: parsed.layers?.poiMarkets !== false,
      poiSchools: parsed.layers?.poiSchools !== false,
      poiOther: parsed.layers?.poiOther !== false,
      tramTracks: parsed.layers?.tramTracks !== false,
      tramVehicles: parsed.layers?.tramVehicles !== false,
      tramStops: parsed.layers?.tramStops !== false,
    };
    const lp = parsed.living;
    const num = (v: unknown, def: number): number =>
      typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : def;
    const living: LivingSettings = {
      carsEnabled: lp?.carsEnabled !== false,
      transitEnabled: lp?.transitEnabled !== false,
      pedestriansEnabled: lp?.pedestriansEnabled !== false,
      trafficLightsEnabled: lp?.trafficLightsEnabled !== false,
      trainsEnabled: lp?.trainsEnabled !== false,
      tramsEnabled: lp?.tramsEnabled !== false,
      metroTrainsEnabled: lp?.metroTrainsEnabled !== false,
      metroUnderground: lp?.metroUnderground === true,
      trafficDensity: num(lp?.trafficDensity, DEFAULT_LIVING_SETTINGS.trafficDensity),
      pedestrianDensity: num(lp?.pedestrianDensity, DEFAULT_LIVING_SETTINGS.pedestrianDensity),
      simulationPaused: lp?.simulationPaused === true,
    };
    const favorites = sanitizeFavorites(parsed.favorites);
    return { quality, flySpeed, timeOfDay, timeHour, timeAuto, timeSpeed, weather, season, epoch, layers, living, favorites };
  } catch {
    return { ...DEFAULT_PREFS, layers: { ...DEFAULT_PREFS.layers }, favorites: [] };
  }
}

export function savePrefs(prefs: PersistedPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage может быть недоступен (приватный режим/политики) — не критично
  }
}
