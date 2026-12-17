/**
 * D6: обогащение данных из OSM API (`api.openstreetmap.org/api/0.6/map`) для того,
 * чего нет в тайлах OpenMapTiles:
 *  - входы в здания (`entrance=main/staircase/home/yes/...`) — реальные координаты OSM;
 *  - трамвайные маршруты (`relation route=tram`, номер и геометрия участков);
 *  - трамвайные остановки (`railway=tram_stop`) — для полноты (MVT tram_stop уже есть).
 *
 * Запросы идут небольшими ячейками (~0.9 × 0.75 км) вокруг центра обзора, с кэшем в IndexedDB,
 * троттлингом (не чаще одного запроса в 2.5 с) и мягкой деградацией: если OSM API недоступен,
 * приложение продолжает работать без этих данных и честно показывает это в диагностике.
 */

export interface OsmEntrance {
  id: number;
  lat: number;
  lon: number;
  /** Значение тега entrance: main, staircase, home, yes, ... */
  type: string;
  name?: string;
  housenumber?: string;
  street?: string;
}

export interface OsmTramRoute {
  ref: string;
  name: string;
  /** Участки линии (каждый — массив [lat, lon]); из member-ways отношения в пределах ячейки. */
  parts: [number, number][][];
}

export interface OsmTramStop {
  lat: number;
  lon: number;
  name: string;
}

export interface OsmCellData {
  entrances: OsmEntrance[];
  tramRoutes: OsmTramRoute[];
  tramStops: OsmTramStop[];
  fetchedAt: number;
}

export interface OsmParseResult {
  entrances: OsmEntrance[];
  tramRoutes: OsmTramRoute[];
  tramStops: OsmTramStop[];
}

const LAT_CELL = 0.008;
const LON_CELL = 0.011;
const PAD = 0.0006;

export function cellKeyFor(lat: number, lon: number): string {
  const ilat = Math.floor(lat / LAT_CELL);
  const ilon = Math.floor(lon / LON_CELL);
  return `${ilat}_${ilon}`;
}

export function cellBbox(key: string): { minLon: number; minLat: number; maxLon: number; maxLat: number } {
  const [a, b] = key.split('_').map(Number);
  const minLat = a * LAT_CELL - PAD;
  const maxLat = (a + 1) * LAT_CELL + PAD;
  const minLon = b * LON_CELL - PAD;
  const maxLon = (b + 1) * LON_CELL + PAD;
  return { minLon, minLat, maxLon, maxLat };
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

function attr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
}

function parseTags(inner: string): Record<string, string> {
  const tags: Record<string, string> = {};
  const re = /<tag\b([^>]*)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    const k = attr(m[1], 'k');
    const v = attr(m[1], 'v');
    if (k !== null && v !== null) tags[k] = decodeXml(v);
  }
  return tags;
}

/**
 * Чистый парсер XML карты OSM (`/api/0.6/map`): входы, трамвайные остановки и маршруты.
 * Не использует DOM — пригоден для unit-тестов в Node.
 */
export function parseOsmMapXml(xml: string): OsmParseResult {
  const nodes = new Map<number, { lat: number; lon: number }>();
  const entrances: OsmEntrance[] = [];
  const tramStops: OsmTramStop[] = [];

  // Узлы (как с тегами, так и самозакрывающиеся)
  const nodeRe = /<node\b([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml))) {
    const attrs = m[1];
    const inner = m[2] ?? '';
    const id = Number(attr(attrs, 'id'));
    const lat = Number(attr(attrs, 'lat'));
    const lon = Number(attr(attrs, 'lon'));
    if (!Number.isFinite(id) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    nodes.set(id, { lat, lon });
    if (!inner) continue;
    const tags = parseTags(inner);
    const entrance = tags.entrance;
    if (entrance && entrance !== 'no' && entrance !== 'false') {
      const housenumber = tags['addr:housenumber'];
      entrances.push({
        id,
        lat,
        lon,
        type: entrance,
        name: tags.name || tags['name:ru'] || undefined,
        housenumber: housenumber || undefined,
        street: tags['addr:street'] || undefined,
      });
    }
    if (tags.railway === 'tram_stop') {
      tramStops.push({ lat, lon, name: tags.name || tags['name:ru'] || 'Трамвайная остановка' });
    }
  }

  // Пути: id -> последовательность узлов
  const ways = new Map<number, number[]>();
  const wayRe = /<way\b([^>]*)>([\s\S]*?)<\/way>/g;
  while ((m = wayRe.exec(xml))) {
    const id = Number(attr(m[1], 'id'));
    if (!Number.isFinite(id)) continue;
    const refs: number[] = [];
    const ndRe = /<nd\b[^>]*\bref="(\d+)"/g;
    let nm: RegExpExecArray | null;
    while ((nm = ndRe.exec(m[2]))) refs.push(Number(nm[1]));
    if (refs.length >= 2) ways.set(id, refs);
  }

  // Отношения route=tram
  const tramRoutes: OsmTramRoute[] = [];
  const relRe = /<relation\b([^>]*)>([\s\S]*?)<\/relation>/g;
  while ((m = relRe.exec(xml))) {
    const inner = m[2];
    const tags = parseTags(inner);
    if (tags.route !== 'tram') continue;
    const ref = tags.ref || tags.name || 'без номера';
    const name = tags.name || '';
    const parts: [number, number][][] = [];
    let pointCount = 0;
    const memberRe = /<member\b([^>]*)\/?>/g;
    let mm: RegExpExecArray | null;
    while ((mm = memberRe.exec(inner))) {
      const type = attr(mm[1], 'type');
      const refId = Number(attr(mm[1], 'ref'));
      const role = attr(mm[1], 'role') || '';
      if (type !== 'way' || !Number.isFinite(refId)) continue;
      if (role === 'platform' || role === 'stop' || role === 'stop_entry_only' || role === 'stop_exit_only') continue;
      const refs = ways.get(refId);
      if (!refs) continue;
      let part: [number, number][] = [];
      const flush = () => {
        if (part.length >= 2) {
          parts.push(part);
          pointCount += part.length;
        }
        part = [];
      };
      for (const nid of refs) {
        const n = nodes.get(nid);
        if (!n) {
          flush();
          continue;
        }
        part.push([n.lat, n.lon]);
        if (pointCount > 4000) break;
      }
      flush();
      if (pointCount > 4000) break;
    }
    if (parts.length) tramRoutes.push({ ref, name, parts });
  }

  return { entrances, tramRoutes, tramStops };
}

