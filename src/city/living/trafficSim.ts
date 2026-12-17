/**
 * Симуляция дорожного транспорта D3 (чистый TypeScript): автомобили, такси, фургоны,
 * грузовики, автобусы и электробусы на графе полос (graph.ts).
 *
 * Модель движения:
 *  - продольная модель IDM (дистанция до лидера на полосе/кривой поворота, до стоп-линии
 *    светофора, до остановки общественного транспорта, до занятой кривой поворота);
 *  - выбор следующей полосы на узле по типу поворота (прямо/направо/налево, разворот в тупике)
 *    с выбором полосы по правилам (направо — правая, налево — левая);
 *  - уступка встречному потоку при левом повороте и ожидание перед занятой кривой;
 *  - автобусы/электробусы идут по заранее построенному маршруту (transitRoutes.ts)
 *    и останавливаются на остановках (dwell).
 *
 * Модуль не зависит от Three.js/Cesium. Рендерер (TrafficSystem) только читает агентов.
 */
import {
  chooseNextLane,
  vehicleSignalState,
  TurnKind,
  TurnConnector,
  sampleConnector,
  type Lane,
  type LaneGraph,
} from './graph';

export type VehicleCategory = 'car' | 'taxi' | 'van' | 'truck' | 'bus' | 'electrobus';

export interface VehicleSpec {
  length: number;
  width: number;
  height: number;
  speedMin: number;
  speedMax: number;
  accel: number;
  brake: number;
  /** Масштаб скорости в поворотах. */
  turnFactor: number;
}

export const VEHICLE_SPECS: Record<VehicleCategory, VehicleSpec> = {
  car: { length: 4.4, width: 1.8, height: 1.45, speedMin: 11, speedMax: 15, accel: 2.6, brake: 6.5, turnFactor: 0.42 },
  taxi: { length: 4.5, width: 1.82, height: 1.5, speedMin: 12, speedMax: 16, accel: 2.7, brake: 6.5, turnFactor: 0.44 },
  van: { length: 5.4, width: 2.0, height: 2.2, speedMin: 10, speedMax: 13, accel: 2.2, brake: 5.8, turnFactor: 0.4 },
  truck: { length: 7.6, width: 2.4, height: 3.0, speedMin: 8.5, speedMax: 11, accel: 1.5, brake: 4.8, turnFactor: 0.34 },
  bus: { length: 11.8, width: 2.5, height: 3.05, speedMin: 9, speedMax: 11, accel: 1.2, brake: 4.2, turnFactor: 0.36 },
  electrobus: { length: 11.8, width: 2.5, height: 3.05, speedMin: 9.5, speedMax: 11.5, accel: 1.35, brake: 4.2, turnFactor: 0.36 },
};

export interface TransitRouteStep {
  laneId: number;
  /** Позиция остановки вдоль полосы (м от начала), null — без остановки. */
  stopS: number | null;
  stopName: string | null;
}

export interface TransitRoute {
  id: number;
  kind: 'bus' | 'electrobus';
  /** Название симуляционного маршрута (явно указывается в карточке). */
  label: string;
  /** Маршрут симуляционный (построен по реальным улицам и остановкам, но не официальный рейс). */
  simulation: boolean;
  /** Число шагов в прямом направлении (остальные — обратные). */
  forwardStepCount: number;
  steps: TransitRouteStep[];
  /** Остановки маршрута в порядке прямого следования (для карточки). */
  stopNames: string[];
}

export type BlockReason = 'none' | 'leader' | 'signal' | 'conflict' | 'busStop' | 'dwell';

export interface TrafficAgent {
  id: number;
  category: VehicleCategory;
  isTransit: boolean;
  variantSeed: number;
  length: number;
  width: number;
  height: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  dirX: number;
  dirZ: number;
  speed: number;
  desiredSpeed: number;
  accel: number;
  brake: number;
  turnFactor: number;
  mode: 'lane' | 'connector';
  laneId: number;
  s: number;
  connector: TurnConnector | null;
  conS: number;
  nextLaneId: number;
  nextConnector: TurnConnector | null;
  nextKind: TurnKind | null;
  rngState: number;
  // общественный транспорт
  route: TransitRoute | null;
  routeIndex: number;
  pendingStopS: number | null;
  pendingStopName: string | null;
  dwell: number;
  lastStopName: string | null;
  // диагностика
  gapM: number;
  reason: BlockReason;
  distanceFromCenter: number;
}

