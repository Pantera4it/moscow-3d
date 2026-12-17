/**
 * Пешеходная симуляция D3 (чистый TypeScript, без Three.js/Cesium).
 *
 * Пешеходы ходят по тротуарам вдоль реальных улиц (граф полос → рёбра тротуаров,
 * смещённые от оси дороги на ширину проезжей части + бордюр + половину тротуара).
 * На перекрёстках:
 *  - продолжение вдоль улицы пересекает поперечную улицу по «зебре» — только на
 *    разрешающий сигнал светофора (или при отсутствии близких машин на нерегулируемом узле);
 *  - поворот направо идёт по углу без перехода проезжей части;
 *  - поворот налево пересекает свою улицу — по сигналу для её оси;
 *  - на тупике пешеход разворачивается.
 * Правостороннее движение пешеходов: каждый держится правее по ходу (+0.5 м),
 * встречные потоки расходятся; при сближении — простое боковое уклонение и снижение скорости.
 *
 * Модуль не зависит от Three.js/Cesium; рендерер (PedestrianSystem) только читает агентов.
 */
import { pedestrianCrossState, type LaneGraph } from './graph';

const PED_MIN_RANK = 4;
const KEEP_RIGHT_M = 0.5;
const PED_EDGE_STEP = 1 / 30;

export interface PedEdge {
  id: number;
  segUid: number;
  aNode: number;
  bNode: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  ux: number;
  uz: number;
  len: number;
  halfW: number;
  rank: number;
  name: string | null;
  sideOffset: number;
  trimA: number;
  trimB: number;
}

export interface PedNetwork {
  edges: PedEdge[];
  /** Рёбра, примыкающие к каждому узлу графа: [edgeId, конец (0 — aNode, 1 — bNode)]. */
  nodeEdges: { edgeId: number; end: 0 | 1 }[][];
  graph: LaneGraph;
}

function sidewalkWidthGuess(rank: number): number {
  if (rank >= 8) return 2.2;
  if (rank === 7) return 2.0;
  if (rank === 6) return 1.7;
  if (rank === 5) return 1.4;
  return 1.0;
}

export function buildPedNetwork(graph: LaneGraph): PedNetwork {
  const edges: PedEdge[] = [];
  const nodeEdges: { edgeId: number; end: 0 | 1 }[][] = graph.nodes.map(() => []);
  const edgeBySeg = new Map<number, PedEdge>();

  for (const [segUid, groups] of graph.laneGroupsBySegment) {
    const fwd = groups.fwd;
    const rev = groups.rev;
    const anyLaneId = fwd.length ? fwd[0] : rev.length ? rev[0] : -1;
    if (anyLaneId < 0) continue;
    const lane = graph.lanes[anyLaneId];
    if (lane.rank < PED_MIN_RANK) continue;
    let aNode: number;
    let bNode: number;
    if (fwd.length) {
      aNode = lane.fromNode;
      bNode = lane.toNode;
    } else {
      aNode = lane.toNode;
      bNode = lane.fromNode;
    }
    const na = graph.nodes[aNode];
    const nb = graph.nodes[bNode];
    const dx = nb.x - na.x;
    const dz = nb.z - na.z;
    const len = Math.hypot(dx, dz);
    if (len < 2.5) continue;
    const casing = lane.halfW + (lane.halfW * 2 >= 6 ? 0.75 : 0.45);
    const sideOffset = casing + sidewalkWidthGuess(lane.rank) * 0.5;
    const edge: PedEdge = {
      id: edges.length,
      segUid,
      aNode,
      bNode,
      ax: na.x,
      ay: na.y,
      az: na.z,
      bx: nb.x,
      by: nb.y,
      bz: nb.z,
      ux: dx / len,
      uz: dz / len,
      len,
      halfW: lane.halfW,
      rank: lane.rank,
      name: lane.name,
      sideOffset,
      trimA: 0.7,
      trimB: 0.7,
    };
    edges.push(edge);
    edgeBySeg.set(segUid, edge);
    nodeEdges[aNode].push({ edgeId: edge.id, end: 0 });
    nodeEdges[bNode].push({ edgeId: edge.id, end: 1 });
  }

  // Обрезка тротуаров у перекрёстков: на углах остаётся место для перехода поперечных улиц
  for (let nodeId = 0; nodeId < nodeEdges.length; nodeId++) {
    const inc = nodeEdges[nodeId];
    if (inc.length < 3) continue;
    for (const item of inc) {
      const edge = edges[item.edgeId];
      let otherMax = 0;
      for (const o of inc) {
        if (o.edgeId === item.edgeId) continue;
        const oe = edges[o.edgeId];
        const casing = oe.halfW + (oe.halfW * 2 >= 6 ? 0.75 : 0.45);
        if (casing > otherMax) otherMax = casing;
      }
      const trim = Math.min(15, Math.max(2.2, otherMax + 1.2));
      if (item.end === 0) edge.trimA = trim;
      else edge.trimB = trim;
    }
  }
  return { edges, nodeEdges, graph };
}

