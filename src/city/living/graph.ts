/**
 * Граф полос дорожной сети для систем LivingCity D3 (чистый TypeScript, без Three.js/Cesium).
 *
 * Строится из `TilePayload.roadNetwork` отобранных тайлов (реальные отрезки дорог OSM/OpenMapTiles).
 * Каждый пригодный для движения отрезок (rank ≥ 4: minor и крупнее) превращается в направленные
 * полосы (1–3 полосы в каждом разрешённом направлении, с учётом oneway). Полосы смещены вправо
 * относительно направления движения (правостороннее движение). Концы отрезков кластеризуются
 * в узлы (перекрёстки); узлы степени ≥ 3 получают светофорный план (две оси, циклическая фаза).
 * Повороты — квадратичные кривые Безье между концом одной полосы и началом другой (кэшируются).
 *
 * Соглашения координат — якорная ENU Three.js: X — восток, Y — вверх, Z — юг, метры.
 * Для направления (dx, dz) «вправо» = (−dz, dx).
 */
import type { CityObjectInfo, CityRoadNetwork, CityStopInfo } from '../types';

export type VehicleSignal = 'green' | 'yellow' | 'red';
export type PedSignal = 'walk' | 'wait';
export type TurnKind = 'straight' | 'right' | 'left' | 'uturn';

export const TRAFFIC_MIN_RANK = 4;

/** Сеть одного тайла, участвующая в построении графа. */
export interface GraphSourceTile {
  key: string;
  data: CityRoadNetwork;
  objects: CityObjectInfo[];
  stops: CityStopInfo[];
  centerX: number;
  centerZ: number;
}

export interface SignalPlan {
  cycle: number;
  offset: number;
  green: number;
  yellow: number;
  allRed: number;
}

export interface GraphNode {
  id: number;
  x: number;
  y: number;
  z: number;
  /** Входящие полосы (движение к узлу). */
  inLanes: number[];
  /** Исходящие полосы (движение от узла). */
  outLanes: number[];
  /** Уникальные физические отрезки, примыкающие к узлу. */
  incidentSegUids: number[];
  /** Ось улицы (0|1) для каждого примыкающего отрезка; задаётся только при наличии светофора. */
  segmentAxis: Map<number, number>;
  /** Есть ли светофор (степень ≥ 3 и две различимые оси). */
  signal: SignalPlan | null;
}

export interface Lane {
  id: number;
  segUid: number;
  tileKey: string;
  segIndex: number;
  fromNode: number;
  toNode: number;
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  dirX: number;
  dirZ: number;
  length: number;
  laneIndex: number;
  laneCount: number;
  halfW: number;
  rank: number;
  name: string | null;
  oneway: boolean;
  /** Ось подхода к узлу toNode при светофоре (0|1); −1 — не регулируется. */
  axis: number;
  /** Расстояние от конца полосы до стоп-линии, м. */
  stopBack: number;
  /** Полоса встречного направления того же отрезка (для разворота на тупике и обратных рейсов). */
  reverseLaneId: number;
}

export interface TurnConnector {
  fromLaneId: number;
  toLaneId: number;
  /** Точки кривой Безье (X,Y,Z), начиная с конца входящей полосы. */
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Накопленная длина в точках кривой. */
  cum: Float32Array;
  length: number;
  kind: TurnKind;
  /** Знак поворота: +1 — вправо, −1 — влево, 0 — прямо/разворот. */
  turnSign: number;
}

export interface LaneGraphStats {
  lanes: number;
  nodes: number;
  signalNodes: number;
  segments: number;
}

const CONNECTOR_KEY_MUL = 1_000_000;
const CONNECTOR_SAMPLES = 7;
const SIGNAL_GREEN_FRAC = 0.42;
const SIGNAL_YELLOW_FRAC = 0.05;
const SIGNAL_ALLRED_FRAC = 0.03;

/** Угол между линиями (не направленными) в радианах: 0…π/2. */
export function lineAngleDiff(a1: number, a2: number): number {
  let d = (a1 - a2) % Math.PI;
  if (d < 0) d += Math.PI;
  return Math.min(d, Math.PI - d);
}