export interface TrafficUpdateParams {
  time: number;
  centerX: number;
  centerZ: number;
  radiusM: number;
  /** Целевое число легковых/грузовых/такси (без общественного транспорта). */
  targetCars: number;
  /** Желаемое число единиц общественного транспорта (0 — выключен). */
  targetTransit: number;
  /** Включены ли автомобили (легковые/грузовые/такси). */
  carsEnabled: boolean;
  /** Включён ли общественный транспорт. */
  transitEnabled: boolean;
  paused: boolean;
}

export interface TrafficSimStats {
  cars: number;
  transit: number;
  moving: number;
  stopped: number;
  stoppedAtSignal: number;
  byCategory: Record<VehicleCategory, number>;
  routes: number;
  transitStopsServed: number;
}

/** Простой детерминированный ГПСЧ (mulberry32), состояние хранится в агенте. */
function nextRand(agent: TrafficAgent): number {
  let t = (agent.rngState = (agent.rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export class TrafficSimulation {
  private graph: LaneGraph;
  readonly agents: TrafficAgent[] = [];
  private routes: TransitRoute[] = [];
  private nextId = 1;
  private rngState = 0x1234abcd;
  private time = 0;
  private statsCache: TrafficSimStats = TrafficSimulation.emptyStats();
  /** Минимальное расстояние до узла среди приближающихся ТС (для оценки безопасности перехода). */
  private nodeApproach = new Float32Array(0);

  // Переиспользуемые корзины полос и кривых
  private laneBuckets: TrafficAgent[][] = [];
  private usedLaneIds: number[] = [];
  private readonly conBuckets = new Map<TurnConnector, TrafficAgent[]>();
  private usedConnectors: TurnConnector[] = [];
  private transitStopCounter = 0;
  private accum = 0;

  constructor(graph: LaneGraph) {
    this.graph = graph;
    this.resetBuckets();
  }

  private static emptyStats(): TrafficSimStats {
    return {
      cars: 0,
      transit: 0,
      moving: 0,
      stopped: 0,
      stoppedAtSignal: 0,
      byCategory: { car: 0, taxi: 0, van: 0, truck: 0, bus: 0, electrobus: 0 },
      routes: 0,
      transitStopsServed: 0,
    };
  }

  private resetBuckets(): void {
    this.laneBuckets = new Array(this.graph.lanes.length);
    this.usedLaneIds = [];
    this.conBuckets.clear();
    this.usedConnectors = [];
  }

  private random(): number {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  getGraph(): LaneGraph {
    return this.graph;
  }

  /** Время симуляции, с (останавливается на паузе; используется светофорами для синхронизации). */
  getSimTime(): number {
    return this.time;
  }

  /** Явный спавн автомобиля на полосе (для тестов, отладки и сценариев). */
  spawnVehicleAt(laneId: number, s: number, category: VehicleCategory = 'car', speedFrac = 0.5): TrafficAgent | null {
    const lane = this.graph.lanes[laneId];
    if (!lane) return null;
    const spec = VEHICLE_SPECS[category];
    const agent = this.makeAgent(category, spec, laneId, clamp(s, 0.5, Math.max(0.5, lane.length - 1)));
    agent.isTransit = category === 'bus' || category === 'electrobus';
    agent.variantSeed = this.random();
    agent.desiredSpeed = spec.speedMin + this.random() * (spec.speedMax - spec.speedMin);
    agent.speed = agent.desiredSpeed * speedFrac;
    this.updatePose(agent);
    this.agents.push(agent);
    return agent;
  }

  /** Смена графа (после пересборки): автомобили пересаживаются на ближайшие полосы, транспорт — заново. */
  setGraph(graph: LaneGraph): void {
    this.graph = graph;
    this.resetBuckets();
    const kept: TrafficAgent[] = [];
    for (const a of this.agents) {
      if (a.isTransit) continue;
      const near = graph.nearestLane(a.x, a.z, 18, { dirX: a.dirX, dirZ: a.dirZ });
      if (!near) continue;
      const lane = near.lane;
      a.mode = 'lane';
      a.laneId = lane.id;
      a.s = clamp(near.t * lane.length, 0.5, Math.max(0.5, lane.length - 0.5));
      a.connector = null;
      a.conS = 0;
      a.nextLaneId = -1;
      a.nextConnector = null;
      a.nextKind = null;
      a.route = null;
      a.dwell = 0;
      a.pendingStopS = null;
      a.pendingStopName = null;
      a.speed = Math.min(a.speed, a.desiredSpeed * 0.7);
      kept.push(a);
    }
    this.agents.length = 0;
    for (const a of kept) this.agents.push(a);
    // Маршруты ОТ привязаны к старому графу — очищаем; система задаст новые
    this.routes = [];
  }

  setRoutes(routes: TransitRoute[]): void {
    this.routes = routes;
    // Удаляем старые агенты ОТ
    for (let i = this.agents.length - 1; i >= 0; i--) {
      if (this.agents[i].isTransit) this.agents.splice(i, 1);
    }
  }

  getRoutes(): TransitRoute[] {
    return this.routes;
  }

  /** Проверка для пешеходов: нет ли приближающихся ТС ближе lookaheadM к узлу (нерегулируемый переход). */
  isCrossingSafe(nodeId: number, lookaheadM: number): boolean {
    if (nodeId < 0 || nodeId >= this.nodeApproach.length) return true;
    return this.nodeApproach[nodeId] > lookaheadM;
  }

  getStats(): TrafficSimStats {
    const s = TrafficSimulation.emptyStats();
    s.routes = this.routes.length;
    s.transitStopsServed = this.transitStopCounter;
    for (const a of this.agents) {
      s.byCategory[a.category]++;
      if (a.isTransit) s.transit++;
      else s.cars++;
      if (a.speed > 0.3) s.moving++;
      else s.stopped++;
      if (a.reason === 'signal') s.stoppedAtSignal++;
    }
    this.statsCache = s;
    return s;
  }

  getLastStats(): TrafficSimStats {
    return this.statsCache;
  }

  // -------------------------------------------------------------------------
  // Спавн и выселение
  // -------------------------------------------------------------------------

  private lanesWithinRadius(centerX: number, centerZ: number, radiusM: number, minRank = 4): Lane[] {
    const res: Lane[] = [];
    for (const lane of this.graph.lanes) {
      if (lane.rank < minRank) continue;
      if (lane.length < 8) continue;
      const mx = (lane.sx + lane.ex) * 0.5;
      const mz = (lane.sz + lane.ez) * 0.5;
      if (Math.hypot(mx - centerX, mz - centerZ) <= radiusM) res.push(lane);
    }
    return res;
  }

  private spawnCar(centerX: number, centerZ: number, radiusM: number): boolean {
    const candidates = this.lanesWithinRadius(centerX, centerZ, radiusM);
    if (!candidates.length) return false;
    for (let attempt = 0; attempt < 14; attempt++) {
      const lane = candidates[Math.floor(this.random() * candidates.length)];
      const s = 2 + this.random() * Math.max(0.5, lane.length - 4);
      if (!this.spotFree(lane.id, s, 9)) continue;
      // Категория: больше грузовых/фургонов на крупных улицах
      const r = this.random();
      let category: VehicleCategory = 'car';
      if (lane.rank >= 5 && r > 0.84) category = 'truck';
      else if (r > 0.76) category = 'van';
      else if (r > 0.68) category = 'taxi';
      const spec = VEHICLE_SPECS[category];
      const agent = this.makeAgent(category, spec, lane.id, s);
      agent.desiredSpeed = spec.speedMin + this.random() * (spec.speedMax - spec.speedMin) * (lane.rank >= 6 ? 1.15 : 1);
      if (lane.rank <= 4) agent.desiredSpeed = Math.min(agent.desiredSpeed, 11.5);
      agent.speed = agent.desiredSpeed * (0.5 + this.random() * 0.4);
      agent.variantSeed = this.random();
      this.updatePose(agent);
      this.agents.push(agent);
      return true;
    }
    return false;
  }

  private spotFree(laneId: number, s: number, minGap: number): boolean {
    for (const a of this.agents) {
      if (a.mode !== 'lane' || a.laneId !== laneId) continue;
      if (Math.abs(a.s - s) < minGap + a.length * 0.5) return false;
    }
    return true;
  }

  private makeAgent(category: VehicleCategory, spec: VehicleSpec, laneId: number, s: number): TrafficAgent {
    return {
      id: this.nextId++,
      category,
      isTransit: category === 'bus' || category === 'electrobus',
      variantSeed: 0.5,
      length: spec.length,
      width: spec.width,
      height: spec.height,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      dirX: 1,
      dirZ: 0,
      speed: 0,
      desiredSpeed: spec.speedMin,
      accel: spec.accel,
      brake: spec.brake,
      turnFactor: spec.turnFactor,
      mode: 'lane',
      laneId,
      s,
      connector: null,
      conS: 0,
      nextLaneId: -1,
      nextConnector: null,
      nextKind: null,
      rngState: (Math.floor(this.random() * 0x7fffffff) ^ 0x55aa55aa) | 1,
      route: null,
      routeIndex: 0,
      pendingStopS: null,
      pendingStopName: null,
      dwell: 0,
      lastStopName: null,
      gapM: 999,
      reason: 'none',
      distanceFromCenter: 0,
    };
  }

  private spawnTransitForRoutes(target: number): void {
    if (target <= 0 || !this.routes.length) return;
    // Считаем, сколько единиц ОТ уже есть на каждом маршруте
    const desiredPerRoute = new Map<number, number>();
    let assigned = 0;
    for (const r of this.routes) {
      if (assigned >= target) break;
      const want = Math.min(2, target - assigned, r.forwardStepCount > 0 ? 2 : 1);
      desiredPerRoute.set(r.id, want);
      assigned += want;
    }
    for (const route of this.routes) {
      const want = desiredPerRoute.get(route.id) ?? 0;
      const have = this.agents.filter((a) => a.isTransit && a.route === route).length;
      if (have >= want) continue;
      if (have === 0) this.spawnTransitAgent(route, 0);
      else if (have === 1 && want >= 2) this.spawnTransitAgent(route, route.forwardStepCount);
    }
  }

  private spawnTransitAgent(route: TransitRoute, startStep: number): void {
    if (!route.steps.length) return;
    const stepIndex = ((startStep % route.steps.length) + route.steps.length) % route.steps.length;
    const step = route.steps[stepIndex];
    const lane = this.graph.lanes[step.laneId];
    if (!lane) return;
    const category: VehicleCategory = route.kind;
    const spec = VEHICLE_SPECS[category];
    const agent = this.makeAgent(category, spec, step.laneId, 0.5);
    agent.isTransit = true;
    agent.route = route;
    agent.routeIndex = stepIndex;
    agent.variantSeed = this.random();
    agent.desiredSpeed = spec.speedMin + this.random() * (spec.speedMax - spec.speedMin);
    agent.speed = 0;
    agent.s = 0.5;
    agent.pendingStopS = step.stopS;
    agent.pendingStopName = step.stopName;
    this.updatePose(agent);
    this.agents.push(agent);
  }

  private ensurePopulation(params: TrafficUpdateParams): void {
    // Автомобили: добираем/сокращаем до цели (не более 6 спавнов за кадр)
    let carCount = 0;
    for (const a of this.agents) if (!a.isTransit) carCount++;
    if (params.carsEnabled) {
      let toSpawn = Math.min(4, Math.max(0, params.targetCars - carCount));
      while (toSpawn-- > 0) {
        if (!this.spawnCar(params.centerX, params.centerZ, params.radiusM)) break;
      }
      // Лишние — удаляем в первую очередь самые дальние от центра
      if (carCount > params.targetCars + 4) {
        const cars = this.agents.filter((a) => !a.isTransit);
        cars.sort((a, b) => b.distanceFromCenter - a.distanceFromCenter);
        const removeIds = new Set<number>();
        for (let i = 0; i < carCount - params.targetCars; i++) removeIds.add(cars[i].id);
        for (let i = this.agents.length - 1; i >= 0; i--) {
          if (removeIds.has(this.agents[i].id)) this.agents.splice(i, 1);
        }
      }
    } else if (carCount > 0) {
      // Плавное исчезновение при выключении
      let removed = 0;
      for (let i = this.agents.length - 1; i >= 0 && removed < 25; i--) {
        if (!this.agents[i].isTransit) {
          this.agents.splice(i, 1);
          removed++;
        }
      }
    }
    // Общественный транспорт
    if (params.transitEnabled && params.targetTransit > 0) {
      this.spawnTransitForRoutes(params.targetTransit);
    } else {
      for (let i = this.agents.length - 1; i >= 0; i--) {
        if (this.agents[i].isTransit) this.agents.splice(i, 1);
      }
    }
    // Выселение за пределами радиуса симуляции
    const maxD = params.radiusM * 1.25;
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i];
      a.distanceFromCenter = Math.hypot(a.x - params.centerX, a.z - params.centerZ);
      if (!a.isTransit && a.distanceFromCenter > maxD) this.agents.splice(i, 1);
    }
  }

  // -------------------------------------------------------------------------
  // Основной шаг
  // -------------------------------------------------------------------------

  /** Обновление с фиксированным подшагом (не более 2 подшагов на кадр). */
  update(dt: number, params: TrafficUpdateParams): void {
    if (params.paused) {
      // На паузе физика стоит, но переключатели/плотность применяются
      this.ensurePopulation(params);
      return;
    }
    const clampedDt = clamp(dt, 0, 0.1);
    this.accum += clampedDt;
    const step = 1 / 30;
    let steps = 0;
    while (this.accum >= step && steps < 2) {
      this.accum -= step;
      this.step(step, params);
      steps++;
    }
    if (steps === 2) this.accum = 0;
  }

  private step(dt: number, params: TrafficUpdateParams): void {
    this.time += dt;
    this.ensurePopulation(params);
    this.rebuildBucketsAndLeaders();

    const graph = this.graph;
    if (this.nodeApproach.length !== graph.nodes.length) this.nodeApproach = new Float32Array(graph.nodes.length);
    this.nodeApproach.fill(9999);
    for (const agent of this.agents) {
      agent.reason = 'none';
      agent.gapM = 999;

      if (agent.dwell > 0) {
        agent.dwell -= dt;
        agent.speed = 0;
        agent.reason = 'dwell';
        this.updatePose(agent);
        continue;
      }

      if (agent.mode === 'lane') {
        const lane = graph.lanes[agent.laneId];
        if (!lane) continue;
        const remaining = lane.length - agent.s;

        // Планирование следующей полосы заранее
        if (agent.nextLaneId < 0 && remaining < Math.max(26, agent.desiredSpeed * 2.4)) {
          this.planNext(agent, lane);
        }
        // Оценка приближения к узлу (для пешеходных переходов)
        const dNode = lane.length - agent.s;
        if (dNode < this.nodeApproach[lane.toNode]) this.nodeApproach[lane.toNode] = dNode;

        let v0 = agent.desiredSpeed;
        let obstacleGap = Infinity;
        let obstacleSpeed = 0;
        let reason: BlockReason = 'none';

        // 1. Лидер на той же полосе
        const bucket = this.laneBuckets[lane.id];
        let leader: TrafficAgent | null = null;
        if (bucket && bucket.length > 1) {
          const idx = bucket.indexOf(agent);
          if (idx >= 0 && idx + 1 < bucket.length) leader = bucket[idx + 1];
        }
        if (leader) {
          const gap = leader.s - agent.s - (leader.length + agent.length) * 0.5;
          if (gap < obstacleGap) {
            obstacleGap = gap;
            obstacleSpeed = leader.speed;
            reason = 'leader';
          }
        }

        // 2. Светофор / стоп-линия
        const sStop = lane.length - lane.stopBack;
        if (lane.axis >= 0 && agent.s < sStop - 0.05) {
          const sig = vehicleSignalState(graph, lane.id, this.time);
          if (sig === 'red' || (sig === 'yellow' && sStop - agent.s > (agent.speed * agent.speed) / (2 * agent.brake * 0.6) + 1.5)) {
            const gap = sStop - agent.s - 0.1;
            if (gap < obstacleGap) {
              obstacleGap = gap;
              obstacleSpeed = 0;
              reason = 'signal';
            }
          }
        }

        // 3. Остановка общественного транспорта
        if (agent.route && agent.pendingStopS != null) {
          const gap = agent.pendingStopS - agent.s;
          if (gap <= 0.35 && agent.speed < 1.3) {
            agent.s = Math.max(agent.s, agent.pendingStopS);
            agent.speed = 0;
            agent.dwell = 6.5 + nextRand(agent) * 3.5;
            agent.lastStopName = agent.pendingStopName;
            agent.pendingStopS = null;
            agent.pendingStopName = null;
            this.transitStopCounter++;
            agent.reason = 'busStop';
            this.updatePose(agent);
            continue;
          }
          if (gap < obstacleGap) {
            obstacleGap = Math.max(0, gap);
            obstacleSpeed = 0;
            reason = 'busStop';
          }
        }

        // 4. Ограничение скорости на повороте и конфликты впереди
        if (agent.nextConnector && agent.nextKind) {
          const kind = agent.nextKind;
          if (kind !== 'straight') {
            const turnSpeed =
              kind === 'uturn' ? 3.2 : kind === 'right' ? Math.min(5.4, agent.desiredSpeed * agent.turnFactor + 1.5) : Math.min(6.5, agent.desiredSpeed * agent.turnFactor + 2.2);
            const allowed = turnSpeed + Math.max(0, remaining - 4) * 0.55;
            v0 = Math.min(v0, allowed);
          }
          // Уступка встречным при левом повороте (и перед занятой кривой)
          if (agent.s < sStop - 0.05 && remaining < lane.stopBack + 28) {
            let conflict = false;
            if (agent.nextKind === 'left') {
              conflict = this.hasOpposingConflict(agent, lane);
            }
            if (!conflict) {
              const cb = agent.nextConnector ? this.conBuckets.get(agent.nextConnector) : undefined;
              if (cb && cb.length && cb[0].speed < 3 && cb[0] !== agent) conflict = true;
            }
            if (conflict) {
              const gap = sStop - agent.s - 0.1;
              if (gap < obstacleGap) {
                obstacleGap = gap;
                obstacleSpeed = 0;
                reason = 'conflict';
              }
            }
          }
        }

        agent.gapM = obstacleGap === Infinity ? 999 : obstacleGap;
        agent.reason = reason;
        const acc = this.idm(agent, v0, obstacleGap, obstacleSpeed);
        let v = Math.max(0, agent.speed + acc * dt);
        if (obstacleGap < 0.05) v = 0;
        else if (v * dt > obstacleGap && obstacleGap !== Infinity) v = Math.min(v, Math.max(0, obstacleGap / dt));
        agent.speed = v;
        agent.s += v * dt;

        if (agent.s >= lane.length) {
          if (agent.nextLaneId >= 0 && agent.nextConnector) {
            const overflow = agent.s - lane.length;
            agent.mode = 'connector';
            agent.connector = agent.nextConnector;
            agent.conS = Math.max(0, overflow);
          } else {
            agent.s = lane.length;
            agent.speed = 0;
          }
        }
      } else if (agent.mode === 'connector') {
        const conn = agent.connector;
        if (!conn) {
          agent.mode = 'lane';
          continue;
        }
        const remaining = conn.length - agent.conS;
        let v0 = agent.desiredSpeed;
        const kind = conn.kind;
        const limit =
          kind === 'uturn' ? 3.2 : kind === 'right' ? Math.min(5.4, agent.desiredSpeed * agent.turnFactor + 1.5) : kind === 'left' ? Math.min(6.5, agent.desiredSpeed * agent.turnFactor + 2.2) : agent.desiredSpeed * 0.72;
        v0 = Math.min(v0, limit + Math.max(0, remaining - 2) * 0.4);

        let obstacleGap = Infinity;
        let obstacleSpeed = 0;
        let reason: BlockReason = 'none';

        // Лидер на этой же кривой
        const cb = this.conBuckets.get(conn);
        if (cb && cb.length > 1) {
          const idx = cb.indexOf(agent);
          if (idx >= 0 && idx + 1 < cb.length) {
            const leader = cb[idx + 1];
            const gap = leader.conS - agent.conS - (leader.length + agent.length) * 0.5;
            if (gap < obstacleGap) {
              obstacleGap = gap;
              obstacleSpeed = leader.speed;
              reason = 'leader';
            }
          }
        }
        // Въезд на следующую полосу: смотрим начало полосы (первый автомобиль в корзине — с минимальным s)
        const nextBucket = this.laneBuckets[agent.nextLaneId];
        if (nextBucket && nextBucket.length) {
          const first = nextBucket[0];
          const gap = remaining + first.s - (first.length + agent.length) * 0.5;
          if (gap < obstacleGap) {
            obstacleGap = gap;
            obstacleSpeed = Math.min(first.speed, agent.speed);
            reason = 'leader';
          }
        }
        agent.gapM = obstacleGap === Infinity ? 999 : obstacleGap;
        agent.reason = reason;
        const acc = this.idm(agent, v0, obstacleGap, obstacleSpeed);
        let v = Math.max(0, agent.speed + acc * dt);
        if (obstacleGap < 0.05) v = 0;
        else if (v * dt > obstacleGap && obstacleGap !== Infinity) v = Math.min(v, Math.max(0, obstacleGap / dt));
        agent.speed = v;
        agent.conS += v * dt;

        if (agent.conS >= conn.length) {
          const overflow = agent.conS - conn.length;
          const nextLane = agent.nextLaneId >= 0 ? graph.lanes[agent.nextLaneId] : null;
          if (!nextLane) {
            // Тупик без продолжения — останавливаемся (будет удалён при выселении)
            agent.conS = conn.length;
            agent.speed = 0;
          } else {
            agent.mode = 'lane';
            agent.laneId = nextLane.id;
            agent.s = Math.max(0, Math.min(nextLane.length - 0.1, overflow));
            agent.connector = null;
            agent.conS = 0;
            agent.nextLaneId = -1;
            agent.nextConnector = null;
            agent.nextKind = null;
            if (agent.route) {
              agent.routeIndex = (agent.routeIndex + 1) % agent.route.steps.length;
              const st = agent.route.steps[agent.routeIndex];
              if (st && st.laneId === nextLane.id) {
                agent.pendingStopS = st.stopS;
                agent.pendingStopName = st.stopName;
              } else {
                agent.pendingStopS = null;
                agent.pendingStopName = null;
              }
            }
          }
        }
      }

      this.updatePose(agent);
    }

    this.clearBuckets();
  }

  private planNext(agent: TrafficAgent, lane: Lane): void {
    const graph = this.graph;
    let nextLaneId = -1;
    if (agent.route) {
      const nextIdx = (agent.routeIndex + 1) % agent.route.steps.length;
      const step = agent.route.steps[nextIdx];
      if (step) nextLaneId = step.laneId;
    } else {
      nextLaneId = chooseNextLane(graph, lane.id, () => nextRand(agent));
    }
    if (nextLaneId < 0) {
      agent.nextLaneId = -1;
      agent.nextConnector = null;
      agent.nextKind = null;
      return;
    }
    agent.nextLaneId = nextLaneId;
    agent.nextConnector = graph.getConnector(lane.id, nextLaneId);
    agent.nextKind = agent.nextConnector.kind;
  }

  private idm(agent: TrafficAgent, v0: number, gap: number, leaderSpeed: number): number {
    const v = agent.speed;
    const targetV = Math.max(0.3, v0);
    if (gap === Infinity) {
      return clamp(agent.accel * (1 - Math.pow(v / targetV, 4)), -agent.brake, agent.accel);
    }
    const g = Math.max(0.05, gap);
    const dv = v - leaderSpeed;
    const sStar = 1.9 + Math.max(0, v * 1.15 + (v * dv) / (2 * Math.sqrt(agent.accel * agent.brake)));
    const acc = agent.accel * (1 - Math.pow(v / targetV, 4) - Math.pow(sStar / g, 2));
    return clamp(acc, -agent.brake * 1.3, agent.accel);
  }

  private hasOpposingConflict(agent: TrafficAgent, lane: Lane): boolean {
    const node = this.graph.nodes[lane.toNode];
    if (!node) return false;
    for (const inId of node.inLanes) {
      const other = this.graph.lanes[inId];
      if (other.segUid === lane.segUid) continue;
      const dot = other.dirX * lane.dirX + other.dirZ * lane.dirZ;
      if (dot > -0.35) continue;
      const b = this.laneBuckets[inId];
      if (!b || !b.length) continue;
      const front = b[b.length - 1];
      if (front === agent) continue;
      const dRemain = other.length - front.s;
      const sStopOther = other.length - other.stopBack;
      if (front.s > sStopOther || (dRemain < 18 && front.speed > 0.8)) return true;
    }
    // Встречные уже на кривых (в пределах узла)
    for (const c of this.usedConnectors) {
      const from = this.graph.lanes[c.fromLaneId];
      if (!from || from.toNode !== node.id) continue;
      const dot = from.dirX * lane.dirX + from.dirZ * lane.dirZ;
      if (dot > -0.35) continue;
      const cb = this.conBuckets.get(c);
      if (cb && cb.length) return true;
    }
    return false;
  }

  private updatePose(agent: TrafficAgent): void {
    if (agent.mode === 'lane') {
      const lane = this.graph.lanes[agent.laneId];
      if (!lane) return;
      const t = lane.length > 1e-4 ? agent.s / lane.length : 0;
      agent.x = lane.sx + (lane.ex - lane.sx) * t;
      agent.y = lane.sy + (lane.ey - lane.sy) * t;
      agent.z = lane.sz + (lane.ez - lane.sz) * t;
      agent.dirX = lane.dirX;
      agent.dirZ = lane.dirZ;
      agent.yaw = Math.atan2(-lane.dirZ, lane.dirX);
    } else if (agent.connector) {
      const sample = sampleConnector(agent.connector, agent.conS);
      agent.x = sample.x;
      agent.y = sample.y;
      agent.z = sample.z;
      const tl = Math.hypot(sample.tx, sample.tz);
      if (tl > 1e-5) {
        agent.dirX = sample.tx / tl;
        agent.dirZ = sample.tz / tl;
        agent.yaw = Math.atan2(-agent.dirZ, agent.dirX);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Корзины и лидеры
  // -------------------------------------------------------------------------

  private rebuildBucketsAndLeaders(): void {
    const n = this.graph.lanes.length;
    if (this.laneBuckets.length !== n) this.laneBuckets = new Array(n);
    this.usedLaneIds.length = 0;
    this.usedConnectors.length = 0;
    for (const c of this.conBuckets.values()) c.length = 0;

    for (const agent of this.agents) {
      if (agent.mode === 'lane') {
        let b = this.laneBuckets[agent.laneId];
        if (!b) {
          b = [];
          this.laneBuckets[agent.laneId] = b;
        }
        if (b.length === 0) this.usedLaneIds.push(agent.laneId);
        b.push(agent);
      } else if (agent.connector) {
        let b = this.conBuckets.get(agent.connector);
        if (!b) {
          b = [];
          this.conBuckets.set(agent.connector, b);
        }
        if (b.length === 0) this.usedConnectors.push(agent.connector);
        b.push(agent);
      }
    }
    for (const id of this.usedLaneIds) {
      const b = this.laneBuckets[id];
      if (b && b.length > 1) b.sort((a, c) => a.s - c.s);
    }
    for (const c of this.usedConnectors) {
      const b = this.conBuckets.get(c);
      if (b && b.length > 1) b.sort((a, c2) => a.conS - c2.conS);
    }
  }

  private clearBuckets(): void {
    for (const id of this.usedLaneIds) {
      const b = this.laneBuckets[id];
      if (b) b.length = 0;
    }
    this.usedLaneIds.length = 0;
    this.usedConnectors.length = 0;
    for (const c of this.conBuckets.values()) c.length = 0;
  }

  /** Для тестов/отладки: число агентов и их состояние. */
  agentCount(): number {
    return this.agents.length;
  }
}
