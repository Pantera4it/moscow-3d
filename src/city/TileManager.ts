/**
 * Менеджер векторных тайлов городской поверхности OpenFreeMap (OpenMapTiles).
 *
 * Отвечает за:
 *  - загрузку TileJSON в рантайме (актуальный шаблон тайлов, без захардкоженной даты);
 *  - выбор ограниченного набора тайлов по видимой области (через точки земли под экраном),
 *    зум зависит от высоты камеры: z14 — здания + все слои, z13/z12 — дальний обзор;
 *  - загрузку PBF с кэшем в IndexedDB и декодирование в пуле Web Worker'ов;
 *  - LOD: ближние тайлы z14 декодируются с LOD1 зданий, дальние — только с LOD0;
 *    при приближении тайл автоматически передекодируется с LOD1;
 *  - бюджет памяти: LRU-вытеснение неотображаемых тайлов (геометрия освобождается в CityLayer);
 *  - корректное освобождение ресурсов (terminate воркеров, остановка загрузок).
 */
import { Cartesian2, Cartographic, Ellipsoid, Math as CesiumMath, type Camera } from 'cesium';
import { CITY_MAX_ZOOM, CITY_QUALITY, OPENFREEMAP_TILEJSON_URL, type QualityKey } from '../app/config';
import type { GeoOrigin } from '../three/GeoMath';
import { cacheGetTile, cachePutTile } from './tileCache';
import { selectTilesFromSamples, type GroundSample, type SelectedTile } from './tileSelection';
import type { TilePayload, WorkerDecodeRequest, WorkerDecodeResponse } from './types';

export interface TileManagerOptions {
  anchor: GeoOrigin;
  /** Готовый декодированный тайл (TileManager больше не хранит payload — владелец CityLayer). */
  onTileReady: (payload: TilePayload) => void;
  /** Тайл вытеснен из кэша — пора освободить его геометрию. */
  onTileRemoved: (key: string) => void;
  /** Набор ключей тайлов, которые сейчас должны отображаться. */
  onDisplayedTiles: (keys: Set<string>) => void;
}

export interface TileManagerStatus {
  ready: boolean;
  loading: boolean;
  paused: boolean;
  template: string | null;
  attribution: string;
  maxZoom: number;
  targetZoom: number | null;
  selectedTiles: number;
  displayedTiles: number;
  loadedTiles: number;
  queued: number;
  activeJobs: number;
  workers: number;
  maxWorkers: number;
  decodedTotal: number;
  decodeErrors: number;
  networkLoads: number;
  cacheHits: number;
  bytesLoaded: number;
  lastDecodeMs: number;
  avgDecodeMs: number;
  lastError: string | null;
}

interface TileEntry {
  key: string;
  z: number;
  x: number;
  y: number;
  hasLod1: boolean;
  lastUsed: number;
  rawBytes: number;
  decodeMs: number;
}

interface PendingJob {
  tile: SelectedTile;
  needLod1: boolean;
  upgrade: boolean;
}

interface WorkerSlot {
  worker: Worker;
  busyJobId: number | null;
}

interface RunningJob {
  id: number;
  job: PendingJob;
  slot: WorkerSlot;
  controller: AbortController;
}

