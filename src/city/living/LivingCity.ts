/**
 * LivingCity — архитектурная основа «живого города» D2.
 *
 * Хранит дорожную сеть, узлы перекрёстков, ж/д пути, остановки и фонари
 * отображаемых тайлов (из TilePayload) и предоставляет агентам (будущие ТС, пешеходы,
 * общественный транспорт, поезда, светофоры, динамическое освещение) реестр систем
 * и запросы к сети. Сам по себе не анимирует объекты: конкретные системы подключаются
 * через registerSystem() и получают кадровые обновления update().
 *
 * Модуль не зависит от Three.js/Cesium — пригоден для тестов и Web Worker.
 */
import type { CityObjectInfo, CityRoadNetwork, CityStopInfo, TilePayload } from '../types';
import { tileGeoBounds } from '../tileMath';
import { geodeticToThreeLocal } from '../../three/GeoMath';
import { GEO_ANCHOR } from '../../app/config';
import {
  planarLength,
  projectOnSegment,
  type RoadNodeView,
  type RoadSegmentView,
} from './roadGraph';

const EARTH_CIRCUMFERENCE_M = 40075016.686;

/** Кадровый контекст для систем LivingCity. */
export interface LivingUpdateFrame {
  /** Время, с. */
  time: number;
  /** Дельта кадра, с (ограничена сверху). */
  dt: number;
  /** 0 — день, 1 — ночь (для фар, светофоров и динамического освещения). */
  night: number;
  /** Высота камеры над эллипсоидом, м. */
  cameraHeight: number;
  /** Центр активной симуляции в якорной ENU (X — восток, Z — юг), м; обычно точка обзора в центре экрана. */
  cameraX?: number;
  cameraZ?: number;
}

/**
 * Контракт системы живого города (трафик, пешеходы, транспорт, поезда, светофоры,
 * динамическое освещение). Система регистрируется один раз и получает addTile/
 * removeTile/setDisplayedTiles/update; ресурсы освобождает в dispose().
 */
export interface LivingAgentSystem {
  readonly name: string;
  attach?(city: LivingCity): void;
  detach?(city: LivingCity): void;
  setDisplayedTiles?(keys: Set<string>): void;
  update(frame: LivingUpdateFrame): void;
  dispose(): void;
}

export interface TileNetwork {
  key: string;
  data: CityRoadNetwork;
  stops: CityStopInfo[];
  /** Описания не-зданий тайла (имена улиц, классы, площади ж/д) для карточек агентов. */
  objects: CityObjectInfo[];
  /** Центр тайла и половина диагонали, м (для отбора тайлов в радиусе симуляции). */
  centerLat: number;
  centerLon: number;
  halfDiagM: number;
  /** Центр тайла в якорной ENU, м. */
  centerX: number;
  centerZ: number;
  /** Тайл отображается слоем города (только для таких тайлов имеет смысл спавн агентов). */
  displayed: boolean;
}

/** Точка агента для выбора мышью (выбор ближайшей проекции на экране — в App). */
export interface LivingPickPoint {
  agentId: number;
  x: number;
  y: number;
  z: number;
}

/** Описание агента для информационной карточки (используется существующей карточкой Ui). */
export interface LivingAgentInfo {
  agentId: number;
  title: string;
  subtitle: string;
  kindLabel: string;
  description: string;
  facts: [string, string][];
  warn?: string;
  source?: string;
  x: number;
  y: number;
  z: number;
}

/** Интерфейс систем, поддерживающих выбор объектов мышью и карточку. */
export interface LivingInteractiveSystem {
  getPickables(): LivingPickPoint[];
  describeAgent(agentId: number): LivingAgentInfo | null;
}

export interface LivingCityStats {
  tiles: number;
  displayedTiles: number;
  roadSegments: number;
  roadNodes: number;
  railSegments: number;
  stops: number;
  systems: string[];
}

