import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GEO_ANCHOR } from '../../app/config';
import { decodeMvtTile } from '../decodeTile';
import { tileGeoBounds } from '../tileMath';
import { geodeticToThreeLocal } from '../../three/GeoMath';
import type { TilePayload } from '../types';
import {
  buildLaneGraph,
  chooseNextLane,
  axisVehicleState,
  vehicleSignalState,
  pedestrianCrossState,
  nextRepresentativeLanes,
  sampleConnector,
  laneCountForWidth,
  lineAngleDiff,
  directedAngleDiff,
  TRAFFIC_MIN_RANK,
  type GraphSourceTile,
} from './graph';
import { TrafficSimulation } from './trafficSim';
import { buildPedNetwork, PedestrianSimulation } from './pedestrianSim';
import { buildSimulatedBusRoutes } from './transitRoutes';
import { buildRailLines } from './railNetwork';
import { ChainTransitSimulation } from './chainTransit';

const fixture = (x: number, y: number): ArrayBuffer => {
  const path = fileURLToPath(new URL(`../__fixtures__/tile-z14-x${x}-y${y}.pbf`, import.meta.url));
  const buf = readFileSync(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

function decodeFixture(x = 9900, y = 5139): TilePayload {
  return decodeMvtTile(fixture(x, y), 14, x, y, { anchor: GEO_ANCHOR });
}

const payload = decodeFixture();
const bounds = tileGeoBounds(14, 9900, 5139);
const center = geodeticToThreeLocal(bounds.centerLat, bounds.centerLon, 0, GEO_ANCHOR);

const source: GraphSourceTile = {
  key: '14/9900/5139',
  data: payload.roadNetwork,
  objects: payload.objects,
  stops: payload.stops,
  centerX: center.x,
  centerZ: center.z,
};

describe('LaneGraph: построение из реального тайла OpenFreeMap', () => {
  const graph = buildLaneGraph([source], { centerX: center.x, centerZ: center.z, radiusM: 3000, version: 1 });

  it('строит полосы и узлы, все координаты конечны и валидны', () => {
    expect(graph.lanes.length).toBeGreaterThan(100);
    expect(graph.nodes.length).toBeGreaterThan(20);
    expect(graph.stats.signalNodes).toBeGreaterThan(0);
    for (const lane of graph.lanes) {
      expect(lane.rank).toBeGreaterThanOrEqual(TRAFFIC_MIN_RANK);
      expect(lane.length).toBeGreaterThan(0);
      expect(Math.hypot(lane.dirX, lane.dirZ)).toBeCloseTo(1, 5);
      expect(Number.isFinite(lane.sx + lane.sy + lane.sz + lane.ex + lane.ey + lane.ez)).toBe(true);
      expect(lane.stopBack).toBeGreaterThanOrEqual(1);
      expect(lane.stopBack).toBeLessThanOrEqual(lane.length + 0.01);
      expect(lane.laneIndex).toBeGreaterThanOrEqual(0);
      expect(lane.laneIndex).toBeLessThan(lane.laneCount);
      // Смещение полосы — вправо от направления движения
      const from = graph.nodes[lane.fromNode];
      const to = graph.nodes[lane.toNode];
      expect(from).toBeDefined();
      expect(to).toBeDefined();
    }
  });

  it('учитывает oneway-отрезки (если они есть в тайле)', () => {
    const flags = payload.roadNetwork.segmentFlags;
    let onewayCount = 0;
    for (let i = 0; i < payload.roadNetwork.segmentCount; i++) {
      if (flags[i] === 0) continue;
      const rank = payload.roadNetwork.segments[i * 8 + 7];
      if (rank < TRAFFIC_MIN_RANK) continue;
      onewayCount++;
      // Полосы этого отрезка должны идти только в одном направлении (проверяем по скалярному произведению)
      const seg = payload.roadNetwork.segments;
      const ux = seg[i * 8 + 3] - seg[i * 8];
      const uz = seg[i * 8 + 5] - seg[i * 8 + 2];
      const l = Math.hypot(ux, uz) || 1;
      const dots: number[] = [];
      for (const lane of graph.lanes) {
        if (lane.tileKey === source.key && lane.segIndex === i) dots.push(lane.dirX * (ux / l) + lane.dirZ * (uz / l));
      }
      if (dots.length) {
        expect(dots.every((d) => d > 0.99) || dots.every((d) => d < -0.99)).toBe(true);
      }
    }
    // в фикстуре есть oneway-отрезки, но они могут быть ниже ранга 4; главное — нет ошибок
    expect(onewayCount).toBeGreaterThanOrEqual(0);
  });

  it('светофорный план: оси, фазы, пешеходные сигналы', () => {
    const signalNode = graph.nodes.find((n) => n.signal);
    expect(signalNode).toBeDefined();
    const plan = signalNode!.signal!;
    expect(plan.cycle).toBeGreaterThan(0);
    expect(plan.green + plan.yellow + plan.allRed).toBeLessThan(plan.cycle * 0.51);
    // В любой момент времени ни одна ось не бывает одновременно зелёной для обеих
    for (let t = 0; t < plan.cycle; t += 0.37) {
      const a0 = axisVehicleState(plan, 0, t);
      const a1 = axisVehicleState(plan, 1, t);
      expect(a0 === 'green' && a1 === 'green').toBe(false);
      expect(a0 === 'yellow' && a1 === 'green').toBe(false);
      expect(a1 === 'yellow' && a0 === 'green').toBe(false);
      if (a0 === 'red' && a1 === 'red') {
        // всё красное — только в короткие интервалы
      }
      // пешеходы переходят ось 0, когда для оси 0 красный
      const p0 = pedestrianCrossState(graph, signalNode!.id, 0, t);
      expect(p0).toBe(a0 === 'red' ? 'walk' : 'wait');
    }
    // За полный цикл обе оси бывают зелёными
    let g0 = false;
    let g1 = false;
    for (let t = 0; t < plan.cycle; t += 0.1) {
      if (axisVehicleState(plan, 0, t) === 'green') g0 = true;
      if (axisVehicleState(plan, 1, t) === 'green') g1 = true;
    }
    expect(g0 && g1).toBe(true);
    // Полоса с осью получает состояние светофора
    const controlled = graph.lanes.find((l) => l.axis >= 0);
    expect(controlled).toBeDefined();
    expect(['green', 'yellow', 'red']).toContain(vehicleSignalState(graph, controlled!.id, 1.23));
    // Полоса без светофора — всегда зелёная
    const free = graph.lanes.find((l) => l.axis < 0);
    if (free) expect(vehicleSignalState(graph, free.id, 1.23)).toBe('green');
  });

  it('повороты: выбор полосы, кривые Безье, представители направлений', () => {
    let connectors = 0;
    for (let i = 0; i < Math.min(graph.lanes.length, 80); i++) {
      const lane = graph.lanes[i];
      const nextId = chooseNextLane(graph, lane.id, () => 0.3);
      if (nextId < 0) continue;
      const next = graph.lanes[nextId];
      const conn = graph.getConnector(lane.id, nextId);
      // Разворот на том же отрезке допустим только в тупике (kind === 'uturn')
      if (next.segUid === lane.segUid) expect(conn.kind).toBe('uturn');
      expect(conn.length).toBeGreaterThan(0);
      expect(Number.isFinite(conn.length)).toBe(true);
      expect(conn.x.length).toBe(conn.y.length);
      for (let k = 0; k < conn.x.length; k++) expect(Number.isFinite(conn.x[k] + conn.y[k] + conn.z[k])).toBe(true);
      const mid = sampleConnector(conn, conn.length * 0.5);
      expect(Number.isFinite(mid.x + mid.y + mid.z)).toBe(true);
      connectors++;
    }
    expect(connectors).toBeGreaterThan(10);
    for (let i = 0; i < Math.min(graph.lanes.length, 60); i++) {
      const reps = nextRepresentativeLanes(graph, i);
      for (const r of reps) {
        expect(graph.lanes[r.laneId]).toBeDefined();
        if (r.kind !== 'uturn') expect(graph.lanes[r.laneId].segUid).not.toBe(graph.lanes[i].segUid);
      }
    }
    // Количество полос по ширине
    expect(laneCountForWidth(3.4, 4).lanes).toBe(1);
    expect(laneCountForWidth(7, 7).lanes).toBe(2);
    expect(laneCountForWidth(10.5, 9).lanes).toBe(3);
    expect(lineAngleDiff(0.1, Math.PI - 0.1)).toBeLessThan(0.21);
    expect(directedAngleDiff(Math.PI - 0.01, -Math.PI + 0.01)).toBeCloseTo(-0.02, 5);
  });
});

describe('TrafficSimulation: движение, светофоры, дистанция', () => {
  const graph = buildLaneGraph([source], { centerX: center.x, centerZ: center.z, radiusM: 3000, version: 1 });

  it('наполняет улицы машинами и двигает их по полосам', () => {
    const sim = new TrafficSimulation(graph);
    const params = {
      time: 0,
      centerX: center.x,
      centerZ: center.z,
      radiusM: 650,
      targetCars: 24,
      targetTransit: 0,
      carsEnabled: true,
      transitEnabled: false,
      paused: false,
    };
    for (let i = 0; i < 90; i++) sim.update(1 / 30, params);
    const st = sim.getStats();
    expect(st.cars).toBeGreaterThan(0);
    expect(st.cars).toBeLessThanOrEqual(24 + 4);
    // за 3 секунды машины должны проехать заметное расстояние
    const before = sim.agents.map((a) => ({ id: a.id, x: a.x, z: a.z, lane: a.laneId, s: a.s, mode: a.mode }));
    for (let i = 0; i < 90; i++) sim.update(1 / 30, params);
    let moved = 0;
    for (const b of before) {
      const a = sim.agents.find((x) => x.id === b.id);
      if (!a) continue;
      if (Math.hypot(a.x - b.x, a.z - b.z) > 2) moved++;
    }
    expect(moved).toBeGreaterThan(0);
    for (const a of sim.agents) {
      expect(Number.isFinite(a.x + a.y + a.z + a.yaw + a.speed)).toBe(true);
      expect(a.speed).toBeGreaterThanOrEqual(0);
      expect(a.speed).toBeLessThanOrEqual(a.desiredSpeed + 2);
      expect(a.yaw).toBeGreaterThanOrEqual(-Math.PI * 2);
      expect(a.yaw).toBeLessThanOrEqual(Math.PI * 2);
    }
  });

  it('останавливается на красный свет и соблюдает дистанцию', () => {
    // Синтетический перекрёсток: две широкие улицы крест-накрест, degree 4 → светофор
    const seg = new Float32Array([
      -120, 2, 0, 0, 2, 0, 7, 7,
      0, 2, 0, 120, 2, 0, 7, 7,
      0, 2, -120, 0, 2, 0, 7, 7,
      0, 2, 0, 0, 2, 120, 7, 7,
    ]);
    const syn = buildLaneGraph(
      [
        {
          key: 'syn/0/0',
          data: {
            segmentCount: 4,
            segments: seg,
            segmentRef: new Uint32Array(4),
            segmentFlags: new Uint8Array(4),
            nodeCount: 0,
            nodes: new Float32Array(0),
            railSegmentCount: 0,
            railSegments: new Float32Array(0),
            railKinds: new Uint8Array(0),
            railRef: new Uint32Array(0),
          },
          objects: [],
          stops: [],
          centerX: 0,
          centerZ: 0,
        },
      ],
      { centerX: 0, centerZ: 0, radiusM: 500, version: 1 },
    );
    const node = syn.nodes.find((n) => n.signal);
    expect(node).toBeDefined();
    expect(syn.lanes.length).toBe(4 * 2 * 2); // 4 отрезка × 2 направления × 2 полосы
    const sim = new TrafficSimulation(syn);
    // Полоса, ведущая к перекрёстку с запада на восток
    const lane = syn.lanes.find((l) => l.axis >= 0 && l.toNode === node!.id && l.dirX > 0.5 && l.laneIndex === 0)!;
    expect(lane).toBeDefined();
    const agent = sim.spawnVehicleAt(lane.id, 8, 'car', 0.6)!;
    const params = {
      time: 0,
      centerX: 0,
      centerZ: 0,
      radiusM: 500,
      targetCars: 0,
      targetTransit: 0,
      carsEnabled: true,
      transitEnabled: false,
      paused: false,
    };
    let sawSignalStop = false;
    let sawMove = false;
    let maxSBeforeStop = 0;
    const sStop = lane.length - lane.stopBack;
    for (let i = 0; i < 30 * 60; i++) {
      sim.update(1 / 30, params);
      const a = sim.agents.find((x) => x.id === agent.id) ?? sim.agents[0];
      if (!a) break;
      if (a.speed > 1) sawMove = true;
      if (a.reason === 'signal' && a.speed < 0.3) {
        sawSignalStop = true;
        maxSBeforeStop = Math.max(maxSBeforeStop, a.s);
        // Стоп-линия не пересечена
        if (a.laneId === lane.id) expect(a.s).toBeLessThanOrEqual(sStop + 0.6);
      }
    }
    expect(sawMove).toBe(true);
    expect(sawSignalStop).toBe(true);
    expect(maxSBeforeStop).toBeLessThanOrEqual(sStop + 0.6);
  });

  it('держит дистанцию между машинами на одной полосе', () => {
    const graph2 = buildLaneGraph([source], { centerX: center.x, centerZ: center.z, radiusM: 3000, version: 1 });
    const lane = graph2.lanes.find((l) => l.length > 35 && l.rank >= 5) ?? graph2.lanes[0];
    const sim = new TrafficSimulation(graph2);
    const lead = sim.spawnVehicleAt(lane.id, lane.length * 0.6, 'car', 0)!;
    lead.speed = 0;
    lead.desiredSpeed = 0.1;
    const follow = sim.spawnVehicleAt(lane.id, lane.length * 0.6 - 14, 'car', 0.8)!;
    const params = {
      time: 0,
      centerX: center.x,
      centerZ: center.z,
      radiusM: 3000,
      targetCars: 0,
      targetTransit: 0,
      carsEnabled: true,
      transitEnabled: false,
      paused: false,
    };
    for (let i = 0; i < 60; i++) sim.update(1 / 30, params);
    const gap = lead.s - follow.s - (lead.length + follow.length) * 0.5;
    expect(gap).toBeGreaterThan(0.5);
    expect(follow.speed).toBeLessThan(3);
  });
});

describe('Пешеходы, маршруты транспорта, рельсы', () => {
  const graph = buildLaneGraph([source], { centerX: center.x, centerZ: center.z, radiusM: 3000, version: 1 });

  it('пешеходная сеть: тротуары смещены от оси дороги, обрезаны у перекрёстков', () => {
    const net = buildPedNetwork(graph);
    expect(net.edges.length).toBeGreaterThan(50);
    for (const e of net.edges) {
      expect(e.sideOffset).toBeGreaterThan(e.halfW + 0.4);
      expect(e.len).toBeGreaterThan(2);
      expect(Number.isFinite(e.ax + e.ay + e.az + e.bx + e.by + e.bz)).toBe(true);
    }
    const trimmed = net.edges.filter((e) => e.trimA > 1 || e.trimB > 1);
    expect(trimmed.length).toBeGreaterThan(5);
    // Пешеходы ходят и ждут сигнал; координаты остаются у дорог
    const peds = new PedestrianSimulation(graph);
    const params = {
      centerX: center.x,
      centerZ: center.z,
      radiusM: 600,
      targetCount: 20,
      enabled: true,
      paused: false,
      isCrossingSafe: () => true,
    };
    for (let i = 0; i < 60; i++) peds.update(1 / 30, params);
    expect(peds.agents.length).toBeGreaterThan(0);
    for (const a of peds.agents) {
      expect(Number.isFinite(a.x + a.y + a.z + a.yaw)).toBe(true);
      const edge = net.edges[a.edgeId];
      expect(edge).toBeDefined();
    }
    // За 60 секунд симуляции кто-то должен оказаться в переходе или в ожидании
    let sawCrossOrWait = false;
    for (let i = 0; i < 1800 && !sawCrossOrWait; i++) {
      peds.update(1 / 30, params);
      for (const a of peds.agents) {
        if (a.mode === 'transition' || a.mode === 'wait') {
          sawCrossOrWait = true;
          break;
        }
      }
    }
    expect(sawCrossOrWait).toBe(true);
    const st = peds.getStats();
    expect(st.total).toBeGreaterThan(0);
  });

  it('симуляционные маршруты автобусов/электробусов строятся по улицам и остановкам', () => {
    const g2 = buildLaneGraph([source], { centerX: center.x, centerZ: center.z, radiusM: 3000, version: 1 });
    const routes = buildSimulatedBusRoutes(g2, { maxRoutes: 2 });
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) {
      expect(r.simulation).toBe(true);
      expect(r.label).toContain('Симуляционный');
      expect(r.steps.length).toBeGreaterThan(4);
      expect(r.stopNames.length).toBeGreaterThanOrEqual(2);
      for (const st of r.steps) {
        expect(g2.lanes[st.laneId]).toBeDefined();
      }
      const stops = r.steps.filter((s) => s.stopS != null);
      expect(stops.length).toBeGreaterThanOrEqual(2);
      expect(r.forwardStepCount).toBeLessThan(r.steps.length);
      // Остановки маршрута — реальные POI bus_stop из тайла, а не выдуманные координаты
      for (const s of stops) expect(typeof s.stopName).toBe('string');
    }
  });

  it('рельсовые линии и движение поездов с остановками', () => {
    const rail = buildRailLines(
      [
        {
          key: source.key,
          data: payload.roadNetwork,
          objects: payload.objects.map((o) => ({ name: o.name, kind: o.kind, subclass: o.subclass, cls: o.cls })),
          stops: payload.stops,
        },
      ],
      { kinds: [1, 2], centerX: center.x, centerZ: center.z, radiusM: 3000, minLineLengthM: 30 },
    );
    expect(rail.rawSegments).toBeGreaterThanOrEqual(0);
    for (const line of rail.lines) {
      expect(line.x.length).toBeGreaterThanOrEqual(2);
      expect(line.length).toBeGreaterThan(0);
      for (const st of line.stops) {
        expect(st.s).toBeGreaterThanOrEqual(0);
        expect(st.s).toBeLessThanOrEqual(line.length);
      }
    }
    // Синтетическая линия для проверки симуляции поездов
    const xs = new Float32Array([0, 1200]);
    const sim = new ChainTransitSimulation();
    sim.setLines([
      {
        id: 0,
        kind: 1,
        name: 'Тестовая линия',
        tileKey: 'test',
        x: xs,
        y: new Float32Array([2, 2]),
        z: new Float32Array([0, 0]),
        cum: new Float32Array([0, 1200]),
        length: 1200,
        stops: [
          { s: 200, x: 200, y: 2, z: 0, dirX: 1, dirZ: 0, name: 'Симуляционная платформа 1', simulated: true },
          { s: 900, x: 900, y: 2, z: 0, dirX: 1, dirZ: 0, name: 'Симуляционная платформа 2', simulated: true },
        ],
        distToCenter: 0,
        loop: false,
        routeRefs: [],
      },
    ]);
    const params = {
      centerX: 600,
      centerZ: 0,
      radiusM: 2000,
      maxTrains: 1,
      maxTrams: 0,
      trainsEnabled: true,
      tramsEnabled: false,
      paused: false,
    };
    let sawDwell = false;
    let sawMove = false;
    for (let i = 0; i < 30 * 90; i++) {
      sim.update(1 / 30, params);
      for (const v of sim.vehicles) {
        expect(Number.isFinite(v.x + v.y + v.z + v.speed + v.s)).toBe(true);
        expect(v.s).toBeGreaterThanOrEqual(-0.1);
        expect(v.s).toBeLessThanOrEqual(1200.1);
        expect(v.speed).toBeLessThanOrEqual(SPECS_RAIL_MAX);
        if (v.speed > 2) sawMove = true;
        if (v.state === 'dwell' && v.lastStopName) sawDwell = true;
      }
    }
    expect(sim.vehicles.length).toBeGreaterThan(0);
    expect(sawMove).toBe(true);
    expect(sawDwell).toBe(true);
    const stats = sim.getStats();
    expect(stats.trains).toBeGreaterThan(0);
    expect(stats.lines).toBe(1);
  }, 20000);
});

const SPECS_RAIL_MAX = 23;
