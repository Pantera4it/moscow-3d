/**
 * D4: построение маршрутов по загруженной дорожной сети (пешком, на автомобиле) и по
 * справочной сети метро legacy. Чистый TypeScript, без Three.js/Cesium/DOM.
 *
 * Честные ограничения:
 *  - пеший и автомобильный маршруты строятся только в пределах загруженного графа
 *    (отображаемые z14-тайлы вокруг обзора), без пробок и расписаний;
 *  - маршрут метро использует справочные координаты станций legacy (приближённые),
 *    пересадки — по совпадению названий станций, пеший подход/отход — по прямой;
 *  - наземный общественный транспорт (автобус/трамвай) достоверно не строится:
 *    официальных маршрутов/расписаний в проекте нет.
 */
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal, threeLocalToGeodetic } from '../../three/GeoMath';
import type { MetroFile } from '../../world/types';
import type { Lane, LaneGraph } from './graph';
import { buildPedNetwork } from './pedestrianSim';

export type RouteMode = 'walk' | 'car' | 'metro' | 'surface';

export interface RoutePathPoint {
  lat: number;
  lon: number;
}

export interface RouteResultView {
  ok: boolean;
  mode: RouteMode;
  title: string;
  fromLabel: string;
  toLabel: string;
  distanceM: number;
  durationMin: number;
  steps: string[];
  warnings: string[];
  path: RoutePathPoint[];
  color: string;
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function local(lat: number, lon: number): { x: number; z: number } {
  const p = geodeticToThreeLocal(lat, lon, 0, GEO_ANCHOR);
  return { x: p.x, z: p.z };
}

function toLatLon(x: number, z: number): RoutePathPoint {
  const g = threeLocalToGeodetic({ x, y: 0, z }, GEO_ANCHOR);
  return { lat: g.lat, lon: g.lon };
}

function normName(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Min-heap для Дейкстры
// ---------------------------------------------------------------------------
class MinHeap {
  private costs: number[] = [];
  private nodes: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(cost: number, node: number): void {
    const c = this.costs;
    const n = this.nodes;
    let i = n.length;
    c.push(cost);
    n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p] <= c[i]) break;
      [c[p], c[i]] = [c[i], c[p]];
      [n[p], n[i]] = [n[i], n[p]];
      i = p;
    }
  }

  pop(): { cost: number; node: number } | null {
    const n = this.nodes;
    if (!n.length) return null;
    const c = this.costs;
    const topCost = c[0];
    const topNode = n[0];
    const lastCost = c.pop()!;
    const lastNode = n.pop()!;
    if (n.length) {
      c[0] = lastCost;
      n[0] = lastNode;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < n.length && c[l] < c[m]) m = l;
        if (r < n.length && c[r] < c[m]) m = r;
        if (m === i) break;
        [c[m], c[i]] = [c[i], c[m]];
        [n[m], n[i]] = [n[i], n[m]];
        i = m;
      }
    }
    return { cost: topCost, node: topNode };
  }
}

interface LaneCandidate {
  lane: Lane;
  t: number;
  distM: number;
  x: number;
  z: number;
}

function laneCandidates(graph: LaneGraph, x: number, z: number, maxDistM: number): LaneCandidate[] {
  const out: LaneCandidate[] = [];
  for (const lane of graph.lanes) {
    const dx = lane.ex - lane.sx;
    const dz = lane.ez - lane.sz;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((x - lane.sx) * dx + (z - lane.sz) * dz) / l2));
    const px = lane.sx + dx * t;
    const pz = lane.sz + dz * t;
    const distM = Math.hypot(x - px, z - pz);
    if (distM <= maxDistM) out.push({ lane, t, distM, x: px, z: pz });
  }
  out.sort((a, b) => a.distM - b.distM || a.lane.id - b.lane.id);
  return out.slice(0, 12);
}

function errorResult(
  mode: RouteMode,
  title: string,
  fromLabel: string,
  toLabel: string,
  warnings: string[],
): RouteResultView {
  return {
    ok: false,
    mode,
    title,
    fromLabel,
    toLabel,
    distanceM: 0,
    durationMin: 0,
    steps: [],
    warnings,
    path: [],
    color: mode === 'car' ? '#ff9d4d' : mode === 'metro' ? '#4da3ff' : '#54d67a',
  };
}