interface PendingDecode {
  slot: WorkerSlot;
  resolve: (payload: TilePayload) => void;
  reject: (error: Error) => void;
  timer: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class TileManager {
  readonly anchor: GeoOrigin;
  private readonly onTileReady: (payload: TilePayload) => void;
  private readonly onTileRemoved: (key: string) => void;
  private readonly onDisplayedTiles: (keys: Set<string>) => void;

  private template: string | null = null;
  private attribution = '';
  private maxZoom: number = CITY_MAX_ZOOM;
  private cachePrefix = 'v1';
  private ready = false;
  private disposed = false;
  private paused = false;
  private quality: QualityKey = 'medium';

  private slots: WorkerSlot[] = [];
  private queue: PendingJob[] = [];
  private selected: SelectedTile[] = [];
  private selectedKeySet = new Set<string>();
  private entries = new Map<string, TileEntry>();
  private inflight = new Map<string, RunningJob>();
  private pendingDecodes = new Map<number, PendingDecode>();
  private displayed = new Set<string>();
  private failedUntil = new Map<string, number>();

  private activeJobs = 0;
  private jobSeq = 0;
  private lastSelectAt = 0;
  private lastFingerprint = '';
  private lastSelectionZ: number | null = null;
  /** Точка земли в центре экрана (фокус обзора), геодезические координаты. */
  private focusLat: number | null = null;
  private focusLon: number | null = null;

  private stats = {
    decodedTotal: 0,
    decodeErrors: 0,
    networkLoads: 0,
    cacheHits: 0,
    bytesLoaded: 0,
    lastDecodeMs: 0,
    avgDecodeMs: 0,
    lastError: null as string | null,
  };

  constructor(options: TileManagerOptions) {
    this.anchor = options.anchor;
    this.onTileReady = options.onTileReady;
    this.onTileRemoved = options.onTileRemoved;
    this.onDisplayedTiles = options.onDisplayedTiles;
  }

  /** Загружает TileJSON OpenFreeMap и создаёт пул воркеров. Вызывается один раз при старте. */
  async init(): Promise<void> {
    if (this.ready || this.disposed) return;
    let response: Response | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 9000);
      try {
        const res = await fetch(OPENFREEMAP_TILEJSON_URL, { signal: controller.signal });
        if (res.ok) {
          response = res;
          break;
        }
        lastError = new Error(`TileJSON OpenFreeMap: HTTP ${res.status}`);
      } catch (error) {
        lastError = error;
      } finally {
        window.clearTimeout(timer);
      }
      if (attempt === 0) await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    if (!response) {
      throw lastError instanceof Error ? lastError : new Error('TileJSON OpenFreeMap недоступен');
    }
    const tj = (await response.json()) as { tiles?: string[]; maxzoom?: number; attribution?: string };
    const template = Array.isArray(tj.tiles) ? tj.tiles[0] : undefined;
    if (!template) throw new Error('TileJSON OpenFreeMap: не указан шаблон тайлов');
    this.template = template;
    this.attribution = typeof tj.attribution === 'string' ? tj.attribution : '';
    this.maxZoom = Math.min(CITY_MAX_ZOOM, typeof tj.maxzoom === 'number' ? tj.maxzoom : CITY_MAX_ZOOM);
    const match = /planet\/([^/]+)\//.exec(template);
    this.cachePrefix = match ? match[1] : 'v1';
    this.createWorkers();
    this.ready = true;
  }

  private createWorkers(): void {
    const hw = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    const count = Math.max(2, Math.min(4, hw - 1));
    for (let i = 0; i < count; i++) {
      const slot: WorkerSlot = { worker: this.spawnWorker(), busyJobId: null };
      this.attachSlotHandlers(slot);
      this.slots.push(slot);
    }
  }

  private spawnWorker(): Worker {
    const worker = new Worker(new URL('./mvt.worker.ts', import.meta.url), { type: 'module' });
    return worker;
  }

  private attachSlotHandlers(slot: WorkerSlot): void {
    slot.worker.onmessage = (event: MessageEvent<WorkerDecodeResponse>) => {
      const msg = event.data;
      if (!msg || msg.type !== 'decoded') return;
      const pending = this.pendingDecodes.get(msg.jobId);
      if (!pending || pending.slot !== slot) return;
      this.pendingDecodes.delete(msg.jobId);
      window.clearTimeout(pending.timer);
      if (msg.payload) pending.resolve(msg.payload);
      else pending.reject(new Error(msg.error || 'ошибка декодирования тайла'));
    };
    slot.worker.onerror = (event) => {
      const id = slot.busyJobId;
      if (id != null) {
        const pending = this.pendingDecodes.get(id);
        if (pending) {
          this.pendingDecodes.delete(id);
          window.clearTimeout(pending.timer);
          pending.reject(new Error(event.message || 'ошибка Web Worker'));
        }
      }
      // Воркер мог упасть — пересоздаём, не роняя приложение
      try {
        slot.worker.terminate();
      } catch {
        // ignore
      }
      if (!this.disposed) {
        slot.worker = this.spawnWorker();
        this.attachSlotHandlers(slot);
      }
    };
  }