export interface NearestSegmentQuery {
  /** Минимальный ранг дороги (по умолчанию 1). */
  minRank?: number;
  /** Ограничить поиск одним тайлом. */
  tileKey?: string;
}

export class LivingCity {
  private readonly networks = new Map<string, TileNetwork>();
  private readonly systems = new Map<string, LivingAgentSystem>();
  private readonly displayed = new Set<string>();
  private anchor = { lat: GEO_ANCHOR.lat, lon: GEO_ANCHOR.lon, h: 0 };

  addTile(payload: TilePayload): void {
    if (this.networks.has(payload.key)) this.removeTile(payload.key);
    const bounds = tileGeoBounds(payload.z, payload.x, payload.y);
    const widthM =
      (EARTH_CIRCUMFERENCE_M * Math.cos((bounds.centerLat * Math.PI) / 180)) / 2 ** payload.z;
    const c = geodeticToThreeLocal(bounds.centerLat, bounds.centerLon, 0, this.anchor);
    this.networks.set(payload.key, {
      key: payload.key,
      data: payload.roadNetwork,
      stops: payload.stops,
      objects: payload.objects,
      centerLat: bounds.centerLat,
      centerLon: bounds.centerLon,
      halfDiagM: widthM * Math.SQRT1_2,
      centerX: c.x,
      centerZ: c.z,
      displayed: this.displayed.has(payload.key),
    });
  }

  removeTile(key: string): void {
    this.networks.delete(key);
  }

  setDisplayedTiles(keys: Set<string>): void {
    this.displayed.clear();
    for (const k of keys) this.displayed.add(k);
    for (const net of this.networks.values()) net.displayed = this.displayed.has(net.key);
    for (const system of this.systems.values()) system.setDisplayedTiles?.(new Set(keys));
  }

  getNetwork(key: string): TileNetwork | undefined {
    return this.networks.get(key);
  }

  /** Перебор сетей: все тайлы или только отображаемые. */
  forEachNetwork(displayedOnly: boolean, cb: (net: TileNetwork) => void): void {
    for (const net of this.networks.values()) {
      if (displayedOnly && !net.displayed) continue;
      cb(net);
    }
  }

  registerSystem(system: LivingAgentSystem): void {
    if (!system.name) throw new Error('LivingCity: у системы должно быть имя');
    if (this.systems.has(system.name)) throw new Error(`LivingCity: система «${system.name}» уже зарегистрирована`);
    this.systems.set(system.name, system);
    system.attach?.(this);
  }

  unregisterSystem(name: string): void {
    const system = this.systems.get(name);
    if (!system) return;
    system.detach?.(this);
    system.dispose();
    this.systems.delete(name);
  }

  getSystemNames(): string[] {
    return [...this.systems.keys()];
  }

  getSystem<T extends LivingAgentSystem = LivingAgentSystem>(name: string): T | undefined {
    return this.systems.get(name) as T | undefined;
  }

  /** Ключи тайлов, которые сейчас отображаются слоем города. */
  getDisplayedTileKeys(): string[] {
    return [...this.displayed];
  }

  /** Ближайший отображаемый тайл к точке (по расстоянию до центра). */
  nearestDisplayedNetwork(x: number, z: number): TileNetwork | null {
    let best: TileNetwork | null = null;
    let bestD = Infinity;
    for (const net of this.networks.values()) {
      if (!net.displayed) continue;
      const d = Math.hypot(net.centerX - x, net.centerZ - z);
      if (d < bestD) {
        bestD = d;
        best = net;
      }
    }
    return best;
  }

  /** Задаёт якорь ENU для пересчёта центров тайлов (вызывается из App при старте). */
  setAnchor(lat: number, lon: number): void {
    this.anchor = { lat, lon, h: 0 };
    for (const net of this.networks.values()) {
      const c = geodeticToThreeLocal(net.centerLat, net.centerLon, 0, this.anchor);
      net.centerX = c.x;
      net.centerZ = c.z;
    }
  }

