import { appStore, type AppState, type LayerKey, type LivingSettings, type SidebarTab } from '../app/store';
import { QUALITY_PRESETS, type CameraMode, type QualityKey } from '../app/config';
import type { Tour, WorldData } from '../world/types';
import { searchPlaces, type SearchItem } from '../world/search';
import { escapeHtml, formatCoords } from '../utils/dom';
import type { FreeFlyState } from '../camera/FreeFlyController';
import { ATMOSPHERE, TIME_OF_DAY_ORDER, type TimeOfDay } from '../three/atmosphere';
import {
  SEASON_ORDER,
  SEASON_PRESETS,
  WEATHER_ORDER,
  WEATHER_PRESETS,
  type Season,
  type WeatherKind,
} from '../three/weather';
import { epochComparison, type EpochComparison } from '../world/epochs';
import {
  buildDistrictDirectory,
  normalizeDistrictQuery,
  type DistrictDirectoryGroup,
} from '../world/districtDirectory';
import type { RouteMode, RouteResultView } from '../city/living/routing';

export interface UiActions {
  pickPlace: (item: SearchItem) => void;
  flyHome: () => void;
  startTour: (tour: Tour) => void;
  tourPrev: () => void;
  tourNext: () => void;
  tourStop: () => void;
  setCameraMode: (mode: CameraMode) => void;
  cameraBack: () => void;
  buildRoute: (from: string, to: string, mode: RouteMode) => void;
  clearRoute: () => void;
  searchItems?: (query: string, limit: number) => SearchItem[];
  /** D8: адресный поиск по всей Москве (внешний геокодер с кэшем). */
  geocodeAddress?: (query: string, limit: number) => Promise<SearchItem[]>;
  /** D5: выбор района по названию (null — снять выделение). */
  selectDistrict: (name: string | null) => void;
  /** D5: запустить аудит зданий по отображаемым тайлам. */
  auditBuildings: () => void;
  /** D7.1: исследовать эталонную станцию метро. */
  exploreStation: (name: string) => void;
  /** D7.1: вернуться из станции на поверхность. */
  exitStation: () => void;
}

const SEARCH_HISTORY_KEY = 'moscow3d.searchHistory.v1';
const SEARCH_HISTORY_MAX = 8;

type SearchKindFilter = 'all' | 'building' | 'street' | 'metro' | 'organization';

/** D8: категории результатов поиска (заголовки групп и порядок отображения). */
const SEARCH_GROUPS: { kinds: string[]; label: string }[] = [
  { kinds: ['building'], label: 'Дома и адреса' },
  { kinds: ['street'], label: 'Улицы и проспекты' },
  { kinds: ['metro'], label: 'Метро' },
  { kinds: ['organization'], label: 'Организации и учреждения' },
  { kinds: ['landmark'], label: 'Достопримечательности' },
  { kinds: ['park'], label: 'Парки' },
  { kinds: ['rail', 'bridge', 'airport', 'viewpoint', 'transport'], label: 'Транспорт и места' },
  { kinds: ['district', 'place'], label: 'Районы и прочее' },
];

const KIND_ICON: Record<string, string> = {
  landmark: '★',
  metro: 'M',
  district: '▦',
  airport: '✈',
  park: '♣',
  viewpoint: '◉',
  street: '║',
  building: '▣',
  organization: '•',
  rail: '▶',
  bridge: '⌒',
  transport: '◈',
};

function kindChipClass(kind: string): string {
  return `kind-chip kind-${kind}`;
}