/** Разница направленных углов в (−π, π]. */
export function directedAngleDiff(a1: number, a2: number): number {
  let d = (a1 - a2) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

export function laneCountForWidth(halfW: number, rank: number): { lanes: number; laneW: number } {
  const laneW = rank >= 7 ? 3.3 : rank >= 5 ? 3.0 : 2.8;
  const lanes = Math.max(1, Math.min(3, Math.floor((halfW - 0.25) / laneW)));
  return { lanes, laneW };
}

/** Смещение центра полосы от оси дороги вправо (laneIndex 0 — ближайшая к оси). */
export function laneLateralOffset(laneIndex: number, laneW: number): number {
  return 0.15 + laneW * (laneIndex + 0.5);
}

export function axisVehicleState(plan: SignalPlan, axis: number, time: number): VehicleSignal {
  const { cycle, offset, green, yellow, allRed } = plan;
  let t = (time + offset) % cycle;
  if (t < 0) t += cycle;
  const half = green + yellow + allRed;
  let local = axis === 0 ? t : t - half;
  if (local < 0 && axis !== 0) local += cycle;
  if (axis === 0 ? t >= half : local >= half) return 'red';
  if (local < green) return 'green';
  if (local < green + yellow) return 'yellow';
  return 'red';
}

/** Состояние пешеходного перехода через дорогу оси crossAxis в узле. */
export function pedestrianCrossState(graph: LaneGraph, nodeId: number, crossAxis: number, time: number): PedSignal {
  const node = graph.nodes[nodeId];
  if (!node || !node.signal || crossAxis < 0) return 'walk';
  return axisVehicleState(node.signal, crossAxis, time) === 'red' ? 'walk' : 'wait';
}

/** Состояние светофора для полосы (по её оси в конечном узле). */
export function vehicleSignalState(graph: LaneGraph, laneId: number, time: number): VehicleSignal {
  const lane = graph.lanes[laneId];
  if (!lane || lane.axis < 0) return 'green';
  const node = graph.nodes[lane.toNode];
  if (!node || !node.signal) return 'green';
  return axisVehicleState(node.signal, lane.axis, time);
}

export class LaneGraph {
  readonly lanes: Lane[] = [];
  readonly nodes: GraphNode[] = [];
  readonly laneGroupsBySegment = new Map<number, { fwd: number[]; rev: number[] }>();
  readonly connectorCache = new Map<number, TurnConnector>();
  readonly stops: (CityStopInfo & { tileKey: string })[] = [];
  readonly centerX: number;
  readonly centerZ: number;
  readonly radiusM: number;
  readonly version: number;

  constructor(centerX: number, centerZ: number, radiusM: number, version: number) {
    this.centerX = centerX;
    this.centerZ = centerZ;
    this.radiusM = radiusM;
    this.version = version;
  }

  get stats(): LaneGraphStats {
    let signalNodes = 0;
    for (const n of this.nodes) if (n.signal) signalNodes++;
    return { lanes: this.lanes.length, nodes: this.nodes.length, signalNodes, segments: this.laneGroupsBySegment.size };
  }

  /** Возвращает (кэширует) кривую поворота между концом одной полосы и началом другой. */
  getConnector(fromLaneId: number, toLaneId: number): TurnConnector {
    const key = fromLaneId * CONNECTOR_KEY_MUL + toLaneId;
    const cached = this.connectorCache.get(key);
    if (cached) return cached;
    const from = this.lanes[fromLaneId];
    const to = this.lanes[toLaneId];
    const conn = buildConnector(from, to);
    this.connectorCache.set(key, conn);
    return conn;
  }

  /** Ближайшая полоса к точке (по расстоянию до проекции на отрезок полосы). */
  nearestLane(x: number, z: number, maxDistM: number, opts: { minRank?: number; dirX?: number; dirZ?: number; requireReverse?: boolean } = {}): { lane: Lane; distM: number; t: number } | null {
    const minRank = opts.minRank ?? TRAFFIC_MIN_RANK;
    let best: { lane: Lane; distM: number; t: number } | null = null;
    for (const lane of this.lanes) {
      if (lane.rank < minRank) continue;
      if (opts.dirX !== undefined && opts.dirZ !== undefined) {
        const dot = lane.dirX * opts.dirX + lane.dirZ * opts.dirZ;
        if (dot < 0.3) continue;
      }
      const dx = lane.ex - lane.sx;
      const dz = lane.ez - lane.sz;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - lane.sx) * dx + (z - lane.sz) * dz) / l2));
      const px = lane.sx + dx * t;
      const pz = lane.sz + dz * t;
      const distM = Math.hypot(x - px, z - pz);
      if (distM <= maxDistM && (!best || distM < best.distM)) {
        best = { lane, distM, t };
      }
    }
    return best;
  }
}