// ---------------------------------------------------------------------------
// Автомобильный маршрут по LaneGraph (односторонние улицы и связность полос учтены)
// ---------------------------------------------------------------------------

export function routeByCar(
  graph: LaneGraph,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  labels: { from?: string; to?: string } = {},
): RouteResultView {
  const fromLabel = labels.from ?? `${fromLat.toFixed(5)}, ${fromLon.toFixed(5)}`;
  const toLabel = labels.to ?? `${toLat.toFixed(5)}, ${toLon.toFixed(5)}`;
  const title = 'Маршрут на автомобиле';
  const warnings: string[] = [];
  const s = local(fromLat, fromLon);
  const g = local(toLat, toLon);
  const startCands = laneCandidates(graph, s.x, s.z, 350);
  const goalCands = laneCandidates(graph, g.x, g.z, 350);
  if (!startCands.length || !goalCands.length) {
    return errorResult('car', title, fromLabel, toLabel, [
      'Точка старта или финиша находится вне загруженной дорожной сети (дальше ~350 м от полос; z14-тайлы вокруг обзора). Приблизьте камеру к нужному району или выберите точки в загруженной зоне.',
    ]);
  }

  // Прямой случай: старт и финиш на одной полосе в правильном направлении
  let direct: { lane: Lane; t0: number; t1: number; cost: number } | null = null;
  for (const sc of startCands) {
    for (const gc of goalCands) {
      if (sc.lane.id !== gc.lane.id) continue;
      if (gc.t < sc.t) continue;
      const cost = sc.distM + gc.distM + (gc.t - sc.t) * sc.lane.length;
      if (!direct || cost < direct.cost) direct = { lane: sc.lane, t0: sc.t, t1: gc.t, cost };
    }
  }

  let bestCost = direct ? direct.cost : Infinity;
  let bestGoalLane: LaneCandidate | null = null;
  let prev: ({ fromNode: number; laneId: number; isStart: boolean } | null)[] = [];
  let startNodeIds: number[] = [];

  if (!direct || direct.cost > 600) {
    const n = graph.nodes.length;
    const dist = new Float64Array(n);
    dist.fill(Infinity);
    prev = new Array(n).fill(null);
    const heap = new MinHeap();
    for (const sc of startCands) {
      const node = sc.lane.toNode;
      const c = sc.distM + (1 - sc.t) * sc.lane.length;
      if (c < dist[node]) {
        dist[node] = c;
        prev[node] = { fromNode: -1, laneId: sc.lane.id, isStart: true };
        heap.push(c, node);
      }
    }
    while (heap.size) {
      const top = heap.pop()!;
      const u = top.node;
      if (top.cost > dist[u] + 1e-6) continue;
      if (top.cost > bestCost) break;
      const node = graph.nodes[u];
      for (const laneId of node.outLanes) {
        const lane = graph.lanes[laneId];
        if (!lane) continue;
        const isUturnBack = prev[u] && prev[u]!.laneId >= 0 && graph.lanes[prev[u]!.laneId]?.segUid === lane.segUid;
        const penalty = isUturnBack ? 40 : 0;
        const nc = dist[u] + lane.length + penalty;
        const v = lane.toNode;
        if (nc < dist[v] - 1e-6) {
          dist[v] = nc;
          prev[v] = { fromNode: u, laneId, isStart: false };
          heap.push(nc, v);
        }
      }
    }
    // финиш: доходим до fromNode полосы финиша и проезжаем её часть t
    bestGoalLane = null;
    bestCost = direct ? direct.cost : Infinity;
    for (const gc of goalCands) {
      const base = dist[gc.lane.fromNode];
      if (!Number.isFinite(base)) continue;
      const c = base + gc.distM + gc.t * gc.lane.length;
      if (c < bestCost) {
        bestCost = c;
        bestGoalLane = gc;
      }
    }
    if (bestGoalLane) {
      // собираем цепочку полос
      const chain: number[] = [];
      let u = bestGoalLane.lane.fromNode;
      let guard = 0;
      let ok = true;
      while (guard++ < 100000) {
        const info = prev[u];
        if (!info) {
          ok = false;
          break;
        }
        chain.push(info.laneId);
        if (info.isStart) break;
        u = info.fromNode;
      }
      if (!ok) {
        bestGoalLane = null;
        bestCost = Infinity;
      } else {
        chain.reverse();
        // строим полилинию
        const localPts: { x: number; z: number }[] = [{ x: s.x, z: s.z }];
        const firstId = chain[0];
        const lastId = chain[chain.length - 1];
        let chainOk = true;
        for (const laneId of chain) {
          const lane = graph.lanes[laneId];
          if (!lane) {
            chainOk = false;
            break;
          }
          const t0 = laneId === firstId ? (startCands.find((c) => c.lane.id === laneId)?.t ?? 0) : 0;
          const t1 = laneId === lastId ? bestGoalLane.t : 1;
          const a = Math.max(0, Math.min(1, t0));
          const b = Math.max(0, Math.min(1, t1));
          if (b >= a) {
            localPts.push({ x: lane.sx + (lane.ex - lane.sx) * a, z: lane.sz + (lane.ez - lane.sz) * a });
            localPts.push({ x: lane.sx + (lane.ex - lane.sx) * b, z: lane.sz + (lane.ez - lane.sz) * b });
          }
        }
        localPts.push({ x: g.x, z: g.z });
        if (!chainOk) return errorResult('car', title, fromLabel, toLabel, ['Не удалось восстановить автомобильный маршрут по графу.']);
        // расстояние по полилинии
        let distM = 0;
        for (let i = 1; i < localPts.length; i++) {
          distM += Math.hypot(localPts[i].x - localPts[i - 1].x, localPts[i].z - localPts[i - 1].z);
        }
        const durationMin = distM / 8.3 / 60 + chain.length * 0.04;
        warnings.push('Маршрут построен по загруженной дорожной сети OSM (полосы, односторонние улицы); без учёта пробок, расписания светофоров и времени ожидания.');
        warnings.push(`Подъезд от точки старта и к финишу показан по прямой до ближайшей полосы (${Math.round(startCands[0].distM)} м + ${Math.round(bestGoalLane.distM)} м); это не настоящие внутриквартальные проезды.`);
        return {
          ok: true,
          mode: 'car',
          title,
          fromLabel,
          toLabel,
          distanceM: Math.round(distM),
          durationMin: Math.round(durationMin * 10) / 10,
          steps: [
            `Старт: ближайшая полоса в ${Math.round(startCands[0].distM)} м от точки`,
            `Движение по дорожной сети OSM: ${chain.length} участков полос`,
            `Финиш: ${Math.round(bestGoalLane.distM)} м от полосы до точки`,
          ],
          warnings,
          path: localPts.map((p) => toLatLon(p.x, p.z)),
          color: '#ff9d4d',
        };
      }
    }
  }

  if (direct) {
    const lane = direct.lane;
    const localPts: { x: number; z: number }[] = [
      { x: s.x, z: s.z },
      { x: lane.sx + (lane.ex - lane.sx) * direct.t0, z: lane.sz + (lane.ez - lane.sz) * direct.t0 },
      { x: lane.sx + (lane.ex - lane.sx) * direct.t1, z: lane.sz + (lane.ez - lane.sz) * direct.t1 },
      { x: g.x, z: g.z },
    ];
    let distM = 0;
    for (let i = 1; i < localPts.length; i++) distM += Math.hypot(localPts[i].x - localPts[i - 1].x, localPts[i].z - localPts[i - 1].z);
    warnings.push('Маршрут по одной полосе в пределах загруженной сети; без учёта пробок и светофоров.');
    warnings.push('Подъезд от точки старта и к финишу показан по прямой до ближайшей полосы; это не настоящие внутриквартальные проезды.');
    return {
      ok: true,
      mode: 'car',
      title,
      fromLabel,
      toLabel,
      distanceM: Math.round(distM),
      durationMin: Math.round((distM / 8.3 / 60) * 10) / 10,
      steps: ['Старт и финиш на одной полосе (прямое движение)', `Длина участка ≈ ${Math.round(distM)} м`],
      warnings,
      path: localPts.map((p) => toLatLon(p.x, p.z)),
      color: '#ff9d4d',
    };
  }
  void startNodeIds;
  return errorResult('car', title, fromLabel, toLabel, [
    'Связный автомобильный маршрут по загруженной сети не найден (возможно, точки в разных несвязанных фрагментах тайлов или мешают односторонние улицы). Приблизьте/сдвиньте камеру, чтобы догрузить тайлы, или выберите точки ближе.',
  ]);
}

