/**
 * D8: городской геокодер адресов Москвы.
 *
 * Покрывает поиск по адресам всей Москвы (не только загруженных тайлов) через
 * внешний геокодер OpenStreetMap (Nominatim) с локальным кэшем, чтобы повторные
 * запросы не ходили в сеть, и с честной пометкой источника. Локальные результаты
 * по загруженным тайлам продолжают давать CityLayer.getDynamicSearchItems() и
 * справочный индекс — см. App.searchItems.
 *
 * Результат приводится к SearchItem, который умеет открывать карточка/перелёт.
 */
import type { SearchItem } from './search';

/** Условный bounding box Москвы для смещения результатов (viewbox Nominatim). */
export const MOSCOW_BBOX = {
  minLon: 37.2,
  minLat: 55.38,
  maxLon: 37.92,
  maxLat: 55.98,
} as const;

/** Версия формата кэша на диске (localStorage), при изменении — сброс. */
const CACHE_VERSION = 1;
const CACHE_KEY = 'moscow3d.geocoder.v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней

export interface RawNominatim {
  place_id: number;
  osm_type: string;
  osm_id: number;
  lat: string;
  lon: string;
  category: string;
  type: string;
  place_rank: number;
  addresstype: string;
  name: string;
  display_name: string;
  boundingbox: [string, string, string, string];
  address?: Record<string, string>;
  extratags?: Record<string, string>;
}

export type GeocodeKind = 'building' | 'street' | 'organization' | 'landmark' | 'district';

function pickFirst(...values: (string | undefined)[]): string | undefined {
  for (const v of values) if (v && v.trim()) return v.trim();
  return undefined;
}

/**
 * Типы highway, которые действительно являются улицами/проездами/тротуарами.
 * Остановки (bus_stop), платформы и съезды сюда не входят — их не считаем улицами.
 */
const ROAD_HIGHWAY_TYPES = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
  'service', 'living_street', 'pedestrian', 'track', 'road', 'motorway_link', 'trunk_link',
  'primary_link', 'secondary_link', 'tertiary_link', 'cycleway', 'footway', 'path', 'steps',
]);

/** Неинформативные для адресного поиска объекты Nominatim (остановки, линии метро). */
function isNoiseResult(raw: RawNominatim): boolean {
  if (raw.category === 'highway' && !ROAD_HIGHWAY_TYPES.has(raw.type)) return true;
  if (raw.category === 'railway' && (raw.type === 'subway' || raw.type === 'tram' || raw.type === 'rail')) return true;
  return false;
}