function buildConnector(from: Lane, to: Lane): TurnConnector {
  const p0x = from.ex;
  const p0y = from.ey;
  const p0z = from.ez;
  const p2x = to.sx;
  const p2y = to.sy;
  const p2z = to.sz;
  const t0x = from.dirX;
  const t0z = from.dirZ;
  const t2x = to.dirX;
  const t2z = to.dirZ;

  const cross = t0x * t2z - t0z * t2x;
  let ctrlx: number;
  let ctrlz: number;
  const dpx = p2x - p0x;
  const dpz = p2z - p0z;
  if (Math.abs(cross) > 0.08) {
    const s = (dpx * t2z - dpz * t2x) / cross;
    const u = (dpx * t0z - dpz * t0x) / cross;
    if (s > 0.2 && u > 0.2 && s < 80 && u < 80) {
      ctrlx = p0x + t0x * s;
      ctrlz = p0z + t0z * s;
    } else {
      ctrlx = (p0x + p2x) * 0.5;
      ctrlz = (p0z + p2z) * 0.5;
    }
  } else {
    // Продолжение почти по прямой: контрольная точка посередине
    ctrlx = (p0x + p2x) * 0.5;
    ctrlz = (p0z + p2z) * 0.5;
  }
  const ctrly = (p0y + p2y) * 0.5;

  const n = CONNECTOR_SAMPLES;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  const cum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const it = 1 - t;
    x[i] = it * it * p0x + 2 * it * t * ctrlx + t * t * p2x;
    y[i] = it * it * p0y + 2 * it * t * ctrly + t * t * p2y;
    z[i] = it * it * p0z + 2 * it * t * ctrlz + t * t * p2z;
    if (i > 0) {
      cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1], z[i] - z[i - 1]);
    }
  }
  const dot = t0x * t2x + t0z * t2z;
  const ang = Math.atan2(cross, dot);
  let kind: TurnKind;
  let turnSign = 0;
  if (Math.abs(ang) > 2.6) kind = 'uturn';
  else if (Math.abs(ang) <= 0.35) kind = 'straight';
  else if (ang > 0) {
    kind = 'right';
    turnSign = 1;
  } else {
    kind = 'left';
    turnSign = -1;
  }
  return { fromLaneId: from.id, toLaneId: to.id, x, y, z, cum, length: cum[n - 1], kind, turnSign };
}

/** Угол поворота от полосы from к полосе to (для выбора направления). */
export function turnAngleFromTo(from: Lane, to: Lane): TurnKind {
  const cross = from.dirX * to.dirZ - from.dirZ * to.dirX;
  const dot = from.dirX * to.dirX + from.dirZ * to.dirZ;
  const ang = Math.atan2(cross, dot);
  if (Math.abs(ang) > 2.6) return 'uturn';
  if (Math.abs(ang) <= 0.35) return 'straight';
  return ang > 0 ? 'right' : 'left';
}

/**
 * Построение графа полос из набора тайлов.
 * Возвращает null, если пригодных дорог нет.
 */
