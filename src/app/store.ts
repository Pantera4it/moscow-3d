import { createStore } from 'zustand/vanilla';
import type { CameraMode, QualityKey } from './config';
import type { SearchItem } from '../world/search';
import type { Tour } from '../world/types';
import type { CityLayerKey } from '../city/types';
import { hourToPreset, normalizeHour, TIME_PRESET_HOURS, type TimeOfDay } from '../three/atmosphere';
import { SEASON_PRESETS, WEATHER_PRESETS, type Season, type WeatherKind } from '../three/weather';
import { loadPrefs, savePrefs, type PersistedPrefs } from '../systems/storage';
import type { LivingSettings } from './living';
export type { LivingSettings } from './living';
export { DEFAULT_LIVING_SETTINGS } from './living';

export type PanelTab = 'layers' | 'places' | 'tours' | 'living' | 'route' | 'environment';
export type SidebarTab = PanelTab | 'diagnostics';

export interface LayersState {
  osm: boolean;
  districts: boolean;
  metro3d: boolean;
  syncProbes: boolean;
  landmarks: boolean;
  buildings: boolean;
  roads: boolean;
  water: boolean;
  parks: boolean;
  rail: boolean;
  landuse: boolean;
  trees: boolean;
  // --- D6: подписи, входы, учреждения и трамваи ---
  streetLabels: boolean;
  houseNumbers: boolean;
  entrances: boolean;
  parkLabels: boolean;
  poiHospitals: boolean;
  poiClinics: boolean;
  poiPharmacies: boolean;
  poiPolice: boolean;
  poiShops: boolean;
  poiMarkets: boolean;
  poiSchools: boolean;
  poiOther: boolean;
  tramTracks: boolean;
  tramVehicles: boolean;
  tramStops: boolean;
}

export type LayerKey = keyof LayersState;

export interface ActiveTour {
  name: string;
  kind: Tour['kind'];
  steps: { name: string; ll: [number, number] }[];
  index: number;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'warn';
}

export interface AppState {
  quality: QualityKey;
  cameraMode: CameraMode;
  flySpeed: number;
  /** Пресет времени суток D2/D4: рассвет / утро / день / закат / ночь. */
  timeOfDay: TimeOfDay;
  /** D4: непрерывное время суток, часы 0..24. */
  timeHour: number;
  /** D4: автоматическое течение времени. */
  timeAuto: boolean;
  /** D4: скорость времени, игровых минут за секунду (1..120). */
  timeSpeed: number;
  /** D4: погода. */
  weather: WeatherKind;
  /** D4: сезон. */
  season: Season;
  /** D4: историческая эпоха (ключ epochs.json). */
  epoch: string;
  layers: LayersState;
  /** Живой город D3: типы транспорта, плотность, пауза, подземный режим метро. */
  living: LivingSettings;
  /** D4: избранные объекты. */
  favorites: SearchItem[];
  /** D7.1: режим «Исследовать станцию» — имя активной станции или null. */
  exploreStation: string | null;
  selected: SearchItem | null;
  panelTab: SidebarTab;
  sidebarOpen: boolean;
  helpOpen: boolean;
  activeTour: ActiveTour | null;
  toast: Toast | null;