/** Выделяет корпус/строение из house_number («37 к2» → «к2», «12 с1А» → «с1А»). */
export function corpusFromHouseNumber(houseNumber: string): string | null {
  const m = houseNumber.match(/\s((?:к|с|стр|корп|соор)\S*[\s\S]*)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Чистое преобразование одного ответа Nominatim в SearchItem. Вынесено отдельно,
 * чтобы покрывать маппинг юнит-тестами без сети.
 */
export function nominatimRawToSearchItem(raw: RawNominatim): SearchItem | null {
  if (isNoiseResult(raw)) return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const addr = raw.address ?? {};
  const street = pickFirst(addr.road, addr.pedestrian, addr.footway, addr.path, addr.street);
  const houseNumber = pickFirst(addr.house_number, addr.housenumber);
  // Nominatim кладёт в address.house название здания (не корпус), а корпус — внутрь house_number («37 к2», «12 с1А»).
  const buildingName = pickFirst(raw.name, addr.house, addr.housename);
  const suburb = pickFirst(addr.suburb, addr.neighbourhood, addr.hamlet);
  const okrug = pickFirst(addr.borough, addr.city_district, addr.county);
  const city = pickFirst(addr.city, addr.town, addr.village, addr.county_district);

  const hasHouse = Boolean(houseNumber);
  const isStreet = ROAD_HIGHWAY_TYPES.has(raw.type) && !hasHouse;
  const isOrg = new Set([
    'amenity', 'shop', 'office', 'tourism', 'leisure', 'craft', 'healthcare', 'cuisine',
  ]).has(raw.category);

  let kind: GeocodeKind;
  let kindLabel: string;
  if (isStreet && !hasHouse) {
    kind = 'street';
    kindLabel = 'Улица';
  } else if (isOrg && raw.name && raw.name.trim()) {
    kind = 'organization';
    kindLabel = 'Организация';
  } else if (hasHouse) {
    kind = 'building';
    kindLabel = 'Здание / адрес';
  } else if (raw.category === 'place') {
    kind = 'district';
    kindLabel = 'Место / район';
  } else {
    kind = 'landmark';
    kindLabel = 'Место';
  }

  // Полный адрес: улица + номер (корпус/строение уже внутри house_number, напр. «37 к2»).
  const fullAddress = [street, houseNumber].filter(Boolean).join(', ');
  const title =
    kind === 'organization'
      ? pickFirst(raw.name, fullAddress, street) || raw.display_name
      : fullAddress || pickFirst(street, raw.name) || raw.display_name;
  const subParts: string[] = [];
  if (kind === 'building' && buildingName && buildingName !== title) subParts.push(buildingName);
  if (kind === 'organization' && fullAddress) subParts.push(fullAddress);
  if (suburb) subParts.push(suburb);
  if (okrug) subParts.push(okrug);
  const subtitle = subParts.length ? `${kindLabel} · ${subParts.join(' · ')}` : kindLabel;

  const corpus = houseNumber ? corpusFromHouseNumber(houseNumber) : null;
  const facts: [string, string][] = [];
  if (fullAddress) facts.push(['Адрес', fullAddress]);
  if (kind === 'building' && buildingName) facts.push(['Название здания', buildingName]);
  if (suburb) facts.push(['Район', suburb]);
  if (okrug) facts.push(['Округ', okrug]);
  if (city) facts.push(['Город', city]);
  if (corpus) facts.push(['Корпус / строение', corpus]);
  if (isOrg) facts.push(['Назначение', `${raw.category}/${raw.type}`]);
  if (isStreet) facts.push(['Тип', raw.type]);
  if (raw.extratags?.website) facts.push(['Сайт', raw.extratags.website]);
  facts.push(['Координаты', `${lat.toFixed(5)}, ${lon.toFixed(5)}`]);
  const rankNote = raw.place_rank >= 24 ? 'точный адрес' : 'частный/обобщённый объект';
  facts.push(['Точность', `${rankNote} · рейтинг геокодера ${raw.place_rank}`]);

  const range = kind === 'street' ? 1500 : kind === 'district' || kind === 'landmark' ? 1100 : 360;
  const desc =
    kind === 'street'
      ? `Улица «${title}». Найден по данным OpenStreetMap (геокодер Nominatim).`
      : kind === 'organization' && hasHouse
        ? `Организация «${title}» по адресу «${fullAddress}». Найдена по данным OpenStreetMap (геокодер Nominatim).`
        : hasHouse
          ? `Адрес «${fullAddress}». Геометрия здания показывается из тайлов OpenMapTiles при подлёте.`
          : `Объект «${title}» найден по данным OpenStreetMap (геокодер Nominatim).`;

  return {
    id: `addr:${kind}:${raw.osm_type}:${raw.osm_id}`,
    title,
    subtitle,
    kind,
    kindLabel,
    lat,
    lon,
    altitude: 0,
    range,
    pitchDeg: -30,
    description: desc,
    facts,
    warn: hasHouse
      ? 'Адрес получен через внешний геокодер OpenStreetMap (Nominatim) и соответствует данным OSM; контур здания — из тайлов OpenMapTiles (подгружается при подлёте).'
      : 'Адрес получен через внешний геокодер OpenStreetMap (Nominatim); точность зависит от данных OSM.',
    source: '© OpenStreetMap contributors (ODbL 1.0), геокодер Nominatim.',
    aliases: [street ?? '', houseNumber ?? '', buildingName ?? '', suburb ?? '', okrug ?? '', raw.type, raw.category],
  };
}

/** Нормализация запроса адреса под ключ кэша. */
export function normalizeGeocodeQuery(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[(),;]/g, ' ')
    .replace(/г\.\s?москв[ауе]/g, '')
    .replace(/москва/g, '')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface CacheFile {
  version: number;
  entries: Record<string, { ts: number; raw: RawNominatim[] }>;
}

function readCacheFile(): CacheFile {
  if (typeof localStorage === 'undefined') return { version: CACHE_VERSION, entries: {} };
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { version: CACHE_VERSION, entries: {} };
    const parsed = JSON.parse(raw) as CacheFile;
    if (!parsed || parsed.version !== CACHE_VERSION) return { version: CACHE_VERSION, entries: {} };
    return parsed;
  } catch {
    return { version: CACHE_VERSION, entries: {} };
  }
}

function writeCacheFile(file: CacheFile): void {
  if (typeof localStorage === 'undefined') return;
  try {
    // Обрезаем очень старые записи, чтобы не разрастаться.
    const now = Date.now();
    const entries: Record<string, { ts: number; raw: RawNominatim[] }> = {};
    for (const [k, e] of Object.entries(file.entries)) {
      if (now - e.ts <= CACHE_TTL_MS) entries[k] = e;
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify({ version: CACHE_VERSION, entries }));
  } catch {
    /* переполнение/приватный режим — просто не сохраняем */
  }
}

function buildGeocodeUrl(query: string, limit: number): string {
  const q = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    limit: String(Math.min(15, Math.max(10, limit * 2))),
    addressdetails: '1',
    extratags: '1',
    'accept-language': 'ru',
    bounded: '1',
    viewbox: `${MOSCOW_BBOX.minLon},${MOSCOW_BBOX.minLat},${MOSCOW_BBOX.maxLon},${MOSCOW_BBOX.maxLat}`,
  });
  return `https://nominatim.openstreetmap.org/search?${q.toString()}`;
}