// ---------------------------------------------------------------------------
// Пеший маршрут по тротуарной сети, построенной из LaneGraph
// ---------------------------------------------------------------------------

export function routeWalking(
  graph: LaneGraph,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  labels: { from?: string; to?: string } = {},
): RouteResultView {
  const fromLabel = labels.from ?? `${fromLat.toFixed(5)}, ${fromLon.toFixed(5)}`;
  const toLabel = labels.to ?? `${toLat.toFixed(5)}, ${toLon.toFixed(5)}`;
  const title = 'Пеший маршрут';
  const net = buildPedNetwork(graph);
  const s = local(fromLat, fromLon);
  const g = local(toLat, toLon);
  const edges = net.edges;
  if (!edges.length) return errorResult('walk', title, fromLabel, toLabel, ['Пешеходная сеть не загружена (нет отображаемых z14-тайлов).']);

  interface Snap {
    edgeId: number;
    end: 0 | 1; // 0 — начало тротуара (a + trimA), 1 — конец (b − trimB)
    x: number;
    z: number;
    distToPoint: number;
  }
  const snapTo = (x: number, z: number): Snap[] => {
    const out: Snap[] = [];
    for (const e of edges) {
      const ax = e.ax + e.ux * e.trimA;
      const az = e.az + e.uz * e.trimA;
      const bx = e.bx - e.ux * e.trimB;
      const bz = e.bz - e.uz * e.trimB;
      const dA = Math.hypot(x - ax, z - az);
      if (dA <= 420) out.push({ edgeId: e.id, end: 0, x: ax, z: az, distToPoint: dA });
      const dB = Math.hypot(x - bx, z - bz);
      if (dB <= 420) out.push({ edgeId: e.id, end: 1, x: bx, z: bz, distToPoint: dB });
    }
    out.sort((a, b) => a.distToPoint - b.distToPoint || a.edgeId - b.edgeId);
    return out.slice(0, 8);
  };

  const starts = snapTo(s.x, s.z);
  const goals = snapTo(g.x, g.z);
  if (!starts.length || !goals.length) {
    return errorResult('walk', title, fromLabel, toLabel, [
      'Точка старта или финиша слишком далеко от загруженной уличной/тротуарной сети (более ~400 м). Приблизьте камеру к нужному району.',
    ]);
  }
  const N = graph.nodes.length;
  const S = N;
  const G = N + 1;
  const V = N + 2;
  const dist = new Float64Array(V).fill(Infinity);
  const prevEdge: { edgeId: number; from: number; to: number; forward: boolean }[] = new Array(V).fill(null as never);
  const adj: { to: number; cost: number; edgeId: number; forward: boolean }[][] = Array.from({ length: V }, () => []);
  for (const e of edges) {
    const w = Math.max(0.5, e.len - e.trimA - e.trimB);
    adj[e.aNode].push({ to: e.bNode, cost: w, edgeId: e.id, forward: true });
    adj[e.bNode].push({ to: e.aNode, cost: w, edgeId: e.id, forward: false });
  }
  for (const st of starts) {
    const d = Math.hypot(st.x - s.x, st.z - s.z);
    adj[S].push({ to: st.end === 0 ? edges[st.edgeId].aNode : edges[st.edgeId].bNode, cost: d, edgeId: -1, forward: true });
  }
  for (const gl of goals) {
    const node = gl.end === 0 ? edges[gl.edgeId].aNode : edges[gl.edgeId].bNode;
    const d = Math.hypot(gl.x - g.x, gl.z - g.z);
    adj[node].push({ to: G, cost: d, edgeId: -2, forward: true });
  }
  dist[S] = 0;
  const heap = new MinHeap();
  heap.push(0, S);
  while (heap.size) {
    const top = heap.pop()!;
    const u = top.node;
    if (top.cost > dist[u] + 1e-6) continue;
    if (u === G) break;
    for (const e of adj[u]) {
      const nc = dist[u] + e.cost;
      if (nc < dist[e.to] - 1e-6) {
        dist[e.to] = nc;
        prevEdge[e.to] = { edgeId: e.edgeId, from: u, to: e.to, forward: e.forward };
        heap.push(nc, e.to);
      }
    }
  }
  if (!Number.isFinite(dist[G])) {
    return errorResult('walk', title, fromLabel, toLabel, [
      'Пеший маршрут по загруженной сети не найден (фрагменты тротуаров не связаны между собой в загруженных тайлах). Попробуйте точки ближе к одной улице или догрузите соседние тайлы.',
    ]);
  }
  // восстановление последовательности рёбер
  const chain: { edgeId: number; forward: boolean; fromNode: number; toNode: number }[] = [];
  let cur = G;
  let guard = 0;
  while (cur !== S && guard++ < 100000) {
    const pe = prevEdge[cur];
    if (!pe) break;
    if (pe.edgeId >= 0) chain.push({ edgeId: pe.edgeId, forward: pe.forward, fromNode: pe.from, toNode: cur });
    cur = pe.from;
  }
  chain.reverse();
  const localPts: { x: number; z: number }[] = [{ x: s.x, z: s.z }];
  for (const c of chain) {
    const e = edges[c.edgeId];
    const ax = e.ax + e.ux * e.trimA;
    const az = e.az + e.uz * e.trimA;
    const bx = e.bx - e.ux * e.trimB;
    const bz = e.bz - e.uz * e.trimB;
    const off = Math.max(0.5, e.sideOffset) * 0.75;
    const rx = -e.uz;
    const rz = e.ux;
    if (c.forward) {
      localPts.push({ x: ax + rx * off, z: az + rz * off });
      localPts.push({ x: bx + rx * off, z: bz + rz * off });
    } else {
      localPts.push({ x: bx - rx * off, z: bz - rz * off });
      localPts.push({ x: ax - rx * off, z: az - rz * off });
    }
  }
  localPts.push({ x: g.x, z: g.z });
  let distM = 0;
  for (let i = 1; i < localPts.length; i++) distM += Math.hypot(localPts[i].x - localPts[i - 1].x, localPts[i].z - localPts[i - 1].z);
  const durationMin = distM / 1.33 / 60;
  return {
    ok: true,
    mode: 'walk',
    title,
    fromLabel,
    toLabel,
    distanceM: Math.round(distM),
    durationMin: Math.round(durationMin * 10) / 10,
    steps: [
      `Старт: переход к ближайшему тротуару (${Math.round(Math.hypot(starts[0].x - s.x, starts[0].z - s.z))} м)`,
      `Движение по тротуарам вдоль улиц: ${chain.length} участков`,
      `Финиш: ${Math.round(Math.hypot(goals[0].x - g.x, goals[0].z - g.z))} м до точки`,
    ],
    warnings: ['Пеший маршрут — по процедурной тротуарной сети вдоль реальных улиц OSM в пределах загруженных z14-тайлов; переходы через перекрёстки упрощены (движение по краю проезжей части), время — оценка при скорости ~4.8 км/ч.'],
    path: localPts.map((p) => toLatLon(p.x, p.z)),
    color: '#54d67a',
  };
}