  setQuality: (q: QualityKey) => void;
  setCameraMode: (m: CameraMode) => void;
  setFlySpeed: (v: number) => void;
  setTimeOfDay: (t: TimeOfDay) => void;
  setTimeHour: (h: number) => void;
  advanceTime: (deltaHours: number) => void;
  setTimeAuto: (on: boolean) => void;
  setTimeSpeed: (v: number) => void;
  setWeather: (w: WeatherKind) => void;
  setSeason: (s: Season) => void;
  setEpoch: (epoch: string) => void;
  setLiving: (partial: Partial<LivingSettings>) => void;
  /** D7.1: войти в станцию (null — выйти на поверхность). */
  setExploreStation: (name: string | null) => void;
  toggleLayer: (key: LayerKey) => void;
  setLayer: (key: LayerKey, value: boolean) => void;
  toggleFavorite: (item: SearchItem) => void;
  removeFavorite: (id: string) => void;
  select: (item: SearchItem | null) => void;
  setPanelTab: (tab: SidebarTab) => void;
  setSidebarOpen: (open: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  startTour: (tour: Tour) => void;
  setTourStep: (index: number) => void;
  stopTour: () => void;
  showToast: (text: string, kind?: Toast['kind']) => void;
  clearToast: (id: number) => void;
}

function initialPrefs(): PersistedPrefs {
  return loadPrefs();
}

const prefs = initialPrefs();
let toastSeq = 0;

export const appStore = createStore<AppState>()((set, get) => ({
  quality: prefs.quality,
  cameraMode: 'orbit',
  flySpeed: prefs.flySpeed,
  timeOfDay: prefs.timeOfDay,
  timeHour: prefs.timeHour,
  timeAuto: prefs.timeAuto,
  timeSpeed: prefs.timeSpeed,
  weather: prefs.weather,
  season: prefs.season,
  epoch: prefs.epoch,
  layers: { ...prefs.layers },
  living: { ...prefs.living },
  favorites: [...prefs.favorites],
  exploreStation: null,
  selected: null,
  panelTab: 'places',
  sidebarOpen: true,
  helpOpen: false,
  activeTour: null,
  toast: null,

  setQuality: (quality) => {
    set({ quality });
    persist(get());
  },
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setFlySpeed: (v) => {
    const flySpeed = Math.max(2, Math.min(600, Math.round(v)));
    set({ flySpeed });
    persist(get());
  },
  setTimeOfDay: (timeOfDay) => {
    const timeHour = TIME_PRESET_HOURS[timeOfDay];
    set({ timeOfDay, timeHour });
    persist(get());
  },
  setTimeHour: (h) => {
    const timeHour = normalizeHour(h);
    set({ timeHour, timeOfDay: hourToPreset(timeHour) });
    persist(get());
  },
  advanceTime: (deltaHours) => {
    if (!Number.isFinite(deltaHours) || deltaHours === 0) return;
    const timeHour = normalizeHour(get().timeHour + deltaHours);
    set({ timeHour, timeOfDay: hourToPreset(timeHour) });
  },
  setTimeAuto: (timeAuto) => {
    set({ timeAuto });
    persist(get());
  },
  setTimeSpeed: (v) => {
    const timeSpeed = Math.max(1, Math.min(120, Math.round(v)));
    set({ timeSpeed });
    persist(get());
  },
  setWeather: (weather) => {
    if (!(weather in WEATHER_PRESETS)) return;
    set({ weather });
    persist(get());
  },
  setSeason: (season) => {
    if (!(season in SEASON_PRESETS)) return;
    set({ season });
    persist(get());
  },
  setEpoch: (epoch) => {
    set({ epoch });
    persist(get());
  },
  setLiving: (partial) => {
    const living = { ...get().living, ...partial };
    living.trafficDensity = Math.max(0, Math.min(100, Math.round(living.trafficDensity)));
    living.pedestrianDensity = Math.max(0, Math.min(100, Math.round(living.pedestrianDensity)));
    set({ living });
    persist(get());
  },
  setExploreStation: (exploreStation) => set({ exploreStation }),
  toggleLayer: (key) => {
    const layers = { ...get().layers, [key]: !get().layers[key] };
    set({ layers });
    persist(get());
  },
  setLayer: (key, value) => {
    const layers = { ...get().layers, [key]: value };
    set({ layers });
    persist(get());
  },
  toggleFavorite: (item) => {
    const favs = get().favorites;
    const exists = favs.some((f) => f.id === item.id);
    const next = exists ? favs.filter((f) => f.id !== item.id) : [item, ...favs].slice(0, 60);
    set({ favorites: next });
    persist(get());
  },
  removeFavorite: (id) => {
    const next = get().favorites.filter((f) => f.id !== id);
    if (next.length === get().favorites.length) return;
    set({ favorites: next });
    persist(get());
  },
  select: (selected) => set({ selected }),
  setPanelTab: (panelTab) => set({ panelTab, sidebarOpen: true }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  startTour: (tour) => {
    if (!tour.steps.length) return;
    set({ activeTour: { name: tour.name, kind: tour.kind, steps: tour.steps, index: 0 }, selected: null });
  },
  setTourStep: (index) => {
    const tour = get().activeTour;
    if (!tour) return;
    if (index < 0 || index >= tour.steps.length) return;
    set({ activeTour: { ...tour, index } });
  },
  stopTour: () => set({ activeTour: null }),
  showToast: (text, kind = 'info') => {
    const id = ++toastSeq;
    set({ toast: { id, text, kind } });
  },
  clearToast: (id) => {
    if (get().toast?.id === id) set({ toast: null });
  },
}));

function persist(state: AppState): void {
  savePrefs({
    quality: state.quality,
    flySpeed: state.flySpeed,
    timeOfDay: state.timeOfDay,
    timeHour: state.timeHour,
    timeAuto: state.timeAuto,
    timeSpeed: state.timeSpeed,
    weather: state.weather,
    season: state.season,
    epoch: state.epoch,
    layers: state.layers,
    living: state.living,
    favorites: state.favorites,
  });
}