export interface Pedestrian {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  dirX: number;
  dirZ: number;
  speed: number;
  desiredSpeed: number;
  phase: number;
  mode: 'edge' | 'wait' | 'transition';
  edgeId: number;
  dir: 1 | -1;
  side: 1 | -1;
  /** Пройденный путь по ребру (от начала тротуара в направлении движения), м. */
  s: number;
  walkLen: number;
  // Запланированный переход/поворот
  pendingEdgeId: number;
  pendingDir: 1 | -1;
  pendingSide: 1 | -1;
  pendingGateAxis: number; // -2 не регулируется, -1 нерегулируемый перекрёсток, 0/1 ось светофора
  pendingNodeId: number;
  pendingCrossDist: number;
  // Переход (пересечение проезжей части / угол)
  transX0: number;
  transY0: number;
  transZ0: number;
  transX1: number;
  transY1: number;
  transZ1: number;
  transS: number;
  transLen: number;
  transNextEdgeId: number;
  transNextDir: 1 | -1;
  transNextSide: 1 | -1;
  avoid: number;
  reason: 'none' | 'signal' | 'traffic' | 'leader';
  rngState: number;
  variantSeed: number;
  distanceFromCenter: number;
}

export interface PedUpdateParams {
  centerX: number;
  centerZ: number;
  radiusM: number;
  targetCount: number;
  enabled: boolean;
  paused: boolean;
  /** Проверка безопасности перехода на нерегулируемом узле (запрос к TrafficSimulation). */
  isCrossingSafe?: (nodeId: number, lookaheadM: number) => boolean;
}

export interface PedStats {
  total: number;
  walking: number;
  waitingSignal: number;
  waitingTraffic: number;
  inTransition: number;
  edges: number;
}