export class AddressGeocoder {
  private readonly mem = new Map<string, RawNominatim[]>();
  private searchSeq = 0;

  /** Преобразование сырых результатов в SearchItem с дедупликацией одинаковых улиц/объектов. */
  private mapResults(raw: RawNominatim[], limit: number): SearchItem[] {
    const out: SearchItem[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const item = nominatimRawToSearchItem(r);
      if (!item) continue;
      const key = `${item.kind}|${item.title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Проверка, есть ли запрос в кэше (без сети). */
  peek(query: string): SearchItem[] | null {
    const raw = this.lookupCached(query);
    if (!raw) return null;
    return this.mapResults(raw, 8);
  }

  private lookupCached(query: string): RawNominatim[] | null {
    const key = normalizeGeocodeQuery(query);
    if (!key) return null;
    if (this.mem.has(key)) return this.mem.get(key) ?? null;
    const file = readCacheFile();
    const entry = file.entries[key];
    if (entry && Date.now() - entry.ts <= CACHE_TTL_MS) {
      this.mem.set(key, entry.raw);
      return entry.raw;
    }
    return null;
  }

  private storeCache(query: string, raw: RawNominatim[]): void {
    const key = normalizeGeocodeQuery(query);
    if (!key) return;
    this.mem.set(key, raw);
    const file = readCacheFile();
    file.entries[key] = { ts: Date.now(), raw };
    writeCacheFile(file);
  }

  /**
   * Асинхронный поиск адреса. Гарантированно не вешает UI:
   * берем из кэша сразу, сетевой запрос ограничен одним и отменяется при повторном вводе
   * (jонный токен), каждый результат — SearchItem.
   */
  async search(query: string, limit = 6, fetcher: typeof fetch = fetch): Promise<SearchItem[]> {
    const cached = this.lookupCached(query);
    if (cached) return this.mapResults(cached, limit);
    const q = normalizeGeocodeQuery(query);
    if (!q) return [];
    const token = ++this.searchSeq;
    const controller = new AbortController();
    try {
      const res = await fetcher(buildGeocodeUrl(q, limit), {
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'accept-language': 'ru',
          ...(typeof location !== 'undefined' ? { referer: location.origin } : {}),
        },
      });
      if (token !== this.searchSeq) return [];
      if (!res.ok) return [];
      const json = (await res.json()) as RawNominatim[];
      this.storeCache(query, json);
      return this.mapResults(json, limit);
    } catch (err) {
      if (token !== this.searchSeq) return [];
      return [];
    }
  }

  /** Убрать возможность накапливать токены (после сброса интерфейса). */
  resetInFlight(): void {
    this.searchSeq++;
  }
}