// ---------------------------------------------------------------------------
// Загрузка с кэшем и троттлингом (только браузер)
// ---------------------------------------------------------------------------

const DB_NAME = 'moscow3d_osm_extra_v1';
const STORE = 'cells';
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const MIN_REQUEST_INTERVAL_MS = 2500;
const RETRY_AFTER_MS = 60000;
const FETCH_TIMEOUT_MS = 30000;

export interface OsmEnricherStatus {
  cellsLoaded: number;
  entrances: number;
  tramRoutes: number;
  tramStops: number;
  inflight: number;
  errors: number;
  lastError: string | null;
  cacheHits: number;
  networkLoads: number;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(key: string): Promise<OsmCellData | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const v = req.result as OsmCellData | undefined;
        db.close();
        resolve(v && Date.now() - (v.fetchedAt || 0) < CACHE_TTL_MS ? v : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, value: OsmCellData): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
  } catch {
    // кэш необязателен
  }
}

export class OsmEnricher {
  private readonly cells = new Map<string, OsmCellData>();
  private readonly failedAt = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private lastRequestAt = -1e9;
  private errors = 0;
  private lastError: string | null = null;
  private cacheHits = 0;
  private networkLoads = 0;
  readonly enabled: boolean;

  constructor(
    private readonly onUpdate: () => void,
    opts?: { enabled?: boolean; endpoint?: string },
  ) {
    this.enabled = opts?.enabled !== false;
    this.endpoint = opts?.endpoint ?? 'https://api.openstreetmap.org/api/0.6/map';
  }

  private readonly endpoint: string;

  getCell(key: string): OsmCellData | undefined {
    return this.cells.get(key);
  }

  getLoadedCells(): { key: string; data: OsmCellData }[] {
    return [...this.cells.entries()].map(([key, data]) => ({ key, data }));
  }

  getStatus(): OsmEnricherStatus {
    let entrances = 0;
    let tramRoutes = 0;
    let tramStops = 0;
    for (const c of this.cells.values()) {
      entrances += c.entrances.length;
      tramRoutes += c.tramRoutes.length;
      tramStops += c.tramStops.length;
    }
    return {
      cellsLoaded: this.cells.size,
      entrances,
      tramRoutes,
      tramStops,
      inflight: this.inFlight.size,
      errors: this.errors,
      lastError: this.lastError,
      cacheHits: this.cacheHits,
      networkLoads: this.networkLoads,
    };
  }

  /**
   * Просит загрузить ячейку для точки (если её ещё нет). Возвращает true, если данные уже есть.
   * Сеть не блокирует: запрос выполняется в фоне, по завершении вызывается onUpdate.
   */
  request(lat: number, lon: number): boolean {
    const key = cellKeyFor(lat, lon);
    if (this.cells.has(key)) return true;
    if (!this.enabled || this.inFlight.has(key)) return false;
    const failed = this.failedAt.get(key);
    if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return false;
    if (Date.now() - this.lastRequestAt < MIN_REQUEST_INTERVAL_MS) return false;
    this.inFlight.add(key);
    this.lastRequestAt = Date.now();
    void this.loadCell(key);
    return false;
  }

  private async loadCell(key: string): Promise<void> {
    try {
      let data = await idbGet(key);
      if (data) {
        this.cacheHits++;
      } else {
        const bb = cellBbox(key);
        const url = `${this.endpoint}?bbox=${bb.minLon.toFixed(6)},${bb.minLat.toFixed(6)},${bb.maxLon.toFixed(6)},${bb.maxLat.toFixed(6)}`;
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
          const res = await fetch(url, {
            headers: { Accept: 'application/xml' },
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const xml = await res.text();
          if (!xml.includes('<osm')) throw new Error('OSM API вернул не XML карты (возможно, лимит запросов)');
          const parsed = parseOsmMapXml(xml);
          data = { ...parsed, fetchedAt: Date.now() };
          this.networkLoads++;
          void idbPut(key, data);
        } finally {
          window.clearTimeout(timer);
        }
      }
      this.cells.set(key, data);
      this.failedAt.delete(key);
      this.onUpdate();
    } catch (e) {
      this.errors++;
      this.lastError = e instanceof Error ? e.message : String(e);
      this.failedAt.set(key, Date.now());
    } finally {
      this.inFlight.delete(key);
    }
  }
}