export function buildLaneGraph(sources: GraphSourceTile[], opts: { centerX: number; centerZ: number; radiusM: number; version: number; minRank?: number }): LaneGraph {
  const minRank = opts.minRank ?? TRAFFIC_MIN_RANK;
  const graph = new LaneGraph(opts.centerX, opts.centerZ, opts.radiusM, opts.version);

  interface RawSeg {
    uid: number;
    tileKey: string;
    segIndex: number;
    ax: number;
    ay: number;
    az: number;
    bx: number;
    by: number;
    bz: number;
    halfW: number;
    rank: number;
    flag: number;
    name: string | null;
    aKey: string;
    bKey: string;
    aNode: number;
    bNode: number;
  }
  interface Cluster {
    nodeId: number;
    sumX: number;
    sumY: number;
    sumZ: number;
    count: number;
    segUids: Set<number>;
  }
  const clusters = new Map<string, Cluster>();
  const clusterList: Cluster[] = [];
  const rawSegs: RawSeg[] = [];
  let segUid = 0;

  const endpointKey = (x: number, z: number): string => `${Math.round(x * 2)}:${Math.round(z * 2)}`;
  const getCluster = (x: number, y: number, z: number): Cluster => {
    const key = endpointKey(x, z);
    let c = clusters.get(key);
    if (!c) {
      c = { nodeId: -1, sumX: 0, sumY: 0, sumZ: 0, count: 0, segUids: new Set() };
      clusters.set(key, c);
      clusterList.push(c);
    }
    c.sumX += x;
    c.sumY += y;
    c.sumZ += z;
    c.count++;
    return c;
  };

  for (const src of sources) {
    const d = src.data;
    for (const st of src.stops) {
      graph.stops.push({ ...st, tileKey: src.key });
    }
    const segs = d.segments;
    const flags = d.segmentFlags;
    for (let i = 0; i < d.segmentCount; i++) {
      const o = i * 8;
      const rank = segs[o + 7];
      if (rank < minRank) continue;
      const ax = segs[o];
      const ay = segs[o + 1];
      const az = segs[o + 2];
      const bx = segs[o + 3];
      const by = segs[o + 4];
      const bz = segs[o + 5];
      const halfW = segs[o + 6];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1.2 || len > 3000 || !Number.isFinite(len)) continue;
      const ref = d.segmentRef[i];
      const obj = src.objects[ref];
      const name = obj && obj.name ? obj.name : null;
      const flag = flags && i < flags.length ? flags[i] : 0;
      const ca = getCluster(ax, ay, az);
      const cb = getCluster(bx, by, bz);
      const raw: RawSeg = {
        uid: segUid++,
        tileKey: src.key,
        segIndex: i,
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        halfW,
        rank,
        flag,
        name,
        aKey: endpointKey(ax, az),
        bKey: endpointKey(bx, bz),
        aNode: -1,
        bNode: -1,
      };
      rawSegs.push(raw);
      ca.segUids.add(raw.uid);
      cb.segUids.add(raw.uid);
    }
  }
  if (!rawSegs.length) return graph;

  // Узлы из кластеров концов
  for (const c of clusterList) {
    const node: GraphNode = {
      id: graph.nodes.length,
      x: c.sumX / c.count,
      y: c.sumY / c.count,
      z: c.sumZ / c.count,
      inLanes: [],
      outLanes: [],
      incidentSegUids: [...c.segUids],
      segmentAxis: new Map(),
      signal: null,
    };
    c.nodeId = node.id;
    graph.nodes.push(node);
  }
  for (const r of rawSegs) {
    r.aNode = clusters.get(r.aKey)!.nodeId;
    r.bNode = clusters.get(r.bKey)!.nodeId;
  }

  // Полосы
  const segLanes = new Map<number, { fwd: number[]; rev: number[] }>();
  for (const r of rawSegs) {
    const dx = r.bx - r.ax;
    const dz = r.bz - r.az;
    const len = Math.hypot(dx, dz);
    const ux = dx / len;
    const uz = dz / len;
    const { lanes: laneCount, laneW } = laneCountForWidth(r.halfW, r.rank);
    const group = { fwd: [] as number[], rev: [] as number[] };
    segLanes.set(r.uid, group);
    const isOneway = r.flag === 1 || r.flag === 2;
    const makeLane = (dir: 1 | -1, li: number): number => {
      const off = laneLateralOffset(li, laneW);
      let sx: number, sy: number, sz: number, ex: number, ey: number, ez: number;
      let ldx: number, ldz: number;
      if (dir === 1) {
        // вправо = (−uz, ux)
        const rx = -uz * off;
        const rz = ux * off;
        sx = r.ax + rx;
        sy = r.ay;
        sz = r.az + rz;
        ex = r.bx + rx;
        ey = r.by;
        ez = r.bz + rz;
        ldx = ux;
        ldz = uz;
      } else {
        const rx = uz * off;
        const rz = -ux * off;
        sx = r.bx + rx;
        sy = r.by;
        sz = r.bz + rz;
        ex = r.ax + rx;
        ey = r.ay;
        ez = r.az + rz;
        ldx = -ux;
        ldz = -uz;
      }
      const lane: Lane = {
        id: graph.lanes.length,
        segUid: r.uid,
        tileKey: r.tileKey,
        segIndex: r.segIndex,
        fromNode: dir === 1 ? r.aNode : r.bNode,
        toNode: dir === 1 ? r.bNode : r.aNode,
        sx,
        sy,
        sz,
        ex,
        ey,
        ez,
        dirX: ldx,
        dirZ: ldz,
        length: Math.hypot(ex - sx, ez - sz),
        laneIndex: li,
        laneCount,
        halfW: r.halfW,
        rank: r.rank,
        name: r.name,
        oneway: isOneway,
        axis: -1,
        stopBack: 4,
        reverseLaneId: -1,
      };
      graph.lanes.push(lane);
      graph.nodes[lane.fromNode].outLanes.push(lane.id);
      graph.nodes[lane.toNode].inLanes.push(lane.id);
      return lane.id;
    };
    if (r.flag !== 2) {
      for (let li = 0; li < laneCount; li++) group.fwd.push(makeLane(1, li));
    }
    if (r.flag !== 1) {
      for (let li = 0; li < laneCount; li++) group.rev.push(makeLane(-1, li));
    }
  }
  for (const [uid, group] of segLanes) {
    graph.laneGroupsBySegment.set(uid, { fwd: group.fwd, rev: group.rev });
    for (const id of group.fwd) {
      const lane = graph.lanes[id];
      if (group.rev.length) {
        const j = Math.min(lane.laneIndex, group.rev.length - 1);
        lane.reverseLaneId = group.rev[j];
      }
    }
    for (const id of group.rev) {
      const lane = graph.lanes[id];
      if (group.fwd.length) {
        const j = Math.min(lane.laneIndex, group.fwd.length - 1);
        lane.reverseLaneId = group.fwd[j];
      }
    }
  }

  // Стоп-линии и светофорные планы
  const segByUid = new Map<number, RawSeg>();
  for (const r of rawSegs) segByUid.set(r.uid, r);
  for (const node of graph.nodes) {
    if (!node.incidentSegUids.length) continue;
    let maxRank = 0;
    let dominantUid = node.incidentSegUids[0];
    let dominantHalf = 0;
    for (const uid of node.incidentSegUids) {
      const r = segByUid.get(uid);
      if (!r) continue;
      if (r.rank > maxRank || (r.rank === maxRank && r.halfW > dominantHalf)) {
        maxRank = r.rank;
        dominantUid = uid;
        dominantHalf = r.halfW;
      }
    }
    const dom = segByUid.get(dominantUid)!;
    // Внешнее направление доминирующего отрезка из узла
    let ox: number, oz: number;
    if (dom.aNode === node.id) {
      ox = dom.bx - dom.ax;
      oz = dom.bz - dom.az;
    } else {
      ox = dom.ax - dom.bx;
      oz = dom.az - dom.bz;
    }
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol;
    oz /= ol;
    const axis0Angle = Math.atan2(oz, ox);

    // Оси примыкающих отрезков и стоп-линии входящих полос
    const axisOfSeg = new Map<number, number>();
    for (const uid of node.incidentSegUids) {
      const r = segByUid.get(uid);
      if (!r) continue;
      let dx = r.bx - r.ax;
      let dz = r.bz - r.az;
      // направление наружу из узла для классификации не важно (линия), но вычислим корректно
      if (r.aNode !== node.id) {
        dx = -dx;
        dz = -dz;
      }
      const ang = Math.atan2(dz, dx);
      const sameAxis = lineAngleDiff(ang, axis0Angle) <= (35 * Math.PI) / 180;
      axisOfSeg.set(uid, sameAxis ? 0 : 1);
    }

    let hasAxis0 = false;
    let hasAxis1 = false;
    for (const laneId of node.inLanes) {
      const lane = graph.lanes[laneId];
      const own = segByUid.get(lane.segUid);
      let otherMaxCasing = 0;
      for (const uid of node.incidentSegUids) {
        if (uid === lane.segUid) continue;
        const r = segByUid.get(uid);
        if (!r) continue;
        const casing = r.halfW + (r.halfW * 2 >= 6 ? 0.75 : 0.45);
        if (casing > otherMaxCasing) otherMaxCasing = casing;
      }
      const ownCasing = own ? own.halfW + (own.halfW * 2 >= 6 ? 0.75 : 0.45) : 4;
      const base = otherMaxCasing > 0 ? otherMaxCasing : ownCasing;
      const rawStop = base + 4.6;
      lane.stopBack = Math.min(Math.max(rawStop, 1.2), Math.max(1.0, lane.length - 0.4));
      const ax = axisOfSeg.get(lane.segUid) ?? 1;
      if (ax === 0) hasAxis0 = true;
      else hasAxis1 = true;
    }
    if (node.incidentSegUids.length >= 3 && hasAxis0 && hasAxis1) {
      const cycle = node.inLanes.length >= 12 ? 28 : 24;
      const green = cycle * SIGNAL_GREEN_FRAC;
      const yellow = cycle * SIGNAL_YELLOW_FRAC;
      const allRed = cycle * SIGNAL_ALLRED_FRAC;
      const h = Math.abs(Math.sin(node.x * 0.0131 + node.z * 0.0177) * 43758.5453) % 1;
      node.signal = { cycle, offset: h * cycle, green, yellow, allRed };
      for (const [uid, ax] of axisOfSeg) node.segmentAxis.set(uid, ax);
      for (const laneId of node.inLanes) {
        const lane = graph.lanes[laneId];
        lane.axis = axisOfSeg.get(lane.segUid) ?? 1;
      }
    } else {
      node.signal = null;
      node.segmentAxis.clear();
      for (const laneId of node.inLanes) graph.lanes[laneId].axis = -1;
    }
  }

  return graph;
}