// ---------------------------------------------------------------------------
// Маршрут на метро + пешком (справочная сеть метро legacy)
// ---------------------------------------------------------------------------

export function routeByMetro(
  metro: MetroFile,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  labels: { from?: string; to?: string } = {},
): RouteResultView {
  const fromLabel = labels.from ?? `${fromLat.toFixed(5)}, ${fromLon.toFixed(5)}`;
  const toLabel = labels.to ?? `${toLat.toFixed(5)}, ${toLon.toFixed(5)}`;
  const title = 'Маршрут на метро (с пешими подходами)';

  interface StationNode {
    key: string;
    name: string;
    lat: number;
    lon: number;
    lines: string[];
  }
  const nodes = new Map<string, StationNode>();
  const lineList: { ref: string; name: string; stations: string[] }[] = [];
  for (const line of metro.lines) {
    const meta = metro.lineFix[line.ref] ?? metro.lineMeta[line.ref] ?? { name: `Линия ${line.ref}`, color: 0x8a94a6 };
    const names: string[] = [];
    for (const [name, lat, lon] of line.stations) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const key = normName(name);
      let node = nodes.get(key);
      if (!node) {
        node = { key, name, lat, lon, lines: [] };
        nodes.set(key, node);
      }
      if (!node.lines.includes(line.ref)) node.lines.push(line.ref);
      names.push(key);
    }
    lineList.push({ ref: line.ref, name: meta.name, stations: names });
  }
  if (!nodes.size) return errorResult('metro', title, fromLabel, toLabel, ['Справочная сеть метро не загружена.']);

  // ближайшие станции
  const nearestStation = (lat: number, lon: number): { node: StationNode; distM: number } => {
    let best: StationNode | null = null;
    let bestD = Infinity;
    for (const n of nodes.values()) {
      const d = haversineM(lat, lon, n.lat, n.lon);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return { node: best!, distM: bestD };
  };
  const stFrom = nearestStation(fromLat, fromLon);
  const stTo = nearestStation(toLat, toLon);

  // граф станций: рёбра между соседними станциями одной линии
  interface Edge {
    to: string;
    weight: number;
    lineRef: string;
    lineName: string;
    distM: number;
  }
  const adj = new Map<string, Edge[]>();
  for (const k of nodes.keys()) adj.set(k, []);
  for (const line of lineList) {
    for (let i = 0; i + 1 < line.stations.length; i++) {
      const a = nodes.get(line.stations[i]);
      const b = nodes.get(line.stations[i + 1]);
      if (!a || !b || a.key === b.key) continue;
      const d = haversineM(a.lat, a.lon, b.lat, b.lon) * 1.12;
      const w = d + 450; // ~стоянка/разгон, чтобы предпочитать меньше перегонов
      adj.get(a.key)!.push({ to: b.key, weight: w, lineRef: line.ref, lineName: line.name, distM: d });
      adj.get(b.key)!.push({ to: a.key, weight: w, lineRef: line.ref, lineName: line.name, distM: d });
    }
  }

  // Пересадки между станциями с разными названиями, но расположенными рядом (≈ до 450 м по
  // приближённым координатам legacy): так связываются узлы вроде «Охотный Ряд» — «Театральная».
  const stationList = [...nodes.values()];
  const TRANSFER_RADIUS_M = 450;
  for (let i = 0; i < stationList.length; i++) {
    for (let j = i + 1; j < stationList.length; j++) {
      const a = stationList[i];
      const b = stationList[j];
      if (a.lines.some((l) => b.lines.includes(l))) continue;
      const d = haversineM(a.lat, a.lon, b.lat, b.lon);
      if (d > TRANSFER_RADIUS_M) continue;
      const w = d + 300;
      adj.get(a.key)!.push({ to: b.key, weight: w, lineRef: '', lineName: 'пересадка', distM: d });
      adj.get(b.key)!.push({ to: a.key, weight: w, lineRef: '', lineName: 'пересадка', distM: d });
    }
  }

  // Дейкстра между станциями (узлы с одинаковым названием объединены)
  const ids = [...nodes.keys()];
  const idx = new Map(ids.map((k, i) => [k, i]));
  const N = ids.length;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Array<{ from: number; lineRef: string; lineName: string; distM: number } | null>(N).fill(null);
  const sIdx = idx.get(stFrom.node.key)!;
  const tIdx = idx.get(stTo.node.key)!;
  dist[sIdx] = 0;
  const heap = new MinHeap();
  heap.push(0, sIdx);
  while (heap.size) {
    const top = heap.pop()!;
    if (top.cost > dist[top.node] + 1e-6) continue;
    if (top.node === tIdx) break;
    const key = ids[top.node];
    for (const e of adj.get(key) ?? []) {
      const v = idx.get(e.to);
      if (v === undefined) continue;
      const nc = top.cost + e.weight;
      if (nc < dist[v] - 1e-6) {
        dist[v] = nc;
        prev[v] = { from: top.node, lineRef: e.lineRef, lineName: e.lineName, distM: e.distM };
        heap.push(nc, v);
      }
    }
  }
  if (!Number.isFinite(dist[tIdx])) {
    return errorResult('metro', title, fromLabel, toLabel, ['Связный маршрут по справочной сети метро не найден (возможно, станции на разных не связанных линиях в справочнике).']);
  }
  const chain: { node: StationNode; lineName: string; lineRef: string; distM: number }[] = [];
  let cur = tIdx;
  let guard = 0;
  while (cur !== sIdx && guard++ < 10000) {
    const p = prev[cur];
    if (!p) break;
    chain.push({ node: nodes.get(ids[cur])!, lineName: p.lineName, lineRef: p.lineRef, distM: p.distM });
    cur = p.from;
  }
  chain.reverse();
  // группируем по линиям для шагов
  const steps: string[] = [];
  steps.push(`Пешком до станции «${stFrom.node.name}» ≈ ${Math.round(stFrom.distM)} м (по прямой, ориентировочно)`);
  let lastLine = '';
  let lastLineName = '';
  let segmentStations: string[] = [stFrom.node.name];
  for (const c of chain) {
    if (c.lineRef === '') {
      if (lastLine !== '' && segmentStations.length > 1) {
        steps.push(`Линия «${lastLineName || lastLine}»: ${segmentStations.join(' → ')}`);
      }
      steps.push(
        `Пересадка: ${segmentStations[segmentStations.length - 1] ?? stFrom.node.name} → ${c.node.name} (≈ ${Math.round(c.distM)} м, приближённо)`,
      );
      segmentStations = [c.node.name];
      lastLine = '';
      lastLineName = '';
      continue;
    }
    if (c.lineRef !== lastLine && lastLine !== '') {
      steps.push(`Линия «${lastLineName || lastLine}»: ${segmentStations.join(' → ')}`);
      segmentStations = [segmentStations[segmentStations.length - 1]];
    }
    lastLine = c.lineRef;
    lastLineName = c.lineName;
    segmentStations.push(c.node.name);
  }
  if (segmentStations.length > 1) {
    steps.push(`Линия «${lastLineName || lastLine}»: ${segmentStations.join(' → ')}`);
  }
  steps.push(`Пешком от станции «${stTo.node.name}» ≈ ${Math.round(stTo.distM)} м (по прямой, ориентировочно)`);
  const metroDist = chain.reduce((s, c) => s + c.distM, 0);
  const totalDist = stFrom.distM + metroDist + stTo.distM;
  const walkMin = (stFrom.distM + stTo.distM) / 1.33 / 60;
  const metroMin = metroDist / 11.1 / 60 + chain.length * 0.6;
  const durationMin = walkMin + metroMin;

  const path: RoutePathPoint[] = [{ lat: fromLat, lon: fromLon }, { lat: stFrom.node.lat, lon: stFrom.node.lon }];
  for (const c of chain) {
    path.push({ lat: c.node.lat, lon: c.node.lon });
  }
  path.push({ lat: toLat, lon: toLon });
  const linesUsed = [...new Set(chain.map((c) => c.lineName))];
  return {
    ok: true,
    mode: 'metro',
    title,
    fromLabel,
    toLabel,
    distanceM: Math.round(totalDist),
    durationMin: Math.round(durationMin * 10) / 10,
    steps,
    warnings: [
      'Маршрут по справочной сети метро legacy: координаты и глубины станций приближённые; пересадки — по совпадению названий и близости станций (≈ до 450 м); расписание и время ожидания не учитываются (оценка времени условная).',
      `Пешие подход и отход (${Math.round(stFrom.distM)} м + ${Math.round(stTo.distM)} м) показаны по прямой, а не по улицам.`,
      'Официальных маршрутов и расписаний наземного общественного транспорта (автобус, трамвай) в проекте нет — этот маршрут использует только метро и пешую оценку.',
    ],
    path,
    color: '#4da3ff',
  };
}

/** Наземный общественный транспорт: честно недоступен без официальных маршрутов/расписаний. */
export function routeSurfaceUnavailable(fromLabel: string, toLabel: string): RouteResultView {
  return errorResult(
    'surface',
    'Наземный общественный транспорт',
    fromLabel,
    toLabel,
    [
      'Достоверный маршрут на наземном общественном транспорте (автобус/электробус/трамвай) построить нельзя: в проекте нет официальных маршрутов и расписаний (GTFS и т.п.).',
      'В D3 есть только процедурные симуляционные маршруты автобусов/электробусов вокруг камеры и трамвайные линии по реальным путям — они не образуют достоверную маршрутную сеть для произвольных точек A–B.',
      'Доступные режимы: «Пешком», «Автомобиль» (по дорожной сети OSM) и «Метро + пешком» (по справочной сети метро).',
    ],
  );
}