  setQuality(quality: QualityKey): void {
    if (this.quality === quality) return;
    this.quality = quality;
    this.lastFingerprint = '';
    this.lastSelectAt = 0;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.queue = [];
      for (const job of this.inflight.values()) job.controller.abort();
      this.lastFingerprint = '';
    } else {
      this.lastFingerprint = '';
      this.lastSelectAt = 0;
    }
  }

  /** Главный вызов из кадра приложения (внутри есть троттлинг по времени и по позе камеры). */
  update(camera: Camera, widthCss: number, heightCss: number, force = false): void {
    if (!this.ready || this.disposed || this.paused || !this.template) return;
    if (widthCss < 2 || heightCss < 2) return;
    const now = nowMs();
    if (!force && now - this.lastSelectAt < 140) return;

    const carto = camera.positionCartographic;
    const camLat = CesiumMath.toDegrees(carto.latitude);
    const camLon = CesiumMath.toDegrees(carto.longitude);
    const camHeight = carto.height;
    const frustum = camera.frustum as unknown as { fovy?: number; fov?: number };
    const fov = frustum.fovy ?? frustum.fov ?? 1;
    const fingerprint = [
      camLat.toFixed(6),
      camLon.toFixed(6),
      camHeight.toFixed(1),
      camera.heading.toFixed(4),
      camera.pitch.toFixed(4),
      fov.toFixed(4),
      Math.round(widthCss),
      Math.round(heightCss),
      this.quality,
      this.maxZoom,
    ].join('|');
    if (!force && fingerprint === this.lastFingerprint) return;
    this.lastFingerprint = fingerprint;
    this.lastSelectAt = now;

    const samples = this.sampleGroundPoints(camera, widthCss, heightCss);
    const selection = selectTilesFromSamples({ camLat, camLon, camHeight, samples }, this.quality, this.maxZoom);
    this.lastSelectionZ = selection.z;
    this.selected = selection.tiles;
    this.selectedKeySet = new Set(selection.tiles.map((t) => t.key));

    const preset = CITY_QUALITY[this.quality];
    const lod1RequestDist = preset.lod1DistM + 250;

    // Формируем очередь необходимых загрузок/перекодирований в порядке приоритета
    const needed: PendingJob[] = [];
    for (const tile of selection.tiles) {
      const entry = this.entries.get(tile.key);
      if (entry) entry.lastUsed = now;
      const needLod1 = tile.z >= 14 && tile.slantM <= lod1RequestDist;
      if (!entry) {
        needed.push({ tile, needLod1, upgrade: false });
      } else if (needLod1 && !entry.hasLod1) {
        needed.push({ tile, needLod1: true, upgrade: true });
      }
    }
    const ts = now;
    this.queue = needed.filter((job) => {
      if (this.inflight.has(job.tile.key)) return false;
      const failed = this.failedUntil.get(job.tile.key);
      if (failed && failed > ts) return false;
      return true;
    });

    this.emitDisplayed();
    this.evictIfNeeded();
    this.pump();
  }

  /** Точка земли в центре экрана — центр активной симуляции живого города. */
  getViewFocus(): { lat: number; lon: number } | null {
    if (this.focusLat == null || this.focusLon == null) return null;
    return { lat: this.focusLat, lon: this.focusLon };
  }

  private sampleGroundPoints(camera: Camera, width: number, height: number): GroundSample[] {
    const samples: GroundSample[] = [];
    const pos = new Cartesian2();
    const ellipsoid = Ellipsoid.WGS84;
    const centerHits: { lat: number; lon: number }[] = [];
    const addSample = (u: number, v: number, weight: number): void => {
      pos.x = u * width;
      pos.y = v * height;
      const hit = camera.pickEllipsoid(pos, ellipsoid);
      if (!hit) return;
      const c = Cartographic.fromCartesian(hit);
      if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return;
      const lat = CesiumMath.toDegrees(c.latitude);
      const lon = CesiumMath.toDegrees(c.longitude);
      if (u === 0.5 && v === 0.5) centerHits.push({ lat, lon });
      samples.push({ lat, lon, weight });
    };
    // Плотная сетка: веса тайлов точнее отражают площадь на экране,
    // поэтому выборка из maxTiles тайлов получается компактной, без «островов».
    const cols = 13;
    const rows = 7;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) addSample((c + 0.5) / cols, (r + 0.5) / rows, 1);
    }
    // Центр экрана важнее — отдельный повышенный вес
    addSample(0.5, 0.5, 3);
    if (centerHits.length) {
      this.focusLat = centerHits[0].lat;
      this.focusLon = centerHits[0].lon;
    } else if (samples.length) {
      let sw = 0;
      let lat = 0;
      let lon = 0;
      for (const s of samples) {
        sw += s.weight;
        lat += s.lat * s.weight;
        lon += s.lon * s.weight;
      }
      this.focusLat = lat / sw;
      this.focusLon = lon / sw;
    } else {
      this.focusLat = null;
      this.focusLon = null;
    }
    return samples;
  }

  private emitDisplayed(): void {
    const next = new Set<string>();
    for (const tile of this.selected) {
      if (this.entries.has(tile.key)) next.add(tile.key);
    }
    let changed = next.size !== this.displayed.size;
    if (!changed) {
      for (const key of next) {
        if (!this.displayed.has(key)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.displayed = next;
    this.onDisplayedTiles(new Set(next));
  }

  private evictIfNeeded(): void {
    const preset = CITY_QUALITY[this.quality];
    const budget = Math.max(preset.maxLoadedTiles, this.displayed.size + 2);
    if (this.entries.size <= budget) return;
    const candidates: TileEntry[] = [];
    for (const entry of this.entries.values()) {
      if (this.displayed.has(entry.key)) continue;
      if (this.inflight.has(entry.key)) continue;
      candidates.push(entry);
    }
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);
    let excess = this.entries.size - budget;
    for (const entry of candidates) {
      if (excess <= 0) break;
      this.entries.delete(entry.key);
      this.onTileRemoved(entry.key);
      excess--;
    }
  }

  private pump(): void {
    if (!this.ready || this.disposed || this.paused) return;
    const limit = Math.min(CITY_QUALITY[this.quality].maxWorkers, this.slots.length);
    while (this.activeJobs < limit) {
      const slot = this.slots.find((s) => s.busyJobId == null);
      if (!slot) break;
      const job = this.nextJobFromQueue();
      if (!job) break;
      this.startJob(job, slot);
    }
  }

  private nextJobFromQueue(): PendingJob | null {
    const now = nowMs();
    while (this.queue.length) {
      const job = this.queue.shift()!;
      const key = job.tile.key;
      if (!this.selectedKeySet.has(key)) continue;
      if (this.inflight.has(key)) continue;
      const failed = this.failedUntil.get(key);
      if (failed && failed > now) continue;
      const entry = this.entries.get(key);
      if (entry) {
        if (job.needLod1 && entry.hasLod1) continue;
        if (!job.needLod1 && !job.upgrade) continue;
      }
      return job;
    }
    return null;
  }

  private startJob(job: PendingJob, slot: WorkerSlot): void {
    const id = ++this.jobSeq;
    const controller = new AbortController();
    const running: RunningJob = { id, job, slot, controller };
    slot.busyJobId = id;
    this.inflight.set(job.tile.key, running);
    this.activeJobs++;
    void this.runJob(running);
  }

  private async runJob(running: RunningJob): Promise<void> {
    const { job, slot, controller } = running;
    const key = job.tile.key;
    try {
      const buffer = await this.loadRawBuffer(job.tile, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      const payload = await this.decodeOnWorker(slot, running.id, job, buffer);
      if (this.disposed || controller.signal.aborted) return;
      // Тайл мог выйти из зоны интереса, пока грузился/декодировался — не тратим GPU-память
      if (!this.selectedKeySet.has(key)) return;
      const entry: TileEntry = {
        key,
        z: job.tile.z,
        x: job.tile.x,
        y: job.tile.y,
        hasLod1: payload.lod1Included,
        lastUsed: nowMs(),
        rawBytes: payload.bytes,
        decodeMs: payload.decodeMs,
      };
      this.entries.set(key, entry);
      this.failedUntil.delete(key);
      this.stats.decodedTotal++;
      this.stats.lastDecodeMs = payload.decodeMs;
      this.stats.avgDecodeMs =
        this.stats.avgDecodeMs === 0 ? payload.decodeMs : this.stats.avgDecodeMs * 0.8 + payload.decodeMs * 0.2;
      this.onTileReady(payload);
      // emitDisplayed сравнивает только множество ключей; после перекодирования/переустановки
      // тайла (LOD1) набор может не измениться, но подписчики должны получить его заново.
      this.displayed.delete(key);
      this.emitDisplayed();
      this.evictIfNeeded();
    } catch (error) {
      if (!this.disposed && !controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        this.stats.decodeErrors++;
        this.stats.lastError = `${key}: ${message}`;
        this.failedUntil.set(key, nowMs() + 12000);
      }
    } finally {
      const wasCurrent = this.inflight.get(key) === running;
      if (wasCurrent) this.inflight.delete(key);
      if (slot.busyJobId === running.id) slot.busyJobId = null;
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      if (!this.disposed) this.pump();
    }
  }

  private tileUrl(tile: SelectedTile): string {
    const tpl = this.template!;
    return tpl.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
  }

  private async loadRawBuffer(tile: SelectedTile, outerSignal: AbortSignal): Promise<ArrayBuffer> {
    const cacheId = `${this.cachePrefix}:${tile.key}`;
    const cached = await cacheGetTile(cacheId);
    if (cached && cached.byteLength > 0) {
      this.stats.cacheHits++;
      return cached;
    }
    const url = this.tileUrl(tile);
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (outerSignal.aborted) throw new Error('cancelled');
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      outerSignal.addEventListener('abort', onAbort, { once: true });
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!buf.byteLength) throw new Error('пустой ответ тайла');
        this.stats.networkLoads++;
        this.stats.bytesLoaded += buf.byteLength;
        void cachePutTile(cacheId, buf.slice(0));
        return buf;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (outerSignal.aborted) throw lastError;
      } finally {
        window.clearTimeout(timer);
        outerSignal.removeEventListener('abort', onAbort);
      }
      await new Promise((resolve) => window.setTimeout(resolve, 450));
    }
    throw new Error(`не удалось загрузить тайл ${tile.key}: ${lastError?.message ?? 'ошибка сети'}`);
  }

  private decodeOnWorker(slot: WorkerSlot, jobId: number, job: PendingJob, buffer: ArrayBuffer): Promise<TilePayload> {
    return new Promise<TilePayload>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.pendingDecodes.delete(jobId)) reject(new Error('таймаут декодирования тайла'));
      }, 25000);
      this.pendingDecodes.set(jobId, { slot, resolve, reject, timer });
      const request: WorkerDecodeRequest = {
        type: 'decode',
        jobId,
        key: job.tile.key,
        z: job.tile.z,
        x: job.tile.x,
        y: job.tile.y,
        buffer,
        anchor: this.anchor,
        includeBuildings: job.tile.z >= 14,
        includeLod1: job.needLod1,
        includeTrees: job.tile.z >= 14,
      };
      try {
        slot.worker.postMessage(request, [buffer]);
      } catch (error) {
        window.clearTimeout(timer);
        this.pendingDecodes.delete(jobId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Принудительно пересчитать выбор тайлов на следующем кадре (например, после смены качества). */
  invalidate(): void {
    this.lastFingerprint = '';
    this.lastSelectAt = 0;
  }

  /** Диагностика: состав загруженных тайлов (ключ, зум, наличие LOD1, отображение). */
  getDebugEntries(): { key: string; z: number; hasLod1: boolean; displayed: boolean }[] {
    return [...this.entries.values()].map((e) => ({
      key: e.key,
      z: e.z,
      hasLod1: e.hasLod1,
      displayed: this.displayed.has(e.key),
    }));
  }

  getStatus(): TileManagerStatus {
    const preset = CITY_QUALITY[this.quality];
    return {
      ready: this.ready,
      loading: this.ready && (this.activeJobs > 0 || this.queue.length > 0),
      paused: this.paused,
      template: this.template,
      attribution: this.attribution,
      maxZoom: this.maxZoom,
      targetZoom: this.lastSelectionZ,
      selectedTiles: this.selected.length,
      displayedTiles: this.displayed.size,
      loadedTiles: this.entries.size,
      queued: this.queue.length,
      activeJobs: this.activeJobs,
      workers: this.slots.length,
      maxWorkers: preset.maxWorkers,
      decodedTotal: this.stats.decodedTotal,
      decodeErrors: this.stats.decodeErrors,
      networkLoads: this.stats.networkLoads,
      cacheHits: this.stats.cacheHits,
      bytesLoaded: this.stats.bytesLoaded,
      lastDecodeMs: this.stats.lastDecodeMs,
      avgDecodeMs: this.stats.avgDecodeMs,
      lastError: this.stats.lastError,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue = [];
    for (const job of this.inflight.values()) job.controller.abort();
    for (const pending of this.pendingDecodes.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error('disposed'));
    }
    this.pendingDecodes.clear();
    this.inflight.clear();
    for (const slot of this.slots) {
      try {
        slot.worker.terminate();
      } catch {
        // ignore
      }
    }
    this.slots = [];
    for (const key of [...this.entries.keys()]) this.onTileRemoved(key);
    this.entries.clear();
    this.displayed.clear();
    this.selected = [];
    this.selectedKeySet.clear();
    this.onDisplayedTiles(new Set());
  }
}