function pedRand(a: Pedestrian): number {
  let t = (a.rngState = (a.rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

interface EdgePose {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
}

/** Позиция на тротуаре ребра: dir — направление (1 a→b, −1 b→a), s — путь от обрезанного начала. */
function edgePose(net: PedNetwork, edge: PedEdge, dir: 1 | -1, side: 1 | -1, s: number, avoid: number): EdgePose {
  const trimStart = dir === 1 ? edge.trimA : edge.trimB;
  const d0 = clamp(trimStart + s, 0, edge.len);
  const tx = edge.ux * dir;
  const tz = edge.uz * dir;
  const rx = -tz;
  const rz = tx;
  const lat = side * edge.sideOffset + KEEP_RIGHT_M + avoid;
  return {
    x: edge.ax + edge.ux * d0 + rx * lat,
    y: edge.ay + (edge.by - edge.ay) * (d0 / edge.len),
    z: edge.az + edge.uz * d0 + rz * lat,
    tx,
    tz,
    rx,
    rz,
  };
}

function edgeWalkLen(edge: PedEdge, dir: 1 | -1): number {
  const trimStart = dir === 1 ? edge.trimA : edge.trimB;
  const trimEnd = dir === 1 ? edge.trimB : edge.trimA;
  return edge.len - trimStart - trimEnd;
}

export class PedestrianSimulation {
  network: PedNetwork;
  readonly agents: Pedestrian[] = [];
  private nextId = 1;
  private rngState = 0x7f3a21c9;
  private simTime = 0;
  private accum = 0;

  constructor(graph: LaneGraph) {
    this.network = buildPedNetwork(graph);
  }

  setGraph(graph: LaneGraph): void {
    this.network = buildPedNetwork(graph);
    const kept: Pedestrian[] = [];
    for (const a of this.agents) {
      const near = this.findNearestEdge(a.x, a.z, 22);
      if (!near) continue;
      a.edgeId = near.edge.id;
      a.dir = near.dir;
      a.side = 1;
      a.walkLen = edgeWalkLen(near.edge, near.dir);
      a.s = clamp(near.s, 0.2, Math.max(0.2, a.walkLen - 0.2));
      a.mode = 'edge';
      a.pendingEdgeId = -1;
      a.avoid = 0;
      kept.push(a);
    }
    this.agents.length = 0;
    for (const a of kept) this.agents.push(a);
  }

  private findNearestEdge(x: number, z: number, maxDist: number): { edge: PedEdge; dir: 1 | -1; s: number } | null {
    let best: { edge: PedEdge; dir: 1 | -1; s: number; d: number } | null = null;
    for (const edge of this.network.edges) {
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const t = clamp(((x - edge.ax) * dx + (z - edge.az) * dz) / l2, 0, 1);
      const px = edge.ax + dx * t;
      const pz = edge.az + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < maxDist && (!best || d < best.d)) {
        const dist = Math.sqrt(l2);
        const dir: 1 | -1 = 1;
        best = { edge, dir, s: t * dist - edge.trimA, d };
      }
    }
    return best;
  }

  private random(): number {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private spawn(centerX: number, centerZ: number, radiusM: number): boolean {
    const candidates: PedEdge[] = [];
    for (const edge of this.network.edges) {
      const mx = (edge.ax + edge.bx) * 0.5;
      const mz = (edge.az + edge.bz) * 0.5;
      if (Math.hypot(mx - centerX, mz - centerZ) <= radiusM) candidates.push(edge);
    }
    if (!candidates.length) return false;
    for (let attempt = 0; attempt < 8; attempt++) {
      const edge = candidates[Math.floor(this.random() * candidates.length)];
      const dir: 1 | -1 = this.random() < 0.5 ? 1 : -1;
      const walkLen = edgeWalkLen(edge, dir);
      if (walkLen < 1) continue;
      const s = 0.5 + this.random() * (walkLen - 1);
      const side: 1 | -1 = this.random() < 0.5 ? 1 : -1;
      const p = edgePose(this.network, edge, dir, side, s, 0);
      let busy = false;
      for (const a of this.agents) {
        if (Math.hypot(a.x - p.x, a.z - p.z) < 1.2) {
          busy = true;
          break;
        }
      }
      if (busy) continue;
      const desiredSpeed = 1.15 + this.random() * 0.55;
      const agent: Pedestrian = {
        id: this.nextId++,
        x: p.x,
        y: p.y + 0.02,
        z: p.z,
        yaw: Math.atan2(-p.tz, p.tx),
        dirX: p.tx,
        dirZ: p.tz,
        speed: desiredSpeed * 0.8,
        desiredSpeed,
        phase: this.random() * 6.28,
        mode: 'edge',
        edgeId: edge.id,
        dir,
        side,
        s,
        walkLen,
        pendingEdgeId: -1,
        pendingDir: 1,
        pendingSide: 1,
        pendingGateAxis: -2,
        pendingNodeId: -1,
        pendingCrossDist: 0,
        transX0: 0,
        transY0: 0,
        transZ0: 0,
        transX1: 0,
        transY1: 0,
        transZ1: 0,
        transS: 0,
        transLen: 0,
        transNextEdgeId: -1,
        transNextDir: 1,
        transNextSide: 1,
        avoid: 0,
        reason: 'none',
        rngState: (Math.floor(this.random() * 0x7fffffff) ^ 0x31c8f7a3) | 1,
        variantSeed: this.random(),
        distanceFromCenter: 0,
      };
      this.agents.push(agent);
      return true;
    }
    return false;
  }

  update(dt: number, params: PedUpdateParams): void {
    if (params.paused) {
      this.ensurePopulation(params);
      return;
    }
    const clampedDt = clamp(dt, 0, 0.1);
    this.accum += clampedDt;
    let steps = 0;
    while (this.accum >= PED_EDGE_STEP && steps < 2) {
      this.accum -= PED_EDGE_STEP;
      this.step(PED_EDGE_STEP, params);
      steps++;
    }
    if (steps === 2) this.accum = 0;
  }

  private step(dt: number, params: PedUpdateParams): void {
    this.simTime += dt;
    this.ensurePopulation(params);
    const net = this.network;
    const graph = net.graph;
    const count = this.agents.length;

    // Простая пространственная сетка для избегания столкновений (ячейки 2 м)
    const grid = new Map<number, number[]>();
    const cellOf = (x: number, z: number): number => (Math.floor(x * 0.5) + 2048) * 4096 + (Math.floor(z * 0.5) + 2048);
    for (let i = 0; i < count; i++) {
      const a = this.agents[i];
      const key = cellOf(a.x, a.z);
      let list = grid.get(key);
      if (!list) {
        list = [];
        grid.set(key, list);
      }
      list.push(i);
    }

    for (let i = 0; i < count; i++) {
      const agent = this.agents[i];
      agent.reason = 'none';
      let speedFactor = 1;

      // Соседи: замедление перед идущим впереди и боковое уклонение
      const key = cellOf(agent.x, agent.z);
      const cx = Math.floor(agent.x * 0.5) + 2048;
      const cz = Math.floor(agent.z * 0.5) + 2048;
      let avoidTarget = 0;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const list = grid.get((cx + ox) * 4096 + (cz + oz));
          if (!list) continue;
          for (const j of list) {
            if (j === i) continue;
            const other = this.agents[j];
            const dx = other.x - agent.x;
            const dz = other.z - agent.z;
            const d2 = dx * dx + dz * dz;
            if (d2 > 2.25) continue;
            const d = Math.sqrt(d2) || 0.001;
            const ahead = dx * agent.dirX + dz * agent.dirZ;
            const right = dx * -agent.dirZ + dz * agent.dirX;
            if (ahead > 0 && ahead < 0.9 && Math.abs(right) < 0.45) {
              speedFactor = Math.min(speedFactor, ahead < 0.45 ? 0.15 : 0.55);
              agent.reason = 'leader';
            }
            if (d < 1.0) {
              // уклоняемся в сторону, противоположную соседу (в системе «вправо»)
              const push = -Math.sign(right || 1) * (1.0 - d);
              avoidTarget += push;
            }
          }
        }
      }
      avoidTarget = clamp(avoidTarget * 0.6, -0.4, 0.4);
      if (agent.mode !== 'edge') avoidTarget = 0;
      agent.avoid += (avoidTarget - agent.avoid) * Math.min(1, dt * 5);

      if (agent.mode === 'wait') {
        agent.speed = 0;
        const nodeId = agent.pendingNodeId;
        const gateAxis = agent.pendingGateAxis;
        let allowed = true;
        let reason: 'signal' | 'traffic' = 'signal';
        if (gateAxis >= 0) {
          allowed = pedestrianCrossState(graph, nodeId, gateAxis, this.simTime) === 'walk';
          reason = 'signal';
        } else if (gateAxis === -1) {
          allowed = params.isCrossingSafe ? params.isCrossingSafe(nodeId, 12) : true;
          reason = 'traffic';
        }
        if (allowed) {
          this.startTransition(agent, net);
        } else {
          agent.reason = reason;
        }
        continue;
      }

      if (agent.mode === 'transition') {
        agent.speed = agent.desiredSpeed * 0.95;
        agent.transS += agent.speed * dt;
        const t = agent.transLen > 1e-4 ? clamp(agent.transS / agent.transLen, 0, 1) : 1;
        agent.x = agent.transX0 + (agent.transX1 - agent.transX0) * t;
        agent.y = agent.transY0 + (agent.transY1 - agent.transY0) * t;
        agent.z = agent.transZ0 + (agent.transZ1 - agent.transZ0) * t;
        const dx = agent.transX1 - agent.transX0;
        const dz = agent.transZ1 - agent.transZ0;
        const dl = Math.hypot(dx, dz);
        if (dl > 1e-4) {
          agent.dirX = dx / dl;
          agent.dirZ = dz / dl;
          agent.yaw = Math.atan2(-agent.dirZ, agent.dirX);
        }
        if (agent.transS >= agent.transLen) {
          agent.mode = 'edge';
          agent.edgeId = agent.transNextEdgeId;
          agent.dir = agent.transNextDir;
          agent.side = agent.transNextSide;
          agent.s = 0;
          agent.walkLen = edgeWalkLen(net.edges[agent.edgeId], agent.dir);
          agent.pendingEdgeId = -1;
          agent.avoid = 0;
        }
        continue;
      }

      // mode === 'edge'
      const edge = net.edges[agent.edgeId];
      if (!edge) {
        agent.mode = 'edge';
        agent.edgeId = 0;
        continue;
      }
      const targetSpeed = agent.desiredSpeed * speedFactor;
      const accel = targetSpeed > agent.speed ? 2.2 : 6.0;
      agent.speed += clamp(targetSpeed - agent.speed, -accel * dt, accel * dt);
      agent.s += agent.speed * dt;

      // Планирование на подходе к концу тротуара
      const remaining = agent.walkLen - agent.s;
      if (remaining < 2.2 && agent.pendingEdgeId < 0) {
        this.planNext(agent, edge);
      }

      if (agent.s >= agent.walkLen) {
        agent.s = agent.walkLen;
        agent.speed = 0;
        if (agent.pendingEdgeId < 0) this.planNext(agent, edge);
        const gateAxis = agent.pendingGateAxis;
        let allowed = true;
        if (agent.pendingEdgeId >= 0 || gateAxis !== -2) {
          if (gateAxis >= 0) {
            allowed = pedestrianCrossState(graph, agent.pendingNodeId, gateAxis, this.simTime) === 'walk';
            if (!allowed) agent.reason = 'signal';
          } else if (gateAxis === -1) {
            allowed = params.isCrossingSafe ? params.isCrossingSafe(agent.pendingNodeId, 12) : true;
            if (!allowed) agent.reason = 'traffic';
          }
        }
        if (!allowed) {
          agent.mode = 'wait';
        } else if (agent.pendingEdgeId >= 0) {
          this.startTransition(agent, net);
        } else {
          // Тупик без продолжения — разворот на месте
          agent.dir = (agent.dir * -1) as 1 | -1;
          agent.s = 0;
          agent.walkLen = edgeWalkLen(edge, agent.dir);
          agent.side = 1;
        }
        continue;
      }

      const pose = edgePose(net, edge, agent.dir, agent.side, agent.s, agent.avoid);
      agent.x = pose.x;
      agent.y = pose.y + 0.02 + Math.sin(this.simTime * 8 + agent.phase) * 0.025 * Math.min(1, agent.speed);
      agent.z = pose.z;
      agent.dirX = pose.tx;
      agent.dirZ = pose.tz;
      agent.yaw = Math.atan2(-pose.tz, pose.tx);
    }

    // Выселение за пределами радиуса и лишних
    const maxD = params.radiusM * 1.2;
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i];
      a.distanceFromCenter = Math.hypot(a.x - params.centerX, a.z - params.centerZ);
      if (a.distanceFromCenter > maxD) this.agents.splice(i, 1);
    }
    const target = params.enabled ? params.targetCount : 0;
    let excess = this.agents.length - target;
    if (excess > 4) {
      let removed = 0;
      for (let i = this.agents.length - 1; i >= 0 && removed < 10; i--) {
        if (this.agents[i].distanceFromCenter > params.radiusM * 0.45) {
          this.agents.splice(i, 1);
          removed++;
        }
      }
    }
  }

  private ensurePopulation(params: PedUpdateParams): void {
    if (!params.enabled) return;
    let toSpawn = Math.min(4, Math.max(0, params.targetCount - this.agents.length));
    while (toSpawn-- > 0) {
      if (!this.spawn(params.centerX, params.centerZ, params.radiusM)) break;
    }
    // Если перебор (после уменьшения плотности) — удаляем лишних не чаще 10 за шаг
    let excess = this.agents.length - params.targetCount;
    if (excess > 0) {
      let removed = 0;
      for (let i = this.agents.length - 1; i >= 0 && removed < Math.min(10, excess); i--) {
        if (this.agents[i].distanceFromCenter > params.radiusM * 0.4) {
          this.agents.splice(i, 1);
          removed++;
        }
      }
    }
  }

  private planNext(agent: Pedestrian, edge: PedEdge): void {
    const net = this.network;
    const graph = net.graph;
    const nodeId = agent.dir === 1 ? edge.bNode : edge.aNode;
    const inc = net.nodeEdges[nodeId] ?? [];
    const endPose = edgePose(net, edge, agent.dir, agent.side, agent.walkLen, 0);
    const tCurX = agent.dir === 1 ? edge.ux : -edge.ux;
    const tCurZ = agent.dir === 1 ? edge.uz : -edge.uz;

    interface Option {
      edge: PedEdge;
      dir: 1 | -1;
      side: 1 | -1;
      kind: 'straight' | 'right' | 'left' | 'uturn';
      gateAxis: number;
      dist: number;
      weight: number;
    }
    const options: Option[] = [];
    const node = graph.nodes[nodeId];
    const nodeSignal = node ? node.signal : null;
    const ownAxis = node && node.segmentAxis.has(edge.segUid) ? node.segmentAxis.get(edge.segUid)! : -1;
    const degree = inc.length;

    for (const item of inc) {
      const cand = net.edges[item.edgeId];
      if (!cand) continue;
      // Направление «от узла»
      const outDir: 1 | -1 = item.end === 0 ? 1 : -1;
      const tOutX = outDir === 1 ? cand.ux : -cand.ux;
      const tOutZ = outDir === 1 ? cand.uz : -cand.uz;
      const cross = tCurX * tOutZ - tCurZ * tOutX;
      const dot = tCurX * tOutX + tCurZ * tOutZ;
      const ang = Math.atan2(cross, dot);
      let kind: Option['kind'];
      if (item.edgeId === agent.edgeId) kind = 'uturn';
      else if (Math.abs(ang) <= 0.9) kind = 'straight';
      else if (ang > 0) kind = 'right';
      else kind = 'left';

      // Выбор стороны по ближайшей точке начала тротуара
      const pPlus = edgePose(net, cand, outDir, 1, 0, 0);
      const pMinus = edgePose(net, cand, outDir, -1, 0, 0);
      const dPlus = Math.hypot(pPlus.x - endPose.x, pPlus.z - endPose.z);
      const dMinus = Math.hypot(pMinus.x - endPose.x, pMinus.z - endPose.z);
      const side: 1 | -1 = dPlus <= dMinus ? 1 : -1;
      const startPose = side === 1 ? pPlus : pMinus;
      const dist = Math.hypot(startPose.x - endPose.x, startPose.z - endPose.z);

      // Определение пересекаемой проезжей части
      let gateAxis = -2;
      if (kind === 'straight') {
        if (degree >= 3) {
          if (nodeSignal && ownAxis >= 0) gateAxis = 1 - ownAxis;
          else gateAxis = -1;
        }
      } else if (kind === 'left') {
        if (degree >= 3) {
          if (nodeSignal && ownAxis >= 0) gateAxis = ownAxis;
          else gateAxis = -1;
        }
      } else if (kind === 'uturn') {
        // Разворот допускается только в тупике как запасной вариант
      }
      const w = kind === 'straight' ? 0.55 : kind === 'right' ? 0.24 : kind === 'left' ? 0.21 : 0;
      if (kind === 'uturn' && degree > 1) continue;
      options.push({ edge: cand, dir: outDir, side, kind, gateAxis, dist, weight: w || 0.1 });
    }

    if (!options.length) {
      // Тупик: разворот на том же ребре
      agent.pendingEdgeId = edge.id;
      agent.pendingDir = (agent.dir * -1) as 1 | -1;
      agent.pendingSide = 1;
      agent.pendingGateAxis = -2;
      agent.pendingNodeId = nodeId;
      agent.pendingCrossDist = edgePose(net, edge, agent.pendingDir, 1, 0, 0).x;
      return;
    }
    let totalW = 0;
    for (const o of options) totalW += o.weight;
    let r = pedRand(agent) * totalW;
    let chosen = options[options.length - 1];
    for (const o of options) {
      r -= o.weight;
      if (r <= 0) {
        chosen = o;
        break;
      }
    }
    agent.pendingEdgeId = chosen.edge.id;
    agent.pendingDir = chosen.dir;
    agent.pendingSide = chosen.side;
    agent.pendingGateAxis = chosen.gateAxis;
    agent.pendingNodeId = nodeId;
    agent.pendingCrossDist = chosen.dist;
  }

  private startTransition(agent: Pedestrian, net: PedNetwork): void {
    const edge = net.edges[agent.edgeId];
    const next = net.edges[agent.pendingEdgeId];
    if (!edge || !next) {
      agent.mode = 'edge';
      agent.pendingEdgeId = -1;
      return;
    }
    const endPose = edgePose(net, edge, agent.dir, agent.side, agent.walkLen, 0);
    const startPose = edgePose(net, next, agent.pendingDir, agent.pendingSide, 0, 0);
    agent.mode = 'transition';
    agent.transX0 = endPose.x;
    agent.transY0 = endPose.y + 0.02;
    agent.transZ0 = endPose.z;
    agent.transX1 = startPose.x;
    agent.transY1 = startPose.y + 0.02;
    agent.transZ1 = startPose.z;
    agent.transS = 0;
    agent.transLen = Math.max(0.05, Math.hypot(startPose.x - endPose.x, startPose.z - endPose.z));
    agent.transNextEdgeId = next.id;
    agent.transNextDir = agent.pendingDir;
    agent.transNextSide = agent.pendingSide;
    agent.pendingEdgeId = -1;
    agent.pendingGateAxis = -2;
    agent.x = endPose.x;
    agent.y = endPose.y + 0.02;
    agent.z = endPose.z;
  }

  getStats(): PedStats {
    let walking = 0;
    let waitingSignal = 0;
    let waitingTraffic = 0;
    let inTransition = 0;
    for (const a of this.agents) {
      if (a.mode === 'transition') inTransition++;
      else if (a.mode === 'wait') {
        if (a.reason === 'traffic') waitingTraffic++;
        else waitingSignal++;
      } else if (a.speed > 0.2) walking++;
    }
    return { total: this.agents.length, walking, waitingSignal, waitingTraffic, inTransition, edges: this.network.edges.length };
  }
}

/** Публичный доступ к позе пешехода на ребре (для отладки/тестов). */
export function debugPedEdgePose(edge: PedEdge, dir: 1 | -1, side: 1 | -1, s: number): { x: number; z: number; y: number } {
  const trimStart = dir === 1 ? edge.trimA : edge.trimB;
  const d0 = clamp(trimStart + s, 0, edge.len);
  const tx = edge.ux * dir;
  const tz = edge.uz * dir;
  const rx = -tz;
  const rz = tx;
  const lat = side * edge.sideOffset + KEEP_RIGHT_M;
  return { x: edge.ax + edge.ux * d0 + rx * lat, y: edge.ay + (edge.by - edge.ay) * (d0 / edge.len), z: edge.az + edge.uz * d0 + rz * lat };
}

export { PED_EDGE_STEP };