  /** Кадровое обновление всех зарегистрированных систем. */
  update(frame: LivingUpdateFrame): void {
    for (const system of this.systems.values()) system.update(frame);
  }

  /** Ближайший отрезок дороги в плане (XZ) среди отображаемых тайлов (или всех). */
  nearestRoadSegment(x: number, z: number, maxDistM: number, query: NearestSegmentQuery = {}): RoadSegmentView | null {
    const minRank = query.minRank ?? 1;
    let bestDist = maxDistM;
    let best: RoadSegmentView | null = null;
    const tilesToScan: TileNetwork[] = [];
    if (query.tileKey) {
      const net = this.networks.get(query.tileKey);
      if (net) tilesToScan.push(net);
    } else {
      for (const net of this.networks.values()) if (net.displayed) tilesToScan.push(net);
      if (!tilesToScan.length) for (const net of this.networks.values()) tilesToScan.push(net);
    }
    for (const net of tilesToScan) {
      const d = net.data;
      const segs = d.segments;
      for (let i = 0; i < d.segmentCount; i++) {
        const o = i * 8;
        const rank = segs[o + 7];
        if (rank < minRank) continue;
        const ax = segs[o];
        const az = segs[o + 2];
        const bx = segs[o + 3];
        const bz = segs[o + 5];
        const proj = projectOnSegment(x, z, ax, az, bx, bz);
        if (proj.distM <= bestDist) {
          bestDist = proj.distM;
          best = {
            tileKey: net.key,
            index: i,
            ax,
            ay: segs[o + 1],
            az,
            bx,
            by: segs[o + 4],
            bz,
            halfW: segs[o + 6],
            rank,
            length: planarLength(ax, az, bx, bz),
            ref: d.segmentRef[i] ?? 0,
          };
        }
      }
    }
    return best;
  }

  /** Ближайший узел перекрёстка (для светофоров и переходов). */
  nearestNode(x: number, z: number, maxDistM: number, tileKey?: string): RoadNodeView | null {
    let bestDist = maxDistM;
    let best: RoadNodeView | null = null;
    const scan = (net: TileNetwork): void => {
      const d = net.data;
      const nodes = d.nodes;
      for (let i = 0; i < d.nodeCount; i++) {
        const o = i * 3;
        const dx = nodes[o] - x;
        const dz = nodes[o + 2] - z;
        const dist = Math.hypot(dx, dz);
        if (dist <= bestDist) {
          bestDist = dist;
          best = { tileKey: net.key, index: i, x: nodes[o], y: nodes[o + 1], z: nodes[o + 2], distM: dist };
        }
      }
    };
    if (tileKey) {
      const net = this.networks.get(tileKey);
      if (net) scan(net);
    } else {
      let anyDisplayed = false;
      for (const net of this.networks.values()) {
        if (!net.displayed) continue;
        anyDisplayed = true;
        scan(net);
      }
      if (!anyDisplayed) for (const net of this.networks.values()) scan(net);
    }
    return best;
  }

  getStats(): LivingCityStats {
    let displayedTiles = 0;
    let roadSegments = 0;
    let roadNodes = 0;
    let railSegments = 0;
    let stops = 0;
    for (const net of this.networks.values()) {
      if (net.displayed) displayedTiles++;
      roadSegments += net.data.segmentCount;
      roadNodes += net.data.nodeCount;
      railSegments += net.data.railSegmentCount;
      stops += net.stops.length;
    }
    return {
      tiles: this.networks.size,
      displayedTiles,
      roadSegments,
      roadNodes,
      railSegments,
      stops,
      systems: this.getSystemNames(),
    };
  }

  dispose(): void {
    for (const name of [...this.systems.keys()]) this.unregisterSystem(name);
    this.networks.clear();
    this.displayed.clear();
  }
}