/**
 * Представители следующих направлений из узла для полосы (по одному представителю полосы
 * на каждый исходящий физический отрезок, без разворота; разворот — только в тупике).
 * Нужны для маршрутизации (Dijkstra) и связности.
 */
export function nextRepresentativeLanes(graph: LaneGraph, laneId: number): { laneId: number; kind: TurnKind }[] {
  const lane = graph.lanes[laneId];
  const node = graph.nodes[lane.toNode];
  const out: { laneId: number; kind: TurnKind }[] = [];
  const seenSeg = new Set<number>();
  let hasNonUturn = false;
  for (const oid of node.outLanes) {
    const cand = graph.lanes[oid];
    if (cand.segUid === lane.segUid) continue; // разворот на том же отрезке исключён из обычных
    if (seenSeg.has(cand.segUid)) continue;
    seenSeg.add(cand.segUid);
    const kind = turnAngleFromTo(lane, cand);
    hasNonUturn = true;
    // представитель: крайняя правая полоса для правого поворота, крайняя левая для левого,
    // для прямого — ближайшая к текущей полосе
    const group = graph.laneGroupsBySegment.get(cand.segUid);
    const dirGroup = group ? (group.fwd.includes(cand.id) ? group.fwd : group.rev) : [];
    const list = dirGroup.length ? dirGroup : node.outLanes.filter((id) => graph.lanes[id].segUid === cand.segUid);
    if (!list.length) continue;
    const li = Math.max(0, Math.min(list.length - 1, pickLaneIndexForTurn(lane.laneIndex, list.length, kind)));
    out.push({ laneId: list[li], kind });
  }
  if (!hasNonUturn && lane.reverseLaneId >= 0) {
    const rev = graph.lanes[lane.reverseLaneId];
    if (node.outLanes.includes(rev.id)) out.push({ laneId: rev.id, kind: 'uturn' });
  }
  return out;
}

