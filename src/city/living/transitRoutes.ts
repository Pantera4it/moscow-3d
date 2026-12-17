/**
 * Построение симуляционных маршрутов наземного общественного транспорта (D3).
 *
 * ВАЖНО: это НЕ официальные маршруты Москвы. Достоверных данных о маршрутах (GTFS и т.п.)
 * в проекте нет, поэтому маршруты строятся процедурно: случайное блуждание по реальному графу
 * улиц (с предпочтением главных и прямых направлений) с привязкой реальных остановок
 * из POI OpenStreetMap (bus_stop), лежащих вдоль выбранного пути. В интерфейсе и карточках
 * такие маршруты явно помечаются как симуляционные (TransitRoute.simulation = true).
 */
import { nextRepresentativeLanes, type LaneGraph, type TurnKind } from './graph';
import type { TransitRoute, TransitRouteStep } from './trafficSim';

export interface BusRouteOptions {
  maxRoutes: number;
  /** Желаемая длина маршрута в одну сторону, м. */
  targetLengthM?: number;
  seed?: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StopProjection {
  stopIdx: number;
  name: string;
  stepIndex: number;
  s: number;
  cumAlong: number;
  distM: number;
}

/** Строит до maxRoutes симуляционных автобусных/электробусных маршрутов. */
export function buildSimulatedBusRoutes(graph: LaneGraph, opts: BusRouteOptions): TransitRoute[] {
  const targetLengthM = opts.targetLengthM ?? 2800;
  const baseSeed = (opts.seed ?? 0x51ed270b) >>> 0;
  const routes: TransitRoute[] = [];

  interface StopInfo {
    x: number;
    z: number;
    name: string;
    used: boolean;
  }
  const stops: StopInfo[] = [];
  for (let i = 0; i < graph.stops.length; i++) {
    const st = graph.stops[i];
    if (st.kind !== 'bus') continue;
    if (Math.hypot(st.x - graph.centerX, st.z - graph.centerZ) > graph.radiusM + 60) continue;
    stops.push({ x: st.x, z: st.z, name: st.name && st.name.trim() ? st.name.trim() : `Остановка ${stops.length + 1}`, used: false });
  }
  if (stops.length < 3) return routes;

  for (let r = 0; r < opts.maxRoutes; r++) {
    const rng = mulberry32(baseSeed + r * 7919 + 13);
    const built = tryBuildRoute(graph, stops, rng, targetLengthM, r, routes.length);
    if (built) {
      routes.push(built);
      // Отмечаем использованные остановки (по имени/координатам), чтобы маршруты различались
      for (const n of built.stopNames) {
        const s = stops.find((st) => st.name === n && !st.used);
        if (s) s.used = true;
      }
    }
  }
  return routes;
}

function tryBuildRoute(
  graph: LaneGraph,
  stops: { x: number; z: number; name: string; used: boolean }[],
  rng: () => number,
  targetLengthM: number,
  routeIndex: number,
  existingCount: number,
): TransitRoute | null {
  const kind: 'bus' | 'electrobus' = routeIndex % 2 === 0 ? 'bus' : 'electrobus';
  for (let attempt = 0; attempt < 10; attempt++) {
    // Стартовая остановка (сначала неиспользованные)
    const unused = stops.filter((s) => !s.used);
    const pool = unused.length >= 2 ? unused : stops;
    const seedStop = pool[Math.floor(rng() * pool.length)];
    const near = graph.nearestLane(seedStop.x, seedStop.z, 32, { minRank: 4 });
    if (!near) continue;
    let current = near.lane;
    if (current.reverseLaneId < 0) continue; // нужен обратный ход

    const path: number[] = [current.id];
    const visitedSegs = new Set<number>([current.segUid]);
    let totalLen = current.length;
    let guard = 0;
    while (totalLen < targetLengthM && guard++ < 160) {
      const nexts = nextRepresentativeLanes(graph, current.id).filter((n) => {
        if (n.kind === 'uturn') return false;
        const cand = graph.lanes[n.laneId];
        if (cand.reverseLaneId < 0) return false;
        if (visitedSegs.has(cand.segUid)) return false;
        return true;
      });
      if (!nexts.length) break;
      // Веса: главные улицы и прямые направления предпочтительнее
      const weights: number[] = [];
      let totalW = 0;
      for (const n of nexts) {
        const lane = graph.lanes[n.laneId];
        let w = 1;
        if (n.kind === 'straight') w *= 1.25;
        else if (n.kind === 'right') w *= 0.7;
        else if (n.kind === 'left') w *= 0.65;
        if (lane.rank >= 6) w *= 1.6;
        else if (lane.rank === 5) w *= 1.25;
        if (lane.length > 80) w *= 0.6;
        weights.push(w);
        totalW += w;
      }
      let r = rng() * totalW;
      let chosen = nexts[nexts.length - 1];
      for (let i = 0; i < nexts.length; i++) {
        r -= weights[i];
        if (r <= 0) {
          chosen = nexts[i];
          break;
        }
      }
      const nextLane = graph.lanes[chosen.laneId];
      path.push(nextLane.id);
      visitedSegs.add(nextLane.segUid);
      totalLen += nextLane.length;
      current = nextLane;
    }
    if (path.length < 3 || totalLen < 450) continue;

    // Привязка остановок к пути
    const projections: StopProjection[] = [];
    let cum = 0;
    for (let step = 0; step < path.length; step++) {
      const lane = graph.lanes[path[step]];
      const dx = lane.ex - lane.sx;
      const dz = lane.ez - lane.sz;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) {
        cum += lane.length;
        continue;
      }
      for (let si = 0; si < stops.length; si++) {
        const st = stops[si];
        const tRaw = ((st.x - lane.sx) * dx + (st.z - lane.sz) * dz) / l2;
        if (tRaw < 0.02 || tRaw > 0.98) continue;
        const px = lane.sx + dx * tRaw;
        const pz = lane.sz + dz * tRaw;
        const distM = Math.hypot(st.x - px, st.z - pz);
        if (distM > 24) continue;
        projections.push({
          stopIdx: si,
          name: st.name,
          stepIndex: step,
          s: tRaw * lane.length,
          cumAlong: cum + tRaw * lane.length,
          distM,
        });
      }
      cum += lane.length;
    }
    projections.sort((a, b) => a.cumAlong - b.cumAlong);
    const chosenStops: StopProjection[] = [];
    const usedStopIdx = new Set<number>();
    for (const p of projections) {
      if (usedStopIdx.has(p.stopIdx)) continue;
      const prev = chosenStops[chosenStops.length - 1];
      if (prev && p.cumAlong - prev.cumAlong < 140) continue;
      if (prev && prev.stepIndex === p.stepIndex && Math.abs(prev.s - p.s) < 20) continue;
      usedStopIdx.add(p.stopIdx);
      chosenStops.push(p);
    }
    if (chosenStops.length < 2) continue;

    // Прямые шаги
    const forward: TransitRouteStep[] = path.map((laneId) => ({ laneId, stopS: null, stopName: null }));
    for (const p of chosenStops) {
      const st = forward[p.stepIndex];
      if (!st.stopS) {
        st.stopS = Math.min(graph.lanes[st.laneId].length - 1, Math.max(1, p.s));
        st.stopName = p.name;
      }
    }
    // Обратные шаги
    const backward: TransitRouteStep[] = [];
    let ok = true;
    for (let step = path.length - 1; step >= 0; step--) {
      const lane = graph.lanes[path[step]];
      if (lane.reverseLaneId < 0) {
        ok = false;
        break;
      }
      const rev = graph.lanes[lane.reverseLaneId];
      const fwdStep = forward[step];
      let stopS: number | null = null;
      let stopName: string | null = null;
      if (fwdStep.stopS != null) {
        stopS = Math.min(rev.length - 1, Math.max(1, rev.length - fwdStep.stopS));
        stopName = fwdStep.stopName;
      }
      backward.push({ laneId: rev.id, stopS, stopName });
    }
    if (!ok) continue;

    const steps = [...forward, ...backward];
    const stopNames: string[] = [];
    for (const p of chosenStops) {
      if (!stopNames.includes(p.name)) stopNames.push(p.name);
    }
    const label =
      kind === 'bus'
        ? `Симуляционный автобусный маршрут №${existingCount + 1}`
        : `Симуляционный электробусный маршрут №${existingCount + 1}`;
    return {
      id: routeIndex + 1,
      kind,
      label,
      simulation: true,
      forwardStepCount: forward.length,
      steps,
      stopNames,
    };
  }
  return null;
}