function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export class Ui {
  private readonly root: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchResults: HTMLElement;
  private readonly fpsValue: HTMLElement;
  private readonly statusCamera: HTMLElement;
  private readonly syncReadout: HTMLElement;
  private readonly infoCard: HTMLElement;
  private readonly tourHud: HTMLElement;
  private readonly flightHud: HTMLElement;
  private readonly modebar: HTMLElement;
  private readonly sidebar: HTMLElement;
  private readonly sidebarOpenBtn: HTMLButtonElement;
  private readonly helpModal: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly speedSlider: HTMLInputElement;
  private readonly speedValue: HTMLElement;
  private readonly lockHint: HTMLElement;
  private readonly bootOverlay: HTMLElement;
  private readonly bootStatus: HTMLElement;
  private readonly bootProgress: HTMLElement;

  private searchMatches: SearchItem[] = [];
  private allSearchMatches: SearchItem[] = [];
  private searchKindFilter: SearchKindFilter = 'all';
  private activeSearchIndex = -1;
  private remoteMatches: SearchItem[] = [];
  private remoteLoading = false;
  private remoteSeq = 0;
  private searchDebounceTimer = 0;
  private lastQuery = '';
  private searchHistory: string[] = [];
  private historyMode = false;
  private toastTimer = 0;
  private unsubscribe: (() => void) | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private pointerLockHandler: (() => void) | null = null;
  private lastPointerUnlock = -Infinity;
  private districtGroups: DistrictDirectoryGroup[] = [];
  private districtSearch = '';
  private selectedDistrict: string | null = null;

  constructor(
    private readonly actions: UiActions,
    private readonly places: SearchItem[],
    private readonly allPlaces: SearchItem[],
    private readonly tours: Tour[],
    private readonly worldData: WorldData | null = null,
  ) {
    const root = document.getElementById('ui-root');
    if (!root) throw new Error('Не найден контейнер #ui-root');
    this.root = root;
    this.bootOverlay = document.getElementById('boot-overlay')!;
    this.bootStatus = document.getElementById('boot-status')!;
    this.bootProgress = document.getElementById('boot-progress')!;

    this.root.innerHTML = this.template();

    this.searchInput = this.byId<HTMLInputElement>('search-input');
    this.searchResults = this.byId('search-results');
    this.fpsValue = this.byId('fps-value');
    this.statusCamera = this.byId('status-camera');
    this.syncReadout = this.byId('sync-readout');
    this.infoCard = this.byId('info-card');
    this.tourHud = this.byId('tour-hud');
    this.flightHud = this.byId('flight-hud');
    this.modebar = this.byId('modebar');
    this.sidebar = this.byId('sidebar');
    this.sidebarOpenBtn = this.byId<HTMLButtonElement>('sidebar-open');
    this.helpModal = this.byId('help-modal');
    this.toastEl = this.byId('toast');
    this.speedSlider = this.byId<HTMLInputElement>('speed-slider');
    this.speedValue = this.byId('speed-value');
    this.lockHint = this.byId('flight-lock-hint');

    this.districtGroups = buildDistrictDirectory(this.worldData?.districts.districts ?? []);
    this.searchHistory = this.loadSearchHistory();
    this.bindStaticEvents();
    this.renderPlacesList();
    this.renderToursList();
    this.renderFavorites(appStore.getState().favorites);
    this.renderEpochInfo(appStore.getState().epoch);
    this.renderDistrictsList();
    this.unsubscribe = appStore.subscribe((state, prev) => this.applyState(state, prev));
    this.applyState(appStore.getState(), null);
  }

  private byId<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = this.root.querySelector<T>(`#${id}`);
    if (!el) throw new Error(`Не найден элемент #${id}`);
    return el;
  }

  // -------------------------------------------------------------------------
  // Разметка
  // -------------------------------------------------------------------------

  private template(): string {
    const qualityOptions = (Object.keys(QUALITY_PRESETS) as QualityKey[])
      .map((key) => `<option value="${key}">${escapeHtml(QUALITY_PRESETS[key].label)}</option>`)
      .join('');
    const todButtons = TIME_OF_DAY_ORDER.map(
      (key) =>
        `<button type="button" class="tod-btn" data-tod="${key}" title="${escapeHtml(ATMOSPHERE[key].hint)}">${escapeHtml(ATMOSPHERE[key].label)}</button>`,
    ).join('');
    const envTodButtons = TIME_OF_DAY_ORDER.map(
      (key) =>
        `<button type="button" class="chip-btn tod-btn" data-tod="${key}" title="${escapeHtml(ATMOSPHERE[key].hint)}">${escapeHtml(ATMOSPHERE[key].label)}</button>`,
    ).join('');
    const weatherButtons = WEATHER_ORDER.map(
      (key) =>
        `<button type="button" class="chip-btn env-weather-btn" data-weather="${key}" title="${escapeHtml(WEATHER_PRESETS[key].hint)}">${escapeHtml(WEATHER_PRESETS[key].label)}</button>`,
    ).join('');
    const seasonButtons = SEASON_ORDER.map(
      (key) =>
        `<button type="button" class="chip-btn env-season-btn" data-season="${key}" title="${escapeHtml(SEASON_PRESETS[key].hint)}">${escapeHtml(SEASON_PRESETS[key].label)}</button>`,
    ).join('');
    const epochs = this.worldData?.epochs;
    const epochOptions = epochs
      ? epochs.order
          .map((key) => {
            const meta = epochs.meta[key];
            const label = meta ? `${meta.label} · ${meta.period || meta.year}` : key;
            return `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`;
          })
          .join('')
      : '<option value="now">Современность</option>';

    return `
      <header class="topbar ui-layer">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="30" height="30"><path d="M16 2 29 9.5v13L16 30 3 22.5v-13L16 2Z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M16 8.2 23 12v8l-7 3.8L9 20v-8l7-3.8Z" fill="currentColor" opacity=".85"/><circle cx="16" cy="16" r="2.4" fill="#04101d"/></svg>
          </div>
          <div class="brand-text">
            <strong>MOSCOW <span>3D</span></strong>
            <small>цифровой двойник Москвы</small>
          </div>
        </div>

        <div class="search-wrap">
          <div class="search-box">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <input id="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="Поиск: Кремль, ВДНХ, улица Тверская, адрес, метро, вокзалы…" aria-label="Поиск по Москве" />
            <kbd>/</kbd>
          </div>
          <div id="search-results" class="search-results" role="listbox" hidden></div>
        </div>

        <div class="topbar-right">
          <div class="stat-chip" title="Частота кадров (Cesium + Three.js вместе)">
            <span class="pulse-dot"></span><span id="fps-value">—</span><span class="stat-unit">FPS</span>
          </div>
          <label class="quality-select" title="Профиль качества графики">
            <span>Качество</span>
            <select id="quality-select">${qualityOptions}</select>
          </label>
          <div id="tod-select" class="tod-select" role="group" aria-label="Время суток">${todButtons}</div>
          <button id="districts-btn" class="ghost-btn" title="Районы Москвы: список по округам и поиск" aria-expanded="false" aria-controls="districts-panel">Районы</button>
          <button id="camera-back-btn" class="ghost-btn" title="Вернуться к предыдущему положению камеры (Backspace)">← Назад</button>
          <button id="home-btn" class="ghost-btn" title="Вернуться к исходному виду Москвы">К центру</button>
          <button id="help-btn" class="icon-btn" title="Справка и управление (F1)">?</button>
        </div>
      </header>

      <aside id="sidebar" class="sidebar" aria-label="Панель управления">
        <div class="sidebar-tabs" role="tablist">
          <button class="tab" data-tab="places" role="tab">Места</button>
          <button class="tab" data-tab="route" role="tab" title="Маршруты: пешком, на автомобиле, на метро">Маршрут</button>
          <button class="tab" data-tab="environment" role="tab" title="Время суток, погода, сезон, историческая эпоха">Среда</button>
          <button class="tab" data-tab="layers" role="tab">Слои</button>
          <button class="tab" data-tab="tours" role="tab">Туры</button>
          <button class="tab" data-tab="living" role="tab" title="Живой город D3: транспорт, пешеходы, поезда">Город</button>
          <button class="tab tab-icon" data-tab="diagnostics" role="tab" title="Диагностика">⚙</button>
          <button class="tab-close" id="sidebar-collapse" title="Свернуть панель (B)" aria-label="Свернуть панель">‹</button>
        </div>

        <div class="sidebar-body">
          <section data-panel="places" class="panel-section">
            <h3 class="panel-title">Избранное</h3>
            <p class="panel-hint">Объекты, добавленные кнопкой «В избранное» в карточке здания, ориентира, станции или маршрута. Нажмите на строку, чтобы перелететь к объекту.</p>
            <div id="favorites-list" class="place-list"></div>
            <h3 class="panel-title">Справочные места</h3>
            <p class="panel-hint">Достопримечательности, вокзалы, мосты, аэропорты, парки и точки обзора. Поиск по улицам, адресам, станциям и организациям загруженных тайлов — в строке сверху.</p>
            <div id="places-list" class="place-list"></div>
          </section>

          <section data-panel="route" class="panel-section" hidden>
            <h3 class="panel-title">Маршрут по Москве</h3>
            <p class="panel-hint">Укажите начальную и конечную точки — название объекта из поиска (достопримечательность, станция метро или вокзал, улица либо адрес загруженного района).</p>
            <div class="route-field">
              <label for="route-from">Откуда</label>
              <input id="route-from" type="text" autocomplete="off" spellcheck="false" placeholder="Например: Кремль" />
              <div id="route-from-suggest" class="route-suggest" hidden></div>
            </div>
            <div class="route-field">
              <label for="route-to">Куда</label>
              <input id="route-to" type="text" autocomplete="off" spellcheck="false" placeholder="Например: ВДНХ или улица Тверская" />
              <div id="route-to-suggest" class="route-suggest" hidden></div>
            </div>
            <div class="route-modes" role="group" aria-label="Способ передвижения">
              <button type="button" class="chip-btn route-mode-btn active" data-route-mode="walk" title="Пешком по тротуарной сети загруженных тайлов">Пешком</button>
              <button type="button" class="chip-btn route-mode-btn" data-route-mode="car" title="На автомобиле по графу полос (односторонние улицы учтены)">Авто</button>
              <button type="button" class="chip-btn route-mode-btn" data-route-mode="metro" title="Метро по справочной сети станций + пешие подходы">Метро</button>
              <button type="button" class="chip-btn route-mode-btn" data-route-mode="surface" title="Наземный ОТ: официальных маршрутов нет">Наземный ОТ</button>
            </div>
            <div class="route-actions">
              <button type="button" id="route-build" class="primary-btn">Построить маршрут</button>
              <button type="button" id="route-clear" class="ghost-btn">Очистить</button>
            </div>
            <div id="route-result" class="route-result" hidden></div>
            <p class="panel-note">Пеший и автомобильный маршруты строятся по дорожной сети загруженных z14-тайлов (без пробок и светофорных задержек). Метро — по справочной сети станций legacy: координаты приближённые, пересадки по совпадению названий, подходы пешком по прямой. Наземный общественный транспорт (автобусы, трамваи) достоверно не строится: официальных маршрутов и расписаний в проекте нет.</p>
          </section>

          <section data-panel="environment" class="panel-section" hidden>
            <h3 class="panel-title">Время суток</h3>
            <label class="slider-row" for="env-time-slider">
              <span>Часы</span>
              <input type="range" id="env-time-slider" min="0" max="24" step="0.25" aria-label="Время суток, часы" />
              <output id="env-time-value" class="mono">13:30</output>
            </label>
            <div id="env-tod-row" class="chip-row" role="group" aria-label="Пресеты времени суток">${envTodButtons}</div>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Автоматическое течение времени</strong><small>Плавная смена освещения; скорость — игровых минут за секунду</small></div>
              <input type="checkbox" class="switch" id="env-time-auto" />
            </label>
            <label class="slider-row" for="env-time-speed">
              <span>Скорость времени</span>
              <input type="range" id="env-time-speed" min="1" max="120" step="1" aria-label="Скорость времени, игровых минут в секунду" />
              <output id="env-time-speed-value" class="mono">20 мин/с</output>
            </label>

            <h3 class="panel-title">Погода</h3>
            <div id="env-weather-row" class="chip-row">${weatherButtons}</div>

            <h3 class="panel-title">Сезон</h3>
            <div id="env-season-row" class="chip-row">${seasonButtons}</div>

            <h3 class="panel-title">Историческая эпоха</h3>
            <label class="env-epoch-select" for="env-epoch-select">
              <span>Период</span>
              <select id="env-epoch-select">${epochOptions}</select>
            </label>
            <div id="env-epoch-info" class="epoch-info"></div>
            <p class="panel-note">Эпохи меняют сцену по достоверным справочным данным (метро, ориентиры, вокзалы и мосты) и по условной оценке застройки (стиль и высота здания из MVT). Точных годов постройки в тайлах нет: фильтр зданий — приближённая оценка. LOD2 (балконы и подъезды) в исторических эпохах отключается. Подложка OSM остаётся современной.</p>
          </section>

          <section data-panel="layers" class="panel-section" hidden>
            <h3 class="panel-title">Геоданные и слои</h3>
            <label class="toggle-row">
              <div class="toggle-text"><strong>OpenStreetMap</strong><small>Растровая геоподложка Cesium · tile.openstreetmap.org</small></div>
              <input type="checkbox" class="switch" id="layer-osm" data-layer="osm" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Границы районов</strong><small>119 районов · полигоны, контуры и подписи Cesium · OSM admin_level=8</small></div>
              <input type="checkbox" class="switch" id="layer-districts" data-layer="districts" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Метро · 3D-сеть</strong><small>15 линий · 256 станций · Three.js · реальные глубины (X-ray поверх карты)</small></div>
              <input type="checkbox" class="switch" id="layer-metro3d" data-layer="metro3d" />
            </label>

            <h3 class="panel-title">Городская поверхность · D2</h3>
            <p class="panel-hint">Векторные тайлы OpenFreeMap (OpenMapTiles) в Three.js: загружаются по мере обзора (не более 14 тайлов z14 на среднем качестве). Вблизи — LOD1 с шейдерными фасадами по 9 архитектурным типам и LOD2 с балконами, подъездами и карнизами. Время суток (Рассвет · Утро · День · Закат · Ночь), погода, сезон и исторические эпохи переключаются в верхней панели и во вкладке «Среда». Контуры и высоты зданий, улицы, вода, зелень и ж/д — данные OpenStreetMap (ODbL); цвета, стили, крыши, ширина улиц, остановки, фонари и деревья — процедурные.</p>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Здания</strong><small>Реальные контуры и высоты OSM (render_height) · LOD0/LOD1: шейдерные окна, рамы, витрины, панельные швы · LOD2 вблизи: балконы, подъезды, карнизы · стиль и крыши процедурные</small></div>
              <input type="checkbox" class="switch" id="layer-buildings" data-layer="buildings" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Дороги и улицы</strong><small>Проезжая часть, бордюры и тротуары, разметка, пешеходные переходы, остановки и уличные фонари · ширина, цвета и детали — визуальные</small></div>
              <input type="checkbox" class="switch" id="layer-roads" data-layer="roads" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Вода и реки</strong><small>Реки, пруды, озёра и водотоки OpenMapTiles</small></div>
              <input type="checkbox" class="switch" id="layer-water" data-layer="water" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Парки и зелёные зоны</strong><small>Парки, леса, газоны и сады · landcover / park</small></div>
              <input type="checkbox" class="switch" id="layer-parks" data-layer="parks" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Деревья и растительность</strong><small>Процедурные деревья в зелёных зонах (инстансы) · не данные OSM · видны вблизи</small></div>
              <input type="checkbox" class="switch" id="layer-trees" data-layer="trees" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Железные дороги</strong><small>Пути, трамвайные линии и балласт · transportation (rail)</small></div>
              <input type="checkbox" class="switch" id="layer-rail" data-layer="rail" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Землепользование</strong><small>Жилые, общественные и промышленные территории · landuse</small></div>
              <input type="checkbox" class="switch" id="layer-landuse" data-layer="landuse" />
            </label>
            <p class="panel-note">Каждый переключатель включает и отключает соответствующую геометрию слоя. Здания, деревья, остановки и фонари отрисовываются только там, где загружены тайлы z14; остальную подсистему карты закрывает растровая подложка OSM. Автомобили, пешеходы, светофоры, общественный транспорт, поезда и метро включаются во вкладке «Город» (живой город D3) — см. <code>STATUS.md</code>.</p>

            <h3 class="panel-title">Городская инфраструктура · D6</h3>
            <p class="panel-hint">Дороги всех классов OpenMapTiles (включая дворовые проезды, пешеходные улицы, велодорожки, тоннели и мосты), подписи улиц и номера домов, реальные входы OSM, названия парков, учреждения по категориям POI и трамваи. Каждый переключатель реально скрывает или показывает соответствующие подписи/объекты.</p>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Названия улиц</strong><small>Подписи улиц вдоль дорог · приоритет и масштаб · OpenMapTiles transportation_name</small></div>
              <input type="checkbox" class="switch" id="layer-streetLabels" data-layer="streetLabels" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Номера домов</strong><small>Реальные адресные точки housenumber OSM · клик открывает карточку здания/адреса</small></div>
              <input type="checkbox" class="switch" id="layer-houseNumbers" data-layer="houseNumbers" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Подъезды и входы</strong><small>Реальные entrance (main/staircase/home/…) из OSM API при приближении · без выдуманных входов</small></div>
              <input type="checkbox" class="switch" id="layer-entrances" data-layer="entrances" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Названия парков</strong><small>Подписи парков, скверов и зелёных зон · реальные названия park/POI OSM</small></div>
              <input type="checkbox" class="switch" id="layer-parkLabels" data-layer="parkLabels" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Больницы</strong><small>POI hospital (кроме поликлиник) · значок, подпись, стилизация фасада</small></div>
              <input type="checkbox" class="switch" id="layer-poiHospitals" data-layer="poiHospitals" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Поликлиники и медцентры</strong><small>hospital/clinic, doctors, dentist · стоматологии и частные клиники</small></div>
              <input type="checkbox" class="switch" id="layer-poiClinics" data-layer="poiClinics" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Аптеки</strong><small>POI pharmacy · зеленый значок-крест, подпись вблизи</small></div>
              <input type="checkbox" class="switch" id="layer-poiPharmacies" data-layer="poiPharmacies" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Полиция и службы безопасности</strong><small>POI police, fire_station · щит/пламя, стилизация фасада</small></div>
              <input type="checkbox" class="switch" id="layer-poiPolice" data-layer="poiPolice" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Магазины и торговые центры</strong><small>shop, grocery, supermarket, mall · коммерческие здания и подписи</small></div>
              <input type="checkbox" class="switch" id="layer-poiShops" data-layer="poiShops" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Рынки</strong><small>POI marketplace / grocery marketplace · рыночные комплексы</small></div>
              <input type="checkbox" class="switch" id="layer-poiMarkets" data-layer="poiMarkets" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Школы и образование</strong><small>школы, детские сады, колледжи, вузы, библиотеки</small></div>
              <input type="checkbox" class="switch" id="layer-poiSchools" data-layer="poiSchools" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Другие учреждения</strong><small>вокзалы, почта, банки, МФЦ/госучреждения, музеи, театры, спорт, кафе, храмы</small></div>
              <input type="checkbox" class="switch" id="layer-poiOther" data-layer="poiOther" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Трамвайные пути</strong><small>Рельсы, основание, контактная сеть и опоры · отдельно от железных дорог</small></div>
              <input type="checkbox" class="switch" id="layer-tramTracks" data-layer="tramTracks" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Трамваи</strong><small>Движение трамваев по реальным путям · номера маршрутов из OSM API (если загружены)</small></div>
              <input type="checkbox" class="switch" id="layer-tramVehicles" data-layer="tramVehicles" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Трамвайные остановки</strong><small>Реальные POI tram_stop · навесы, подписи и карточки остановок</small></div>
              <input type="checkbox" class="switch" id="layer-tramStops" data-layer="tramStops" />
            </label>
          </section>

          <section data-panel="tours" class="panel-section" hidden>
            <p class="panel-hint">Готовые маршруты-туры по Москве. Камера последовательно перелетает между точками маршрута.</p>
            <div id="tours-list" class="tour-list"></div>
          </section>

          <section data-panel="living" class="panel-section" hidden>
            <h3 class="panel-title">Живой город · D3</h3>
            <p class="panel-hint">Симуляция по реальной дорожной сети и путям OpenStreetMap вокруг камеры: автомобили, пешеходы, светофоры, автобусы/электробусы, электрички, трамваи и поезда метро. Число активных объектов зависит от плотности, качества и высоты камеры.</p>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Автомобили и такси</strong><small>Легковые, такси, фургоны, грузовики · полосы, повороты, светофоры, дистанция · симуляция</small></div>
              <input type="checkbox" class="switch" id="living-cars" data-living="carsEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Автобусы и электробусы</strong><small>Симуляционные маршруты по реальным улицам и остановкам · остановки на остановках</small></div>
              <input type="checkbox" class="switch" id="living-transit" data-living="transitEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Пешеходы</strong><small>Тротуары вдоль улиц, переходы по сигналу светофора · разные скорости и модели</small></div>
              <input type="checkbox" class="switch" id="living-pedestrians" data-living="pedestriansEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Светофоры</strong><small>Автомобильные и пешеходные · фазы синхронизированы с движением · симуляционные</small></div>
              <input type="checkbox" class="switch" id="living-lights" data-living="trafficLightsEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Электрички и поезда</strong><small>Движение по реальным ж/д путям OpenStreetMap · платформы симуляционные</small></div>
              <input type="checkbox" class="switch" id="living-trains" data-living="trainsEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Трамваи</strong><small>По реальным трамвайным путям; остановки — реальные POI или симуляционные</small></div>
              <input type="checkbox" class="switch" id="living-trams" data-living="tramsEnabled" />
            </label>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Поезда метро</strong><small>Движение по линиям, остановки на станциях · X-Ray и подземный режим</small></div>
              <input type="checkbox" class="switch" id="living-metro" data-living="metroTrainsEnabled" />
            </label>

            <h3 class="panel-title">Плотность и управление</h3>
            <label class="slider-row" for="living-traffic-density">
              <span>Плотность транспорта</span>
              <input type="range" id="living-traffic-density" min="0" max="100" step="5" aria-label="Плотность транспорта" />
              <output id="living-traffic-density-value" class="mono">60%</output>
            </label>
            <label class="slider-row" for="living-ped-density">
              <span>Плотность пешеходов</span>
              <input type="range" id="living-ped-density" min="0" max="100" step="5" aria-label="Плотность пешеходов" />
              <output id="living-ped-density-value" class="mono">60%</output>
            </label>
            <div class="living-actions">
              <button type="button" id="living-pause" class="ghost-btn">Пауза симуляции</button>
              <button type="button" id="living-underground" class="ghost-btn">Подземный режим метро: выкл</button>
            </div>
            <p class="panel-note">Движение — процедурная симуляция D3 по реальным данным OSM (улицы, пути, POI-остановки). Официальных маршрутов/расписаний в проекте нет: автобусы, электробусы, платформы электричек и расписание метро помечаются как симуляционные. Подземный режим скрывает поверхность города и показывает тоннели, станции и поезда метро на тёмном фоне. Клик по транспортному средству на карте открывает карточку.</p>
          </section>

          <section data-panel="diagnostics" class="panel-section" hidden>
            <h3 class="panel-title">Связка CesiumJS ↔ Three.js</h3>
            <label class="toggle-row">
              <div class="toggle-text"><strong>Маяки синхронизации</strong><small>Технические 3D-маркеры в реальных координатах (Кремль, ВДНХ, МГУ). Не объекты города.</small></div>
              <input type="checkbox" class="switch" id="layer-syncProbes" data-layer="syncProbes" />
            </label>
            <div class="diag-card">
              <div class="diag-row"><span>Проверка проекции</span><strong id="sync-readout" class="mono">—</strong></div>
              <div class="diag-row"><span>Камера Three</span><span id="diag-camera" class="mono">—</span></div>
              <div class="diag-row"><span>Слои Three</span><span id="diag-render" class="mono">—</span></div>
            </div>
            <h3 class="panel-title">Городская поверхность D2</h3>
            <div class="diag-card">
              <div class="diag-row"><span>Тайлы · здания · деревья · остановки</span><span id="diag-city" class="mono">—</span></div>
              <div class="diag-row"><span>Загрузка · кэш · декодер</span><span id="diag-city-queue" class="mono">—</span></div>
            </div>
            <h3 class="panel-title">Живой город D3</h3>
            <div class="diag-card">
              <div class="diag-row"><span>Транспорт · пешеходы · поезда</span><span id="diag-living" class="mono">—</span></div>
            </div>
            <h3 class="panel-title">Среда и объекты D4</h3>
            <div class="diag-card">
              <div class="diag-row"><span>Время · погода · эпоха · ориентиры · избранное</span><span id="diag-env" class="mono">—</span></div>
            </div>
            <h3 class="panel-title">Здания D5 — контроль геометрии</h3>
            <div class="diag-card">
              <div class="diag-row"><span>Загружено зданий · части · без высоты</span><span id="diag-buildings" class="mono">—</span></div>
              <div class="diag-row"><span>Аудит: дубли · контуры · пересечения · вне контура</span><span id="diag-audit" class="mono">—</span></div>
              <div class="diag-row diag-row-action"><span id="diag-audit-status">Аудит не запускался</span><button type="button" id="audit-buildings-btn" class="ghost-btn small">Проверить здания</button></div>
            </div>
            <div id="diag-audit-samples" class="audit-samples"></div>
            <h3 class="panel-title">Городская инфраструктура D6 — покрытие данных</h3>
            <div class="diag-card">
              <div class="diag-row"><span>Улицы · адреса · парки · POI · входы · трамвай</span><span id="diag-coverage" class="mono diag-wrap">—</span></div>
            </div>
            <p class="panel-note">D6: дорожная сеть расширена (service/дворовые проезды, path/footway/pedestrian/cycleway, тоннели, мосты, развязки по layer, стрелки oneway); подписи улиц и номера домов — из реальных данных OpenMapTiles. Входы в здания и номера трамвайных маршрутов подгружаются из OSM API при приближении камеры (кэш IndexedDB); если API недоступен, входы и маршруты не выдумываются и остаются пустыми. Учреждения — только реальные именованные POI OSM; стилизация фасадов по категории POI процедурная, без изменения назначения зданий.</p>
            <p class="panel-note">Аудит проверяет отображаемые тайлы: некорректные и самопересекающиеся контуры, похожие дубликаты и подозрительные пересечения (без частей 3D-моделей), выход вершин LOD0/LOD1 за исходный контур (выборка треугольников). Диагностика ничего не удаляет; спорные случаи требуют проверки. Скрытые контуры OpenMapTiles <code>hide_3d</code> не рисуются поверх building:part.</p>
            <p class="panel-note">Тайлы OpenFreeMap (OpenMapTiles) выбираются по видимой области (z14 — здания, z13/z12 — дальний обзор), декодируются в Web Worker'ах и кэшируются в IndexedDB. Вблизи тайл перекодируется с LOD1 (шейдерные фасады) и лениво — с LOD2 (инстансы балконов/подъездов/карнизов с бюджетом на кадр). Вытесненные тайлы освобождают GPU-память. Тени включаются на профиле «Высокое» при высоте камеры ниже 950 м.</p>
            <p class="panel-note">Проекция одной и той же геоточки (шпиль Кремля) считается независимо через <code>scene.cartesianToCanvasCoordinates</code> Cesium и через камеру Three с плавающим началом. Расхождение в пикселях должно быть меньше 1 px.</p>
            <h3 class="panel-title">Среда</h3>
            <ul class="plain-list">
              <li>CesiumJS 1.148 · OSM imagery · Ellipsoid terrain (без токена ion)</li>
              <li>Three.js 0.187 · прозрачный слой поверх Cesium, рендер в <code>postRender</code></li>
              <li>OpenFreeMap / OpenMapTiles · MVT-тайлы в Web Workers · кэш IndexedDB · LOD0/LOD1/LOD2 · тротуары, остановки, фонари</li>
              <li>Фасады LOD1 — GLSL-шейдер (9 типов) · окна/балконы/подъезды/карнизы LOD2 — InstancedMesh · день/вечер/ночь · тени на «Высоком»</li>
              <li>Живой город D3: полосы/светофоры по реальным улицам · InstancedMesh-транспорт и пешеходы · симуляционные маршруты ОТ и платформы · поезда метро</li>
              <li>Данные: OSM (ODbL) + справочники legacy MOSCOW 3D</li>
            </ul>
          </section>
        </div>
      </aside>

      <button id="sidebar-open" class="sidebar-open ui-layer" title="Открыть панель (B)" hidden aria-label="Открыть панель">
        <svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 7h16M4 12h16M4 17h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>

      <div class="bottom-dock">
        <div id="tour-hud" class="tour-hud ui-layer" hidden>
          <div class="tour-top">
            <span class="kind-chip kind-tour">Тур</span>
            <strong id="tour-name"></strong>
            <span id="tour-progress" class="tour-progress mono"></span>
          </div>
          <div class="tour-step"><span class="tour-step-label">Точка маршрута</span><span id="tour-step-name"></span></div>
          <div class="tour-actions">
            <button id="tour-prev" class="ghost-btn">← Назад</button>
            <button id="tour-next" class="primary-btn">Далее →</button>
            <button id="tour-stop" class="ghost-btn">Завершить</button>
          </div>
        </div>

        <div id="flight-hud" class="flight-hud ui-layer" hidden>
          <div class="flight-row">
            <div class="flight-title"><span class="pulse-dot"></span>Свободный полёт <span id="flight-lock-hint" class="lock-hint">клик по карте — захват мыши</span></div>
            <label class="speed-control">Скорость
              <input id="speed-slider" type="range" min="5" max="600" step="5" aria-label="Скорость полёта" />
              <output id="speed-value" class="mono">80 м/с</output>
            </label>
          </div>
          <div class="flight-hint"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> движение · <kbd>Q</kbd>/<kbd>E</kbd> вниз/вверх · мышь — обзор · <kbd>Shift</kbd> ×4 · <kbd>Ctrl</kbd> ×0.2 · <kbd>[</kbd><kbd>]</kbd> скорость · <kbd>F</kbd> выйти</div>
        </div>

        <div id="modebar" class="modebar ui-layer" role="group" aria-label="Режим камеры">
          <button class="mode-btn" data-mode="orbit" title="Орбитальная камера Cesium: ЛКМ — вращение, СКМ — наклон, колесо — масштаб">
            <span class="mode-ico">◎</span>Орбита
          </button>
          <button class="mode-btn" data-mode="free" title="Свободный полёт: WASD + Q/E, обзор мышью, скорость не зависит от колеса">
            <span class="mode-ico">✈</span>Свободный полёт<kbd>F</kbd>
          </button>
        </div>
      </div>

      <aside id="info-card" class="info-card ui-layer" hidden>
        <div class="info-head">
          <span id="info-kind" class="kind-chip"></span>
          <button id="info-close" class="icon-btn small" title="Закрыть карточку" aria-label="Закрыть">×</button>
        </div>
        <h2 id="info-title"></h2>
        <p id="info-subtitle" class="info-subtitle"></p>
        <p id="info-desc" class="info-desc"></p>
        <dl id="info-facts" class="facts"></dl>
        <div id="info-warn" class="note warn" hidden></div>
        <div id="info-source" class="note" hidden></div>
        <div class="info-actions">
          <button id="info-fav" class="ghost-btn" title="Добавить в избранное">☆ В избранное</button>
          <button id="info-copy" class="ghost-btn" title="Скопировать адрес или название в буфер обмена">⧉ Скопировать адрес</button>
          <button id="info-explore" class="primary-btn" hidden title="Войти внутрь станции (эталонная модель D7.1)">Исследовать станцию</button>
          <button id="info-fly" class="primary-btn">Приблизиться</button>
          <span id="info-coords" class="mono info-coords"></span>
        </div>
      </aside>

      <div id="station-hud" class="station-hud ui-layer" role="status" hidden>
        <span class="kind-chip kind-metro">Станция</span>
        <strong id="station-hud-name"></strong>
        <small class="station-hud-hint">Свободный полёт: WASD / Q,E — движение, мышь — обзор</small>
        <button id="station-exit-btn" class="primary-btn small">На поверхность</button>
      </div>

      <aside id="districts-panel" class="districts-panel ui-layer" aria-label="Районы Москвы" hidden>
        <div class="districts-head">
          <div class="districts-head-text">
            <strong>Районы Москвы</strong>
            <small id="districts-count" class="mono"></small>
          </div>
          <button id="districts-close" class="icon-btn small" title="Закрыть панель районов" aria-label="Закрыть панель районов">×</button>
        </div>
        <div class="districts-search">
          <input id="district-search" type="search" autocomplete="off" spellcheck="false" placeholder="Поиск района: Арбат, Митино…" aria-label="Поиск района Москвы" />
        </div>
        <div id="districts-selected" class="districts-selected" hidden>
          <div class="districts-selected-text">
            <span class="kind-chip kind-district">Выбран</span>
            <strong id="districts-selected-name"></strong>
            <small id="districts-selected-meta" class="mono"></small>
          </div>
          <button id="districts-selected-clear" class="icon-btn small" title="Снять выделение района" aria-label="Снять выделение района">×</button>
        </div>
        <div id="districts-list" class="districts-list"></div>
        <div class="districts-foot panel-note">Границы — OpenStreetMap admin_level=8 (119 районов, 9 округов). Камера летит к центру габаритов реального контура и подбирает высоту по размеру района; «← Назад» возвращает камеру.</div>
      </aside>

      <div id="district-banner" class="district-banner ui-layer" role="status" hidden>
        <span class="kind-chip kind-district">Район</span>
        <strong id="district-banner-name"></strong>
        <span id="district-banner-meta" class="mono"></span>
        <button id="district-banner-clear" class="icon-btn small" title="Снять выделение района" aria-label="Снять выделение района">×</button>
      </div>

      <div id="toast" class="toast" role="status" aria-live="polite" hidden></div>

      <div id="help-modal" class="modal-backdrop" hidden>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="help-title">
          <header class="modal-head">
            <h2 id="help-title">Управление и справка</h2>
            <button id="help-close" class="icon-btn small" aria-label="Закрыть">×</button>
          </header>
          <div class="modal-body">
            <section>
              <h3>Орбитальная камера</h3>
              <ul class="key-list">
                <li><span><kbd>ЛКМ</kbd> + перетаскивание</span><span>Вращение вокруг цели</span></li>
                <li><span><kbd>СКМ</kbd> + перетаскивание</span><span>Наклон камеры</span></li>
                <li><span><kbd>Колесо</kbd></span><span>Масштаб (приближение/отдаление)</span></li>
                <li><span><kbd>ПКМ</kbd> + перетаскивание</span><span>Приближение (штатное управление Cesium)</span></li>
                <li><span><kbd>F</kbd></span><span>Перейти в свободный полёт</span></li>
              </ul>
            </section>
            <section>
              <h3>Свободный полёт</h3>
              <ul class="key-list">
                <li><span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span><span>Движение вперёд/назад/в стороны</span></li>
                <li><span><kbd>Q</kbd> / <kbd>E</kbd></span><span>Вниз / вверх по вертикали</span></li>
                <li><span>Мышь</span><span>Обзор (клик по карте захватывает курсор)</span></li>
                <li><span><kbd>Esc</kbd></span><span>Отпустить курсор (режим полёта остаётся)</span></li>
                <li><span><kbd>Shift</kbd> / <kbd>Ctrl</kbd></span><span>Ускорение ×4 / точное движение ×0.2</span></li>
                <li><span><kbd>[</kbd> / <kbd>]</kbd></span><span>Уменьшить / увеличить скорость</span></li>
                <li><span>Слайдер скорости</span><span>Колесо мыши скорость не меняет</span></li>
                <li><span><kbd>F</kbd></span><span>Выйти из свободного полёта</span></li>
              </ul>
            </section>
            <section>
              <h3>Поиск и интерфейс</h3>
              <ul class="key-list">
                <li><span><kbd>/</kbd> или <kbd>Ctrl</kbd>+<kbd>K</kbd></span><span>Фокус в строке поиска</span></li>
                <li><span><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd></span><span>Выбор результата поиска</span></li>
                <li><span><kbd>F1</kbd></span><span>Открыть/закрыть справку</span></li>
                <li><span><kbd>B</kbd></span><span>Свернуть/развернуть боковую панель</span></li>
                <li><span><kbd>Esc</kbd></span><span>Закрыть карточку/поиск/справку</span></li>
                <li><span><kbd>Backspace</kbd></span><span>Вернуться к предыдущему положению камеры</span></li>
                <li><span>Рассвет · Утро · День · Закат · Ночь</span><span>Время суток в верхней панели и во вкладке «Среда»: непрерывный час, динамическое солнце, окна, фонари, тонирование подложки</span></li>
                <li><span>Кнопка «Районы»</span><span>Панель районов Москвы по административным округам с поиском; выбор района подсвечивает его реальные границы OSM и плавно перемещает камеру, «← Назад» возвращает камеру, Esc закрывает панель</span></li>
                <li><span>Вкладка «Среда»</span><span>Погода, сезон, автоматическое течение времени и исторические эпохи</span></li>
                <li><span>Вкладка «Маршрут»</span><span>Пешие, автомобильные и метро-маршруты по загруженной сети; наземный ОТ честно недоступен</span></li>
                <li><span>Вкладка «Город»</span><span>Живой город D3: включение/отключение типов транспорта, плотность, пауза, подземный режим метро</span></li>
                <li><span>Клик по транспорту/поезду/зданию/ориентиру</span><span>Карточка объекта: тип, адрес, высота, улица, район; кнопка «В избранное»</span></li>
              </ul>
            </section>
            <section>
              <h3>Честность данных D4</h3>
              <p class="modal-note">Поиск по улицам, зданиям, адресам и организациям работает только по загруженным z14-тайлам OpenMapTiles вокруг обзора (не по всей Москве). Годов постройки в MVT-тайлах нет: стиль, этажность и фильтр застройки по эпохам — процедурные оценки по высоте и типу. Маршруты пешком и на авто строятся по графу улиц загруженных тайлов (без пробок); метро — по справочной сети legacy с приближёнными координатами и пешими подходами по прямой; официальных маршрутов наземного ОТ и расписаний в проекте нет. Модели ориентиров, вокзалов и мостов — упрощённые процедурные реконструкции, координаты и датировка вокзалов/мостов приближённые. Погода и сезоны — визуальные пресеты (частицы, тонирование, снежный покров), не метеоданные. Подложка OSM в исторических эпохах остаётся современной.</p>
              <p class="modal-note">D5: 119 районов и их округа — из districts.json (реальные границы OSM admin_level=8) и справочника округов старой версии; ТиНАО без загруженных полигонов не выдумывается. Перелёт к району считается по габаритам реального контура. Контуры OpenMapTiles с hide_3d и части 3D-моделей зданий больше не рисуются как лишние коробки; приближённые модели ориентиров D4 скрываются поверх загруженных реальных зданий OSM и возвращаются при отключённом слое зданий.</p>
              <p class="modal-note">D6: дороги всех классов (включая service/дворовые проезды, пешеходные улицы, велосипедные дорожки, тоннели, мосты и многоуровневые развязки по layer), подписи улиц и номера домов, названия парков, учреждения по категориям POI — из реальных данных OpenStreetMap/OpenMapTiles в пределах загруженных тайлов. Входы в здания и номера трамвайных маршрутов подгружаются из OSM API при приближении камеры; если API недоступен, входы и маршруты не выдумываются. Автоматически сгенерированные подъезды не показываются: только реальные теги entrance. Учреждения — только реальные POI; стилизация их фасадов, значки и подписи — визуальная интерпретация, не изменяющая назначение здания. Трамваи движутся по реальным трамвайным путям OSM; расписание симуляционное, остановки — реальные tram_stop (или симуляционные с пометкой), номера маршрутов — из OSM API, если загружены. Полнота данных зависит от загруженных тайлов и доступности OSM API.</p>
            </section>
            <section>
              <h3>Честность данных D3</h3>
              <p class="modal-note">Движение в «живом городе» — процедурная симуляция по реальным данным OpenStreetMap: полосы и повороты строятся по реальным улицам и свойству oneway, пешеходы идут по тротуарам вдоль этих улиц, светофоры и их фазы симуляционные. Официальных маршрутов и расписаний (GTFS и т.п.) в проекте нет: маршруты автобусов/электробусов строятся процедурно по реальным улицам и реальным остановкам (POI bus_stop) и явно помечаются как симуляционные; платформы электричек симуляционные (в тайлах OpenMapTiles станций нет); трамвайные остановки берутся из POI tram_stop, при их отсутствии — симуляционные. Поезда метро идут по справочной сети станций legacy (координаты/глубины приближённые), расписание симуляционное. Автомобили и пешеходы не являются реальными объектами; их модели процедурные.</p>
            </section>
            <section>
              <h3>Честность данных D0–D2</h3>
              <p class="modal-note">OpenStreetMap: улицы, границы районов, подложка и векторные тайлы городской поверхности (OpenFreeMap / OpenMapTiles) — реальные геоданные (ODbL). Контуры и высоты зданий взяты из OSM (render_height), а классы POI (магазины, офисы, производство, остановки) — из OSM POI; архитектурный стиль, фасады, окна, балконы, подъезды, карнизы, форма крыш, цвета и ширина улиц, тротуары, остановки и фонари — процедунная визуальная интерпретация (не точная реконструкция конкретных зданий). Справочники метро, аэропортов и достопримечательностей извлечены из старого MOSCOW 3D; координаты станций приближённые, глубины справочные. Технические маяки синхронизации — не объекты города.</p>
            </section>
          </div>
        </div>
      </div>

      <footer class="statusbar">
        <div class="status-left">
          <span class="status-item"><span id="status-camera" class="mono status-camera">—</span></span>
        </div>
        <div class="status-right">
          <span class="status-credits">Данные: © OpenStreetMap contributors (ODbL) · OpenFreeMap / OpenMapTiles</span>
          <div id="cesium-credits" class="cesium-credits"></div>
          <span class="status-tech">CesiumJS · Three.js · OpenFreeMap</span>
        </div>
      </footer>
    `;
  }

  private renderPlacesList(): void {
    const list = this.byId('places-list');
    const groups: { title: string; kinds: string[] }[] = [
      { title: 'Достопримечательности', kinds: ['landmark'] },
      { title: 'Аэропорты', kinds: ['airport'] },
      { title: 'Точки обзора', kinds: ['viewpoint'] },
      { title: 'Парки и зоны отдыха', kinds: ['park'] },
    ];
    let html = '';
    for (const group of groups) {
      const items = this.places.filter((p) => group.kinds.includes(p.kind));
      if (!items.length) continue;
      html += `<div class="list-heading">${escapeHtml(group.title)}<span>${items.length}</span></div>`;
      for (const item of items) {
        html += `
          <button class="place-row" data-place-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title)}">
            <span class="place-dot kind-${item.kind}" ${item.color ? `style="background:${item.color}"` : ''}>${item.kind === 'landmark' ? '★' : KIND_ICON[item.kind] || '•'}</span>
            <span class="place-text"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></span>
          </button>`;
      }
    }
    list.innerHTML = html;
    list.querySelectorAll<HTMLButtonElement>('.place-row').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = this.allPlaces.find((p) => p.id === btn.dataset.placeId);
        if (item) this.actions.pickPlace(item);
      });
    });
  }

  private renderToursList(): void {
    const list = this.byId('tours-list');
    let html = '';
    for (const [i, tour] of this.tours.entries()) {
      const kindLabel = tour.kind === 'city' ? 'Городской' : 'Тематический';
      html += `
        <div class="tour-card" data-tour-index="${i}">
          <div class="tour-card-head">
            <span class="kind-chip ${tour.kind === 'city' ? 'kind-landmark' : 'kind-metro'}">${kindLabel}</span>
            <span class="tour-count">${tour.steps.length} ${tour.steps.length === 1 ? 'точка' : tour.steps.length < 5 ? 'точки' : 'точек'}</span>
          </div>
          <strong class="tour-card-name">${escapeHtml(tour.name)}</strong>
          <div class="tour-card-steps">${tour.steps.map((s) => escapeHtml(s.name)).join(' · ')}</div>
          <button class="primary-btn small" data-tour-start="${i}">Запустить тур</button>
        </div>`;
    }
    list.innerHTML = html;
    list.querySelectorAll<HTMLButtonElement>('[data-tour-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tour = this.tours[Number(btn.dataset.tourStart)];
        if (tour) this.actions.startTour(tour);
      });
    });
  }

  // -------------------------------------------------------------------------
  // События
  // -------------------------------------------------------------------------

  private bindStaticEvents(): void {
    // Табы боковой панели
    this.root.querySelectorAll<HTMLButtonElement>('.sidebar-tabs .tab').forEach((tab) => {
      tab.addEventListener('click', () => appStore.getState().setPanelTab(tab.dataset.tab as SidebarTab));
    });
    this.byId('sidebar-collapse').addEventListener('click', () => appStore.getState().setSidebarOpen(false));
    this.sidebarOpenBtn.addEventListener('click', () => appStore.getState().setSidebarOpen(true));

    // Переключатели слоёв
    this.root.querySelectorAll<HTMLInputElement>('input[data-layer]').forEach((input) => {
      input.addEventListener('change', () => {
        appStore.getState().setLayer(input.dataset.layer as LayerKey, input.checked);
      });
    });

    // Поиск
    this.searchInput.addEventListener('input', () => this.updateSearch(this.searchInput.value));
    this.searchInput.addEventListener('keydown', (e) => this.onSearchKeyDown(e));
    this.searchInput.addEventListener('focus', () => {
      if (this.searchInput.value.trim()) this.updateSearch(this.searchInput.value);
      else this.showSearchHistory();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Node)) return;
      if (!e.target.isConnected || !this.searchResults.parentElement?.contains(e.target)) {
        this.hideSearchResults();
      }
    });

    // Верхняя панель
    const qualitySelect = this.byId<HTMLSelectElement>('quality-select');
    qualitySelect.addEventListener('change', () => appStore.getState().setQuality(qualitySelect.value as QualityKey));
    this.root.querySelectorAll<HTMLButtonElement>('.tod-btn').forEach((btn) => {
      btn.addEventListener('click', () => appStore.getState().setTimeOfDay(btn.dataset.tod as TimeOfDay));
    });
    this.bindLivingControls();
    this.bindRouteControls();
    this.bindEnvironmentControls();
    this.bindDistrictControls();
    this.byId('audit-buildings-btn').addEventListener('click', () => this.actions.auditBuildings());
    this.byId('camera-back-btn').addEventListener('click', () => this.actions.cameraBack());
    this.byId('home-btn').addEventListener('click', () => this.actions.flyHome());
    this.byId('help-btn').addEventListener('click', () => appStore.getState().setHelpOpen(true));

    // Режимы камеры
    this.modebar.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.actions.setCameraMode(btn.dataset.mode as CameraMode));
    });

    // Карточка объекта
    this.byId('info-close').addEventListener('click', () => appStore.getState().select(null));
    this.byId('info-fly').addEventListener('click', () => {
      const sel = appStore.getState().selected;
      if (sel) this.actions.pickPlace(sel);
    });
    this.byId('info-fav').addEventListener('click', () => {
      const sel = appStore.getState().selected;
      if (sel) appStore.getState().toggleFavorite(sel);
    });
    this.byId('info-copy').addEventListener('click', () => {
      void this.copyAddress();
    });
    // D7.1: «Исследовать станцию» / «На поверхность»
    this.byId('info-explore').addEventListener('click', () => {
      const sel = appStore.getState().selected;
      if (sel && sel.kind === 'metro') this.actions.exploreStation(sel.title);
    });
    this.byId('station-exit-btn').addEventListener('click', () => this.actions.exitStation());

    // Тур
    this.byId('tour-prev').addEventListener('click', () => this.actions.tourPrev());
    this.byId('tour-next').addEventListener('click', () => this.actions.tourNext());
    this.byId('tour-stop').addEventListener('click', () => this.actions.tourStop());

    // Справка
    this.byId('help-close').addEventListener('click', () => appStore.getState().setHelpOpen(false));
    this.helpModal.addEventListener('pointerdown', (e) => {
      if (e.target === this.helpModal) appStore.getState().setHelpOpen(false);
    });

    // Скорость полёта
    this.speedSlider.addEventListener('input', () => appStore.getState().setFlySpeed(Number(this.speedSlider.value)));

    // Глобальные клавиши
    this.keyHandler = (e: KeyboardEvent) => this.onGlobalKeyDown(e);
    window.addEventListener('keydown', this.keyHandler);

    // Освобождение курсора (браузер обрабатывает Esc при активном pointer lock сам):
    // запоминаем момент, чтобы следующий сразу за этим Esc не выключил режим полёта.
    this.pointerLockHandler = () => {
      if (document.pointerLockElement == null) this.lastPointerUnlock = performance.now();
    };
    document.addEventListener('pointerlockchange', this.pointerLockHandler);
  }

  private onGlobalKeyDown(e: KeyboardEvent): void {
    const state = appStore.getState();
    if (e.code === 'F1') {
      e.preventDefault();
      state.setHelpOpen(!state.helpOpen);
      return;
    }
    if (e.code === 'KeyB' && !isTypingTarget(e.target)) {
      e.preventDefault();
      state.setSidebarOpen(!state.sidebarOpen);
      return;
    }
    if ((e.code === 'Slash' || (e.code === 'KeyK' && (e.ctrlKey || e.metaKey))) && !isTypingTarget(e.target)) {
      e.preventDefault();
      if (!state.sidebarOpen) state.setSidebarOpen(true);
      this.searchInput.focus();
      this.searchInput.select();
      return;
    }
    if (e.code === 'KeyF' && !isTypingTarget(e.target) && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (state.helpOpen) return;
      e.preventDefault();
      this.actions.setCameraMode(state.cameraMode === 'free' ? 'orbit' : 'free');
      return;
    }
    if (e.code === 'Escape') {
      if (state.helpOpen) {
        state.setHelpOpen(false);
        return;
      }
      if (!this.searchResults.hidden) {
        this.hideSearchResults();
        this.searchInput.blur();
        return;
      }
      if (this.closeDistrictsPanel()) return;
      if (state.exploreStation) {
        // Выход из станции на поверхность (если курсор не захвачен)
        if (document.pointerLockElement == null) this.actions.exitStation();
        return;
      }
      if (state.selected) {
        state.select(null);
        return;
      }
      if (state.cameraMode === 'free') {
        // Если курсор не захвачен — Esc выходит из режима полёта.
        // Если захвачен — браузер сам отпускает курсор, режим остаётся.
        const justUnlocked = performance.now() - this.lastPointerUnlock < 400;
        if (document.pointerLockElement == null && !justUnlocked) this.actions.setCameraMode('orbit');
      }
      return;
    }
    if (e.code === 'Backspace' && !isTypingTarget(e.target)) {
      e.preventDefault();
      this.actions.cameraBack();
      return;
    }
    if (e.code === 'Digit0' && !isTypingTarget(e.target)) {
      this.actions.flyHome();
    }
  }

  // -------------------------------------------------------------------------
  // Поиск
  // -------------------------------------------------------------------------

  private updateSearch(query: string): void {
    this.lastQuery = query.trim();
    window.clearTimeout(this.searchDebounceTimer);
    this.remoteSeq++;
    this.historyMode = false;
    const q = this.lastQuery;
    if (!q) {
      this.remoteMatches = [];
      this.remoteLoading = false;
      if (this.searchHistory.length) this.showSearchHistory();
      else this.hideSearchResults();
      return;
    }
    const local = this.actions.searchItems
      ? this.actions.searchItems(q, 12)
      : searchPlaces(this.allPlaces, q, 12);
    this.remoteMatches = [];
    this.remoteLoading = false;
    this.setSearchMatches(local);
    const geo = this.actions.geocodeAddress;
    if (!geo || q.length < 2) return;
    const seq = this.remoteSeq;
    this.remoteLoading = true;
    this.searchDebounceTimer = window.setTimeout(() => {
      if (seq !== this.remoteSeq) return;
      geo(q, 6)
        .then((items) => {
          if (seq !== this.remoteSeq) return;
          this.remoteMatches = items;
          this.remoteLoading = false;
          this.setSearchMatches(this.mergeSearchResults(local, items, q), false);
        })
        .catch(() => {
          if (seq !== this.remoteSeq) return;
          this.remoteLoading = false;
          this.renderSearchResults();
        });
    }, 350);
  }

  /**
   * D8: объединение локальных и сетевых результатов. Если в запросе есть номер дома,
   * поднимаем наверх объекты, где этот номер реально встречается (дом/организация по адресу),
   * чтобы «Москва, Арбат, 1» показывал дом, а не одноимённый район.
   */
  private mergeSearchResults(local: SearchItem[], remote: SearchItem[], q: string): SearchItem[] {
    const seen = new Set(local.map((it) => it.id));
    const merged: SearchItem[] = [...local];
    for (const it of remote) {
      if (merged.length >= 18) break;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      merged.push(it);
    }
    const nums = q.match(/\d+[а-яa-z]?/gi);
    if (nums && nums.length) {
      const numTokens = nums.map((n) => n.toLowerCase());
      const rank = (it: SearchItem): number => {
        const hay = `${it.title} ${it.subtitle} ${it.aliases?.join(' ') ?? ''}`.toLowerCase();
        let s = 0;
        for (const n of numTokens) if (hay.includes(n)) s += 2;
        if (it.kind === 'building') s += 1;
        else if (it.kind === 'organization' || it.kind === 'street') s += 0.5;
        return s;
      };
      const ranked = merged.map((it, idx) => ({ it, idx, r: rank(it) }));
      ranked.sort((a, b) => b.r - a.r || a.idx - b.idx);
      ranked.forEach((e, i) => {
        merged[i] = e.it;
      });
    }
    return merged;
  }

  /** D8: раскладка результатов по категориям (группы) с сохранением исходного порядка внутри. */
  private setSearchMatches(items: SearchItem[], resetFilter = true): void {
    // Порядок групп — по лучшему (минимальному) исходному рангу элемента в группе,
    // чтобы релевантность поиска не зависела от фиксированного порядка категорий:
    // «Тверская улица» → первой группа «Улицы», «Арбат, 1» → «Дома и адреса».
    const groupItems = new Map<string, SearchItem[]>();
    const groupBest = new Map<string, number>();
    items.forEach((it, idx) => {
      const g = this.searchGroupLabel(it.kind);
      const list = groupItems.get(g);
      if (list) list.push(it);
      else groupItems.set(g, [it]);
      const best = groupBest.get(g);
      if (best == null || idx < best) groupBest.set(g, idx);
    });
    const orderedGroups = [...groupItems.keys()].sort(
      (a, b) => (groupBest.get(a) ?? 0) - (groupBest.get(b) ?? 0),
    );
    const ordered: SearchItem[] = [];
    for (const g of orderedGroups) ordered.push(...(groupItems.get(g) ?? []));
    this.allSearchMatches = ordered;
    if (resetFilter) this.searchKindFilter = 'all';
    this.applySearchFilter();
  }

  private applySearchFilter(): void {
    this.searchMatches =
      this.searchKindFilter === 'all'
        ? this.allSearchMatches
        : this.allSearchMatches.filter((it) => it.kind === this.searchKindFilter);
    this.activeSearchIndex = this.searchMatches.length ? 0 : -1;
    this.renderSearchResults();
  }

  private renderSearchFilters(): string {
    const counts: Record<string, number> = {};
    for (const it of this.allSearchMatches) counts[it.kind] = (counts[it.kind] ?? 0) + 1;
    const defs: { key: SearchKindFilter; label: string; kinds: string[] }[] = [
      { key: 'all', label: 'Все', kinds: [] },
      { key: 'building', label: 'Дома', kinds: ['building'] },
      { key: 'street', label: 'Улицы', kinds: ['street'] },
      { key: 'metro', label: 'Метро', kinds: ['metro'] },
      { key: 'organization', label: 'Организации', kinds: ['organization'] },
    ];
    const visible = defs.filter((d) => {
      if (d.key === 'all') return true;
      const n = d.kinds.reduce((s, k) => s + (counts[k] ?? 0), 0);
      return n > 0 || this.searchKindFilter === d.key;
    });
    if (visible.length <= 1) return '';
    return `<div class="search-filters">${visible
      .map((d) => {
        const n = d.key === 'all' ? this.allSearchMatches.length : d.kinds.reduce((s, k) => s + (counts[k] ?? 0), 0);
        return `<button type="button" class="search-filter-chip ${this.searchKindFilter === d.key ? 'active' : ''}" data-kind-filter="${d.key}">${escapeHtml(d.label)} <span>${n}</span></button>`;
      })
      .join('')}</div>`;
  }

  private searchGroupLabel(kind: string): string {
    return SEARCH_GROUPS.find((g) => g.kinds.includes(kind))?.label ?? 'Прочее';
  }

  private renderSearchResults(): void {
    if (!this.searchMatches.length) {
      if (this.remoteLoading) {
        this.searchResults.innerHTML = `<div class="search-empty">Ищем по адресам Москвы…</div>`;
      } else {
        this.searchResults.innerHTML = `<div class="search-empty">Ничего не найдено. Уточните запрос или проверьте написание: «Тверская улица, 13», «Арбат, 1», «Больница», «Красная площадь».</div>`;
      }
      this.searchResults.hidden = false;
      return;
    }
    let html = this.renderSearchFilters();
    let lastGroup = '';
    this.searchMatches.forEach((item, i) => {
      const group = this.searchGroupLabel(item.kind);
      if (group !== lastGroup) {
        html += `<div class="search-group-label">${escapeHtml(group)}</div>`;
        lastGroup = group;
      }
      const badge = item.kind === 'metro' && item.color
        ? `<span class="place-dot kind-metro" style="background:${item.color}">M</span>`
        : `<span class="place-dot kind-${item.kind}">${KIND_ICON[item.kind] || '•'}</span>`;
      html += `<button class="search-item ${i === this.activeSearchIndex ? 'active' : ''}" data-search-index="${i}" role="option">
        ${badge}
        <span class="search-item-text"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></span>
        <span class="search-item-kind">${escapeHtml(item.kindLabel)}</span>
      </button>`;
    });
    if (this.remoteLoading) {
      html += `<div class="search-footer-note">Поиск адресов по Москве…</div>`;
    }
    this.searchResults.innerHTML = html;
    this.searchResults.hidden = false;
    this.searchResults.querySelectorAll<HTMLButtonElement>('.search-item').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => this.pickSearchResult(Number(btn.dataset.searchIndex)));
    });
    this.searchResults.querySelectorAll<HTMLButtonElement>('[data-kind-filter]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        this.searchKindFilter = btn.dataset.kindFilter as SearchKindFilter;
        this.applySearchFilter();
      });
    });
  }

  /** D8: история последних поисковых запросов. */
  private showSearchHistory(): void {
    if (!this.searchHistory.length) {
      this.hideSearchResults();
      return;
    }
    this.historyMode = true;
    this.searchMatches = [];
    this.activeSearchIndex = -1;
    this.searchResults.innerHTML =
      `<div class="search-group-label">История поиска</div>` +
      this.searchHistory
        .map((q, i) => `<button class="search-item search-history-item" data-history-index="${i}">
          <span class="place-dot kind-history">↺</span>
          <span class="search-item-text"><strong>${escapeHtml(q)}</strong><small>Нажмите, чтобы повторить запрос</small></span>
        </button>`)
        .join('') +
      `<div class="search-history-actions"><button class="ghost-btn small" data-clear-history="1">Очистить историю</button></div>`;
    this.searchResults.hidden = false;
    this.searchResults.querySelectorAll<HTMLButtonElement>('.search-history-item').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const q = this.searchHistory[Number(btn.dataset.historyIndex)];
        if (q == null) return;
        this.searchInput.value = q;
        this.searchInput.focus();
        this.updateSearch(q);
      });
    });
    this.searchResults.querySelector<HTMLButtonElement>('[data-clear-history]')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.searchHistory = [];
      this.saveSearchHistory();
      this.hideSearchResults();
    });
  }

  private recordSearchQuery(query: string): void {
    const q = query.trim();
    if (q.length < 3) return;
    this.searchHistory = [q, ...this.searchHistory.filter((h) => h.toLowerCase() !== q.toLowerCase())].slice(0, SEARCH_HISTORY_MAX);
    this.saveSearchHistory();
  }

  private loadSearchHistory(): string[] {
    try {
      const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string').slice(0, SEARCH_HISTORY_MAX) : [];
    } catch {
      return [];
    }
  }

  private saveSearchHistory(): void {
    try {
      localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(this.searchHistory));
    } catch {
      /* приватный режим — игнорируем */
    }
  }

  private onSearchKeyDown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (this.historyMode) return;
      if (!this.searchMatches.length) return;
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      this.activeSearchIndex = (this.activeSearchIndex + delta + this.searchMatches.length) % this.searchMatches.length;
      this.renderSearchResults();
      const active = this.searchResults.querySelector('.search-item.active');
      active?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!this.historyMode && this.activeSearchIndex >= 0) {
        this.pickSearchResult(this.activeSearchIndex);
      } else if (this.historyMode && this.searchHistory.length) {
        const q = this.searchHistory[0];
        this.searchInput.value = q;
        this.updateSearch(q);
      }
    } else if (e.key === 'Escape') {
      this.hideSearchResults();
      this.searchInput.blur();
    }
  }

  private pickSearchResult(index: number): void {
    const item = this.searchMatches[index];
    if (!item) return;
    this.recordSearchQuery(this.lastQuery || item.title);
    this.hideSearchResults();
    this.searchInput.value = item.title;
    this.searchInput.blur();
    this.actions.pickPlace(item);
  }

  /** D8: копирование адреса/названия объекта из карточки. */
  private async copyAddress(): Promise<void> {
    const item = appStore.getState().selected;
    if (!item) return;
    const text = item.title;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        copied = document.execCommand('copy');
        ta.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) appStore.getState().showToast(`Адрес скопирован: ${text}`, 'ok');
    else appStore.getState().showToast('Не удалось скопировать адрес (буфер обмена недоступен)', 'warn');
  }

  private bindLivingControls(): void {
    this.root.querySelectorAll<HTMLInputElement>('input[data-living]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.living as keyof LivingSettings;
        appStore.getState().setLiving({ [key]: input.checked } as Partial<LivingSettings>);
      });
    });
    const traffic = this.byId<HTMLInputElement>('living-traffic-density');
    traffic.addEventListener('input', () => appStore.getState().setLiving({ trafficDensity: Number(traffic.value) }));
    const ped = this.byId<HTMLInputElement>('living-ped-density');
    ped.addEventListener('input', () => appStore.getState().setLiving({ pedestrianDensity: Number(ped.value) }));
    this.byId('living-pause').addEventListener('click', () => {
      const paused = appStore.getState().living.simulationPaused;
      appStore.getState().setLiving({ simulationPaused: !paused });
    });
    this.byId('living-underground').addEventListener('click', () => {
      const ug = appStore.getState().living.metroUnderground;
      appStore.getState().setLiving({ metroUnderground: !ug });
    });
  }

  private syncLivingControls(living: LivingSettings): void {
    this.root.querySelectorAll<HTMLInputElement>('input[data-living]').forEach((input) => {
      const key = input.dataset.living as keyof LivingSettings;
      const value = living[key];
      if (typeof value === 'boolean') input.checked = value;
    });
    const traffic = this.root.querySelector<HTMLInputElement>('#living-traffic-density');
    const trafficOut = this.root.querySelector<HTMLOutputElement>('#living-traffic-density-value');
    if (traffic) traffic.value = String(living.trafficDensity);
    if (trafficOut) trafficOut.textContent = `${living.trafficDensity}%`;
    const ped = this.root.querySelector<HTMLInputElement>('#living-ped-density');
    const pedOut = this.root.querySelector<HTMLOutputElement>('#living-ped-density-value');
    if (ped) ped.value = String(living.pedestrianDensity);
    if (pedOut) pedOut.textContent = `${living.pedestrianDensity}%`;
    const pauseBtn = this.root.querySelector<HTMLButtonElement>('#living-pause');
    if (pauseBtn) {
      pauseBtn.textContent = living.simulationPaused ? 'Продолжить симуляцию' : 'Пауза симуляции';
      pauseBtn.classList.toggle('active', living.simulationPaused);
    }
    const ugBtn = this.root.querySelector<HTMLButtonElement>('#living-underground');
    if (ugBtn) {
      ugBtn.textContent = living.metroUnderground ? 'Подземный режим метро: вкл' : 'Подземный режим метро: выкл';
      ugBtn.classList.toggle('active', living.metroUnderground);
    }
  }

  // -------------------------------------------------------------------------
  // D4: маршруты, среда, избранное
  // -------------------------------------------------------------------------

  private routeMode: RouteMode = 'walk';

  private bindRouteControls(): void {
    const from = this.byId<HTMLInputElement>('route-from');
    const to = this.byId<HTMLInputElement>('route-to');
    this.bindRouteSuggest(from, this.byId('route-from-suggest'));
    this.bindRouteSuggest(to, this.byId('route-to-suggest'));
    this.root.querySelectorAll<HTMLButtonElement>('.route-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.routeMode = btn.dataset.routeMode as RouteMode;
        this.root.querySelectorAll<HTMLButtonElement>('.route-mode-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });
    const submit = () => {
      const a = from.value.trim();
      const b = to.value.trim();
      if (!a || !b) {
        appStore.getState().showToast('Укажите начальную и конечную точки маршрута', 'warn');
        return;
      }
      this.actions.buildRoute(a, b, this.routeMode);
    };
    this.byId('route-build').addEventListener('click', submit);
    from.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    to.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    this.byId('route-clear').addEventListener('click', () => {
      this.actions.clearRoute();
      this.showRouteResult(null);
    });
  }

  private bindRouteSuggest(input: HTMLInputElement, box: HTMLElement): void {
    let matches: SearchItem[] = [];
    const hide = () => {
      box.hidden = true;
      box.innerHTML = '';
      matches = [];
    };
    const render = () => {
      const q = input.value.trim();
      if (q.length < 2) {
        hide();
        return;
      }
      matches = this.actions.searchItems
        ? this.actions.searchItems(q, 6)
        : searchPlaces(this.allPlaces, q, 6);
      if (!matches.length) {
        box.innerHTML = `<div class="search-empty">Ничего не найдено</div>`;
        box.hidden = false;
        return;
      }
      box.innerHTML = matches
        .map(
          (item, i) =>
            `<button type="button" class="route-suggest-item" data-route-suggest="${i}"><span class="search-item-text"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></span><span class="search-item-kind">${escapeHtml(item.kindLabel)}</span></button>`,
        )
        .join('');
      box.hidden = false;
      box.querySelectorAll<HTMLButtonElement>('[data-route-suggest]').forEach((btn) => {
        btn.addEventListener('pointerdown', (e) => e.preventDefault());
        btn.addEventListener('click', () => {
          const item = matches[Number(btn.dataset.routeSuggest)];
          if (item) input.value = item.title;
          hide();
        });
      });
    };
    input.addEventListener('input', render);
    input.addEventListener('focus', render);
    input.addEventListener('blur', () => window.setTimeout(hide, 150));
  }

  /** D4: показать результат построения маршрута (вызывается из App). */
  showRouteResult(result: RouteResultView | null): void {
    const box = this.root.querySelector<HTMLElement>('#route-result');
    if (!box) return;
    if (!result) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    const head = `<div class="route-result-head"><span class="kind-chip ${result.ok ? 'kind-route-ok' : 'kind-route-fail'}">${result.ok ? 'Маршрут' : result.mode === 'surface' ? 'Недоступно' : 'Не построен'}</span><strong>${escapeHtml(result.title)}</strong></div>`;
    const summary = result.ok
      ? `<div class="route-summary"><span><b>${(result.distanceM / 1000).toFixed(2)} км</b></span><span><b>≈ ${Math.round(result.durationMin)} мин</b></span></div><div class="route-endpoints mono">${escapeHtml(result.fromLabel)} → ${escapeHtml(result.toLabel)}</div>`
      : '';
    const steps = result.steps.length
      ? `<ol class="route-steps">${result.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
      : '';
    const warnings = result.warnings.length
      ? `<div class="note warn route-warnings">${result.warnings.map((w) => escapeHtml(w)).join('<br>')}</div>`
      : '';
    box.innerHTML = `${head}${summary}${steps}${warnings}`;
  }

  private bindEnvironmentControls(): void {
    const timeSlider = this.byId<HTMLInputElement>('env-time-slider');
    timeSlider.addEventListener('input', () => appStore.getState().setTimeHour(Number(timeSlider.value)));
    const auto = this.byId<HTMLInputElement>('env-time-auto');
    auto.addEventListener('change', () => appStore.getState().setTimeAuto(auto.checked));
    const speed = this.byId<HTMLInputElement>('env-time-speed');
    speed.addEventListener('input', () => appStore.getState().setTimeSpeed(Number(speed.value)));
    this.root.querySelectorAll<HTMLButtonElement>('.env-weather-btn').forEach((btn) => {
      btn.addEventListener('click', () => appStore.getState().setWeather(btn.dataset.weather as WeatherKind));
    });
    this.root.querySelectorAll<HTMLButtonElement>('.env-season-btn').forEach((btn) => {
      btn.addEventListener('click', () => appStore.getState().setSeason(btn.dataset.season as Season));
    });
    const epochSelect = this.byId<HTMLSelectElement>('env-epoch-select');
    epochSelect.addEventListener('change', () => appStore.getState().setEpoch(epochSelect.value));
  }

  // -------------------------------------------------------------------------
  // D5: панель «Районы», выбор района и диагностика зданий
  // -------------------------------------------------------------------------

  private bindDistrictControls(): void {
    const btn = this.byId<HTMLButtonElement>('districts-btn');
    btn.addEventListener('click', () => this.toggleDistrictsPanel());
    this.byId('districts-close').addEventListener('click', () => this.toggleDistrictsPanel(false));
    this.byId('district-banner-clear').addEventListener('click', () => {
      this.actions.selectDistrict(null);
    });
    this.byId('districts-selected-clear').addEventListener('click', () => {
      this.actions.selectDistrict(null);
    });
    const search = this.byId<HTMLInputElement>('district-search');
    search.addEventListener('input', () => {
      this.districtSearch = search.value;
      this.renderDistrictsList();
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = this.root.querySelector<HTMLButtonElement>('#districts-list .district-row');
        if (first?.dataset.district) this.actions.selectDistrict(first.dataset.district);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleDistrictsPanel(false);
      }
    });
  }

  private toggleDistrictsPanel(force?: boolean): void {
    const panel = this.byId('districts-panel');
    const btn = this.byId<HTMLButtonElement>('districts-btn');
    const open = force ?? panel.hidden;
    panel.hidden = !open;
    btn.classList.toggle('active', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    this.root.classList.toggle('districts-open', open);
    if (open) {
      this.renderDistrictsList();
      const search = this.byId<HTMLInputElement>('district-search');
      window.setTimeout(() => search.focus(), 0);
    }
  }

  isDistrictsPanelOpen(): boolean {
    const panel = this.root.querySelector<HTMLElement>('#districts-panel');
    return !!panel && !panel.hidden;
  }

  closeDistrictsPanel(): boolean {
    if (!this.isDistrictsPanelOpen()) return false;
    this.toggleDistrictsPanel(false);
    return true;
  }

  private renderDistrictsList(): void {
    const list = this.root.querySelector<HTMLElement>('#districts-list');
    if (!list) return;
    const q = normalizeDistrictQuery(this.districtSearch);
    const totalAll = this.districtGroups.reduce((s, g) => s + g.entries.length, 0);
    let shown = 0;
    let html = '';
    for (const g of this.districtGroups) {
      const okrugMatch = q.length > 0 && (normalizeDistrictQuery(g.code).includes(q) || normalizeDistrictQuery(g.name).includes(q));
      const entries = q && !okrugMatch ? g.entries.filter((e) => e.query.includes(q)) : g.entries;
      if (!entries.length) continue;
      shown += entries.length;
      html += `<section class="district-group" data-okrug="${escapeHtml(g.code)}">
        <div class="district-group-head"><span>${escapeHtml(g.code)} · ${escapeHtml(g.name)}</span><span class="mono">${entries.length}</span></div>`;
      for (const e of entries) {
        const active = this.selectedDistrict === e.district.n ? ' active' : '';
        const area = e.district.a.toFixed(e.district.a < 10 ? 2 : 1);
        html += `<button type="button" class="district-row${active}" data-district="${escapeHtml(e.district.n)}" title="${escapeHtml(e.district.n)} · ${escapeHtml(g.code)} · ${area} км²">
          <span class="district-row-name">${escapeHtml(e.district.n)}</span>
          <span class="district-row-area mono">${area} км²</span>
        </button>`;
      }
      html += `</section>`;
    }
    if (!shown) {
      html = `<p class="panel-note">Район не найден. Попробуйте часть названия, например «Арбат», «Сокол» или «Митино».</p>`;
    }
    list.innerHTML = html;
    const count = this.root.querySelector<HTMLElement>('#districts-count');
    if (count) count.textContent = `${shown} из ${totalAll}`;
    list.querySelectorAll<HTMLButtonElement>('.district-row').forEach((row) => {
      row.addEventListener('click', () => {
        const name = row.dataset.district;
        if (name) this.actions.selectDistrict(name);
      });
    });
  }

  /** D5: показать/скрыть баннер выбранного района и подсветить строку в панели. */
  showDistrictInfo(name: string | null, meta?: { okrug?: string; areaKm2?: number; spanM?: number }): void {
    this.selectedDistrict = name;
    const banner = this.root.querySelector<HTMLElement>('#district-banner');
    const nameEl = this.root.querySelector<HTMLElement>('#district-banner-name');
    const metaEl = this.root.querySelector<HTMLElement>('#district-banner-meta');
    const selected = this.root.querySelector<HTMLElement>('#districts-selected');
    const selectedName = this.root.querySelector<HTMLElement>('#districts-selected-name');
    const selectedMeta = this.root.querySelector<HTMLElement>('#districts-selected-meta');
    const parts: string[] = [];
    if (meta?.okrug) parts.push(meta.okrug);
    if (meta?.areaKm2 != null) parts.push(`${meta.areaKm2.toFixed(meta.areaKm2 < 10 ? 2 : 1)} км²`);
    if (meta?.spanM != null) parts.push(`≈ ${Math.round(meta.spanM)} м по габаритам`);
    const metaText = parts.join(' · ');
    if (banner && nameEl && metaEl) {
      if (name) {
        nameEl.textContent = name;
        metaEl.textContent = metaText;
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    }
    if (selected && selectedName && selectedMeta) {
      if (name) {
        selectedName.textContent = name;
        selectedMeta.textContent = metaText;
        selected.hidden = false;
      } else {
        selected.hidden = true;
      }
    }
    this.renderDistrictsList();
  }

  /** D5: краткая живая статистика зданий по загруженным тайлам. */
  setBuildingDiagnostics(text: string): void {
    const el = this.root.querySelector<HTMLElement>('#diag-buildings');
    if (el) el.textContent = text;
  }

  /** D6: статистика покрытия городской инфраструктуры (улицы, POI, входы, трамваи). */
  setCoverageDiagnostics(text: string): void {
    const el = this.root.querySelector<HTMLElement>('#diag-coverage');
    if (el) el.textContent = text;
  }

  /** D5: результат аудита зданий в панели диагностики. */
  showBuildingAudit(report: {
    tiles: number;
    buildings: number;
    parts: number;
    invalidContours: number;
    duplicateCandidates: number;
    suspiciousOverlaps: number;
    outOfContour: number;
    outOfContourChecked: number;
    defaultHeight: number;
    maxHeight: number;
    samples: { kind: string; tileKey: string; buildingIndex: number; fid: number; detail: string }[];
  }): void {
    const el = this.root.querySelector<HTMLElement>('#diag-audit');
    const status = this.root.querySelector<HTMLElement>('#diag-audit-status');
    const samplesEl = this.root.querySelector<HTMLElement>('#diag-audit-samples');
    if (el) {
      el.textContent = `${report.duplicateCandidates} · ${report.invalidContours} · ${report.suspiciousOverlaps} · ${report.outOfContour}`;
    }
    if (status) {
      status.textContent = `Тайлов: ${report.tiles}, зданий: ${report.buildings} (частей ${report.parts}), проверено треугольников: ${report.outOfContourChecked}`;
    }
    if (samplesEl) {
      if (!report.samples.length) {
        samplesEl.innerHTML = `<p class="panel-note">Подозрительных случаев не найдено.</p>`;
      } else {
        const labels: Record<string, string> = {
          duplicate: 'дубликат',
          'invalid-contour': 'контур',
          overlap: 'пересечение',
          'out-of-contour': 'вне контура',
          height: 'высота',
        };
        samplesEl.innerHTML = report.samples
          .map(
            (s) =>
              `<div class="audit-sample"><span class="kind-chip kind-${s.kind === 'duplicate' || s.kind === 'overlap' ? 'route-fail' : 'building'}">${escapeHtml(labels[s.kind] ?? s.kind)}</span><span class="mono">${escapeHtml(s.tileKey)} #${s.buildingIndex}${s.fid >= 0 ? ` · fid ${s.fid}` : ''}</span><small>${escapeHtml(s.detail)}</small></div>`,
          )
          .join('');
      }
    }
  }

  private renderEpochInfo(key: string): void {
    const el = this.root.querySelector<HTMLElement>('#env-epoch-info');
    if (!el) return;
    const epochs = this.worldData?.epochs;
    if (!epochs) {
      el.innerHTML = '<p class="panel-note">Данные эпох не загружены.</p>';
      return;
    }
    const landmarkNames = this.worldData!.catalog.landmarks.map((l) => l.name);
    const metroLines = this.worldData!.metro.lines.map((line) => ({
      ref: line.ref,
      stationNames: line.stations.map(([n]) => n),
    }));
    const uniqueStations = new Set<string>();
    for (const line of metroLines) {
      for (const n of line.stationNames) uniqueStations.add(n.trim().toLowerCase().replace(/ё/g, 'е'));
    }
    const cmp = epochComparison(epochs, key, landmarkNames, metroLines, uniqueStations.size);
    const changes = cmp.changes.length
      ? `<ul class="plain-list">${cmp.changes.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>`
      : '';
    const hidden = cmp.hiddenLandmarks.length
      ? `<p class="panel-note">Не показываются в эту эпоху: ${escapeHtml(cmp.hiddenLandmarks.join(', '))}.</p>`
      : '';
    el.innerHTML = `
      <div class="diag-card">
        <div class="diag-row"><span>${escapeHtml(cmp.label)} · ${escapeHtml(cmp.period)}</span><strong class="mono">${cmp.year != null ? `${cmp.year} г.` : 'современность'}</strong></div>
        <div class="diag-row"><span>Ориентиры каталога</span><span class="mono">${cmp.landmarksPresent} из ${cmp.landmarksTotal}</span></div>
        <div class="diag-row"><span>Станции метро</span><span class="mono">${cmp.metroStationsOpen} из ${cmp.metroStationsTotal}</span></div>
        <div class="diag-row"><span>Линии метро</span><span class="mono">${cmp.metroLinesOpen} из ${cmp.metroLinesTotal}</span></div>
      </div>
      ${cmp.desc ? `<p class="panel-note">${escapeHtml(cmp.desc)}</p>` : ''}
      ${changes}${hidden}`;
  }

  private renderFavorites(favorites: SearchItem[]): void {
    const list = this.root.querySelector<HTMLElement>('#favorites-list');
    if (!list) return;
    if (!favorites.length) {
      list.innerHTML = `<p class="panel-note">Пока пусто. Откройте карточку объекта и нажмите «В избранное».</p>`;
      return;
    }
    list.innerHTML = favorites
      .map(
        (item) => `
        <div class="fav-row">
          <button class="place-row fav-main" data-fav-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title)}">
            <span class="place-dot kind-${item.kind}">${KIND_ICON[item.kind] || '•'}</span>
            <span class="place-text"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></span>
          </button>
          <button class="icon-btn small fav-remove" data-fav-remove="${escapeHtml(item.id)}" title="Убрать из избранного" aria-label="Убрать из избранного">×</button>
        </div>`,
      )
      .join('');
    list.querySelectorAll<HTMLButtonElement>('[data-fav-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = appStore.getState().favorites.find((f) => f.id === btn.dataset.favId);
        if (item) this.actions.pickPlace(item);
      });
    });
    list.querySelectorAll<HTMLButtonElement>('[data-fav-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.favRemove;
        if (id) appStore.getState().removeFavorite(id);
      });
    });
  }

  private updateFavButton(item: SearchItem, favorites: SearchItem[]): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#info-fav');
    if (!btn) return;
    const fav = favorites.some((f) => f.id === item.id);
    btn.textContent = fav ? '★ В избранном' : '☆ В избранное';
    btn.classList.toggle('active', fav);
    btn.title = fav ? 'Убрать из избранного' : 'Добавить в избранное';
  }

  private hideSearchResults(): void {
    this.searchResults.hidden = true;
    this.searchResults.innerHTML = '';
    this.searchMatches = [];
    this.allSearchMatches = [];
    this.searchKindFilter = 'all';
    this.activeSearchIndex = -1;
    this.remoteMatches = [];
    this.remoteLoading = false;
    this.historyMode = false;
  }

  // -------------------------------------------------------------------------
  // Синхронизация с состоянием
  // -------------------------------------------------------------------------

  /** Применяет состояние к DOM. prev = null — полная первичная синхронизация. */
  private applyState(state: AppState, prev: AppState | null): void {
    const changed = <K extends keyof AppState>(key: K): boolean => prev === null || state[key] !== prev[key];

    if (changed('quality')) {
      const select = this.byId<HTMLSelectElement>('quality-select');
      if (select.value !== state.quality) select.value = state.quality;
    }
    if (changed('timeOfDay')) {
      this.root.querySelectorAll<HTMLButtonElement>('.tod-btn').forEach((btn) => {
        const active = btn.dataset.tod === state.timeOfDay;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    if (changed('timeHour')) {
      const slider = this.byId<HTMLInputElement>('env-time-slider');
      slider.value = String(state.timeHour);
      this.byId('env-time-value').textContent = formatHour(state.timeHour);
    }
    if (changed('timeAuto')) {
      this.byId<HTMLInputElement>('env-time-auto').checked = state.timeAuto;
    }
    if (changed('timeSpeed')) {
      const speed = this.byId<HTMLInputElement>('env-time-speed');
      speed.value = String(state.timeSpeed);
      this.byId('env-time-speed-value').textContent = `${state.timeSpeed} мин/с`;
    }
    if (changed('weather')) {
      this.root.querySelectorAll<HTMLButtonElement>('.env-weather-btn').forEach((btn) => {
        const active = btn.dataset.weather === state.weather;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    if (changed('season')) {
      this.root.querySelectorAll<HTMLButtonElement>('.env-season-btn').forEach((btn) => {
        const active = btn.dataset.season === state.season;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    if (changed('epoch')) {
      const select = this.byId<HTMLSelectElement>('env-epoch-select');
      if (select.value !== state.epoch) select.value = state.epoch;
      this.renderEpochInfo(state.epoch);
    }
    if (changed('living')) {
      this.syncLivingControls(state.living);
    }
    if (changed('layers')) {
      this.root.querySelectorAll<HTMLInputElement>('input[data-layer]').forEach((input) => {
        const key = input.dataset.layer as LayerKey;
        input.checked = state.layers[key];
      });
    }
    if (changed('panelTab')) {
      this.root.querySelectorAll<HTMLButtonElement>('.sidebar-tabs .tab').forEach((tab) => {
        tab.classList.toggle('active', tab.dataset.tab === state.panelTab);
      });
      this.root.querySelectorAll<HTMLElement>('[data-panel]').forEach((section) => {
        section.hidden = section.dataset.panel !== state.panelTab;
      });
    }
    if (changed('sidebarOpen')) {
      this.sidebar.classList.toggle('collapsed', !state.sidebarOpen);
      this.sidebarOpenBtn.hidden = state.sidebarOpen;
    }
    if (changed('helpOpen')) {
      this.helpModal.hidden = !state.helpOpen;
    }
    if (changed('cameraMode')) {
      this.modebar.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === state.cameraMode);
      });
      this.flightHud.hidden = state.cameraMode !== 'free';
    }
    if (changed('flySpeed')) {
      this.speedSlider.value = String(state.flySpeed);
      this.speedValue.textContent = `${state.flySpeed} м/с`;
    }
    if (changed('exploreStation')) {
      const hud = this.byId('station-hud');
      hud.hidden = !state.exploreStation;
      if (state.exploreStation) {
        this.byId('station-hud-name').textContent = state.exploreStation;
      }
    }
    if (changed('selected')) {
      this.renderInfoCard(state.selected);
    }
    if (changed('favorites')) {
      this.renderFavorites(state.favorites);
      if (state.selected) this.updateFavButton(state.selected, state.favorites);
    }
    if (changed('activeTour')) {
      this.renderTourHud(state.activeTour);
    }
    if (state.toast && state.toast.id !== prev?.toast?.id) {
      this.showToast(state.toast.text, state.toast.kind, state.toast.id);
    }
  }

  private renderInfoCard(item: SearchItem | null): void {
    if (!item) {
      this.infoCard.hidden = true;
      return;
    }
    this.infoCard.hidden = false;
    const kindEl = this.byId('info-kind');
    kindEl.textContent = item.kindLabel;
    kindEl.className = `kind-chip ${kindChipClass(item.kind)}`;
    this.byId('info-title').textContent = item.title;
    this.byId('info-subtitle').textContent = item.subtitle;
    this.byId('info-desc').textContent = item.description || '';
    this.byId('info-desc').hidden = !item.description;
    const factsEl = this.byId('info-facts');
    factsEl.innerHTML = item.facts.map(([k, v]) => `<div class="fact-row"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
    const warnEl = this.byId('info-warn');
    warnEl.hidden = !item.warn;
    warnEl.textContent = item.warn || '';
    const sourceEl = this.byId('info-source');
    sourceEl.hidden = !item.source;
    sourceEl.textContent = item.source ? `Источник: ${item.source}` : '';
    this.byId('info-coords').textContent = formatCoords(item.lat, item.lon);
    // D7.1–D7.4: кнопка «Исследовать станцию» — для любой станции метро (эталонной или универсальной)
    const exploreBtn = this.byId<HTMLButtonElement>('info-explore');
    const isMetro = item.kind === 'metro';
    exploreBtn.hidden = !isMetro;
    this.updateFavButton(item, appStore.getState().favorites);
  }

  private renderTourHud(tour: AppState['activeTour']): void {
    if (!tour) {
      this.tourHud.hidden = true;
      return;
    }
    this.tourHud.hidden = false;
    this.byId('tour-name').textContent = tour.name;
    this.byId('tour-progress').textContent = `${tour.index + 1} / ${tour.steps.length}`;
    this.byId('tour-step-name').textContent = tour.steps[tour.index]?.name ?? '';
    const prevBtn = this.byId<HTMLButtonElement>('tour-prev');
    prevBtn.disabled = tour.index <= 0;
    const nextBtn = this.byId<HTMLButtonElement>('tour-next');
    nextBtn.textContent = tour.index >= tour.steps.length - 1 ? 'Завершить тур ✓' : 'Далее →';
  }

  private showToast(text: string, kind: 'info' | 'ok' | 'warn', id: number): void {
    this.toastEl.hidden = false;
    this.toastEl.textContent = text;
    this.toastEl.className = `toast show toast-${kind}`;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
      appStore.getState().clearToast(id);
    }, 3800);
  }

  // -------------------------------------------------------------------------
  // Публичные методы для App
  // -------------------------------------------------------------------------

  setBootStatus(status: string, progress: number): void {
    this.bootStatus.textContent = status;
    this.bootProgress.style.width = `${Math.max(0, Math.min(100, progress))}%`;
  }

  finishBoot(): void {
    this.bootOverlay.classList.add('done');
    window.setTimeout(() => {
      this.bootOverlay.hidden = true;
    }, 600);
  }

  showBootError(message: string): void {
    this.bootOverlay.classList.add('error');
    this.bootOverlay.classList.remove('done');
    this.bootOverlay.hidden = false;
    this.bootStatus.textContent = message;
    this.bootProgress.style.width = '100%';
    this.bootProgress.style.background = '#ff7b7b';
  }

  setFps(fps: number): void {
    this.fpsValue.textContent = fps > 0 ? String(Math.round(fps)) : '—';
  }

  setStatusCamera(text: string): void {
    this.statusCamera.textContent = text;
  }

  setFlightState(state: FreeFlyState): void {
    if (!state.active) {
      this.lockHint.textContent = 'клик по карте — захват мыши';
      this.lockHint.classList.remove('locked');
      return;
    }
    if (state.locked) {
      this.lockHint.textContent = 'мышь захвачена · Esc — отпустить';
      this.lockHint.classList.add('locked');
    } else {
      this.lockHint.textContent = 'клик по карте — захват мыши · перетаскивание — обзор';
      this.lockHint.classList.remove('locked');
    }
  }

  setSyncReadout(text: string, ok: boolean): void {
    this.syncReadout.textContent = text;
    const neutral = text === '—' || text === 'за камерой';
    this.syncReadout.classList.toggle('ok', ok && !neutral);
    this.syncReadout.classList.toggle('bad', !ok && !neutral);
  }

  setDiagnostics(camera: string, render: string): void {
    const camEl = this.root.querySelector<HTMLElement>('#diag-camera');
    const renderEl = this.root.querySelector<HTMLElement>('#diag-render');
    if (camEl) camEl.textContent = camera;
    if (renderEl) renderEl.textContent = render;
  }

  setCityDiagnostics(tilesLine: string, loadingLine: string): void {
    const tilesEl = this.root.querySelector<HTMLElement>('#diag-city');
    const loadingEl = this.root.querySelector<HTMLElement>('#diag-city-queue');
    if (tilesEl) tilesEl.textContent = tilesLine;
    if (loadingEl) loadingEl.textContent = loadingLine;
  }

  setLivingDiagnostics(text: string): void {
    const el = this.root.querySelector<HTMLElement>('#diag-living');
    if (el) el.textContent = text;
  }

  setEnvDiagnostics(text: string): void {
    const el = this.root.querySelector<HTMLElement>('#diag-env');
    if (el) el.textContent = text;
  }

  focusSearch(): void {
    this.searchInput.focus();
  }

  dispose(): void {
    this.unsubscribe?.();
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
    if (this.pointerLockHandler) document.removeEventListener('pointerlockchange', this.pointerLockHandler);
    window.clearTimeout(this.toastTimer);
    this.root.innerHTML = '';
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