/** Выбор индекса полосы в целевом направлении: прямо — та же, направо — правее, налево — левее. */
export function pickLaneIndexForTurn(currentLaneIndex: number, targetCount: number, kind: TurnKind): number {
  if (targetCount <= 1) return 0;
  if (kind === 'right') return targetCount - 1;
  if (kind === 'left') return 0;
  return Math.max(0, Math.min(targetCount - 1, currentLaneIndex - 1));
}

/**
 * Выбор следующей полосы на перекрёстке/развилке (для автомобилей).
 * rng возвращает [0,1). Возвращает id полосы или −1, если продолжения нет.
 */
export function chooseNextLane(graph: LaneGraph, laneId: number, rng: () => number): number {
  const lane = graph.lanes[laneId];
  if (!lane) return -1;
  const node = graph.nodes[lane.toNode];
  if (!node) return -1;

  // Группируем исходящие полосы по физическому отрезку
  const groups = new Map<number, Lane[]>();
  for (const oid of node.outLanes) {
    const cand = graph.lanes[oid];
    let arr = groups.get(cand.segUid);
    if (!arr) {
      arr = [];
      groups.set(cand.segUid, arr);
    }
    arr.push(cand);
  }

  interface Option {
    group: Lane[];
    kind: TurnKind;
    weight: number;
  }
  const options: Option[] = [];
  let uturnGroup: Lane[] | null = null;
  for (const [segUid, group] of groups) {
    if (segUid === lane.segUid) {
      // полосы того же отрезка, исходящие из узла, — разворот
      uturnGroup = group;
      continue;
    }
    const kind = turnAngleFromTo(lane, group[0]);
    if (kind === 'uturn') continue;
    const weight = kind === 'straight' ? 0.6 : kind === 'right' ? 0.22 : 0.18;
    options.push({ group, kind, weight });
  }
  if (!options.length && uturnGroup) {
    options.push({ group: uturnGroup, kind: 'uturn', weight: 1 });
  }
  if (!options.length) return -1;

  let total = 0;
  for (const o of options) total += o.weight;
  let r = rng() * total;
  let chosen = options[options.length - 1];
  for (const o of options) {
    r -= o.weight;
    if (r <= 0) {
      chosen = o;
      break;
    }
  }
  // Внутри группы — выбор полосы по типу поворота
  chosen.group.sort((a, b) => a.laneIndex - b.laneIndex);
  const idx = pickLaneIndexForTurn(lane.laneIndex, chosen.group.length, chosen.kind);
  return chosen.group[Math.max(0, Math.min(chosen.group.length - 1, idx))].id;
}

/** Точка на кривой/полосе для отрисовки: интерполяция по накопленной длине. */
export function sampleConnector(conn: TurnConnector, s: number): { x: number; y: number; z: number; tx: number; tz: number } {
  const { x, y, z, cum, length } = conn;
  const n = x.length;
  const d = Math.max(0, Math.min(length, s));
  let i = 1;
  while (i < n - 1 && cum[i] < d) i++;
  const s0 = cum[i - 1];
  const s1 = cum[i];
  const f = s1 > s0 ? (d - s0) / (s1 - s0) : 0;
  return {
    x: x[i - 1] + (x[i] - x[i - 1]) * f,
    y: y[i - 1] + (y[i] - y[i - 1]) * f,
    z: z[i - 1] + (z[i] - z[i - 1]) * f,
    tx: x[i] - x[i - 1],
    tz: z[i] - z[i - 1],
  };
}
