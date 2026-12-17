/**
 * Three.js-система визуализации работы светофоров D3 (LivingAgentSystem):
 *  - статические корпуса автомобильных и пешеходных светофоров (InstancedMesh);
 *  - светящиеся лампы (отдельные InstancedMesh на цвет: красный/жёлтый/зелёный для авто,
 *    красный/зелёный для пешеходов) — переключаются по тем же фазам, что использует
 *    TrafficSimulation и PedestrianSimulation (axisVehicleState / pedestrianCrossState);
 *  - фазы синхронизированы с временем симуляции TrafficSystem (останавливаются на паузе);
 *  - строятся только для сигнализированных узлов текущего LaneGraph (CityGraphKeeper).
 */
import { Group, InstancedMesh, Matrix4, MeshBasicMaterial, MeshLambertMaterial, type BufferGeometry } from 'three';
import type { LivingAgentSystem, LivingUpdateFrame } from './LivingCity';
import type { CityGraphKeeper } from './CityGraphKeeper';
import { axisVehicleState, pedestrianCrossState, type GraphNode, type LaneGraph } from './graph';
import {
  buildLampGeometry,
  buildPedSignalHousingGeometry,
  buildTrafficLightHousingGeometry,
  mergeParts,
} from '../../three/models/livingModels';

interface VehicleHead {
  node: GraphNode;
  axis: number;
  housing: Matrix4;
  red: Matrix4;
  yellow: Matrix4;
  green: Matrix4;
}
interface PedHead {
  node: GraphNode;
  axis: number;
  housing: Matrix4;
  red: Matrix4;
  green: Matrix4;
}

export class TrafficLightSystem implements LivingAgentSystem {
  readonly name = 'trafficLights';
  readonly root = new Group();
  private readonly keeper: CityGraphKeeper;
  private readonly timeSource: () => number;
  private enabled = true;
  private paused = false;
  private graphVersion = -1;
  private vehicleHeads: VehicleHead[] = [];
  private pedHeads: PedHead[] = [];
  private housingVehicleMesh: InstancedMesh | null = null;
  private housingPedMesh: InstancedMesh | null = null;
  private lampRed: InstancedMesh | null = null;
  private lampYellow: InstancedMesh | null = null;
  private lampGreen: InstancedMesh | null = null;
  private pedRed: InstancedMesh | null = null;
  private pedGreen: InstancedMesh | null = null;
  private readonly lampRedMat = new MeshBasicMaterial({ color: 0xff3b30, toneMapped: false });
  private readonly lampYellowMat = new MeshBasicMaterial({ color: 0xffc83a, toneMapped: false });
  private readonly lampGreenMat = new MeshBasicMaterial({ color: 0x34d76a, toneMapped: false });
  private readonly lampPoleRedMat = new MeshBasicMaterial({ color: 0xff4b3f, toneMapped: false });
  private readonly lampPoleGreenMat = new MeshBasicMaterial({ color: 0x42e07a, toneMapped: false });
  private readonly housingMat = new MeshLambertMaterial({ vertexColors: true });
  private readonly vehicleLampGeo: BufferGeometry;
  private readonly pedLampGeo: BufferGeometry;
  private readonly vehicleHousingGeo: BufferGeometry;
  private readonly pedHousingGeo: BufferGeometry;
  private readonly tmpMat = new Matrix4();

  constructor(keeper: CityGraphKeeper, timeSource: () => number) {
    this.keeper = keeper;
    this.timeSource = timeSource;
    this.root.name = 'living-traffic-lights';
    this.vehicleHousingGeo = buildTrafficLightHousingGeometry();
    this.pedHousingGeo = buildPedSignalHousingGeometry();
    this.vehicleLampGeo = buildLampGeometry(0.21);
    this.pedLampGeo = buildLampGeometry(0.15);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.root.visible = enabled;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  update(frame: LivingUpdateFrame): void {
    void frame;
    const graph = this.keeper.current;
    if (graph && graph.version !== this.graphVersion) {
      this.graphVersion = graph.version;
      this.rebuild(graph);
    }
    if (!this.enabled) return;
    if (!graph || !this.housingVehicleMesh) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const time = this.timeSource();
    // Автомобильные светофоры
    let nRed = 0;
    let nYellow = 0;
    let nGreen = 0;
    for (const h of this.vehicleHeads) {
      const plan = h.node.signal;
      if (!plan) continue;
      const state = axisVehicleState(plan, h.axis, time);
      if (state === 'red' && this.lampRed) this.lampRed.setMatrixAt(nRed++, h.red);
      else if (state === 'yellow' && this.lampYellow) this.lampYellow.setMatrixAt(nYellow++, h.yellow);
      else if (this.lampGreen) this.lampGreen.setMatrixAt(nGreen++, h.green);
    }
    this.commitLamps(this.lampRed, nRed);
    this.commitLamps(this.lampYellow, nYellow);
    this.commitLamps(this.lampGreen, nGreen);
    // Пешеходные светофоры
    let pRed = 0;
    let pGreen = 0;
    for (const h of this.pedHeads) {
      const walk = pedestrianCrossState(graph, h.node.id, h.axis, time) === 'walk';
      if (walk && this.pedGreen) this.pedGreen.setMatrixAt(pGreen++, h.green);
      else if (this.pedRed) this.pedRed.setMatrixAt(pRed++, h.red);
    }
    this.commitLamps(this.pedRed, pRed);
    this.commitLamps(this.pedGreen, pGreen);
  }

  private commitLamps(mesh: InstancedMesh | null, count: number): void {
    if (!mesh) return;
    mesh.count = count;
    mesh.visible = count > 0;
    if (count > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  private clearMeshes(): void {
    for (const m of [this.housingVehicleMesh, this.housingPedMesh, this.lampRed, this.lampYellow, this.lampGreen, this.pedRed, this.pedGreen]) {
      if (!m) continue;
      m.removeFromParent();
      m.dispose();
    }
    this.housingVehicleMesh = null;
    this.housingPedMesh = null;
    this.lampRed = null;
    this.lampYellow = null;
    this.lampGreen = null;
    this.pedRed = null;
    this.pedGreen = null;
    this.vehicleHeads = [];
    this.pedHeads = [];
  }

  private rebuild(graph: LaneGraph): void {
    this.clearMeshes();
    const rot = new Matrix4();
    const scale1 = new Matrix4();
    const makeMatrix = (x: number, y: number, z: number, yaw: number): Matrix4 => {
      rot.makeRotationY(yaw);
      scale1.copy(rot).setPosition(x, y, z);
      return scale1.clone();
    };
    // --- автомобильные светофоры: по одному на подход (физический отрезок) к сигнальному узлу ---
    const vHeads: VehicleHead[] = [];
    const pHeads: PedHead[] = [];
    for (const node of graph.nodes) {
      if (!node.signal) continue;
      const incident = node.incidentSegUids;
      for (const segUid of incident) {
        const group = graph.laneGroupsBySegment.get(segUid);
        if (!group) continue;
        const axis = node.segmentAxis.get(segUid);
        if (axis === undefined) continue;
        // Входящие полосы этого отрезка в узел
        const inLaneIds = node.inLanes.filter((id) => graph.lanes[id].segUid === segUid);
        if (inLaneIds.length) {
          const lane = graph.lanes[inLaneIds[0]];
          const sLine = Math.max(0, lane.length - lane.stopBack);
          const t = lane.length > 1e-4 ? sLine / lane.length : 0;
          const px = lane.sx + (lane.ex - lane.sx) * t;
          const py = lane.sy + (lane.ey - lane.sy) * t;
          const pz = lane.sz + (lane.ez - lane.sz) * t;
          const rx = -lane.dirZ;
          const rz = lane.dirX;
          const bx = px + rx * 1.15;
          const bz = pz + rz * 1.15;
          const yaw = Math.atan2(-lane.dirX, -lane.dirZ);
          const fx = Math.sin(yaw);
          const fz = Math.cos(yaw);
          vHeads.push({
            node,
            axis,
            housing: makeMatrix(bx, py, bz, yaw),
            red: makeMatrix(bx + fx * 0.14, py + 3.48, bz + fz * 0.14, yaw),
            yellow: makeMatrix(bx + fx * 0.14, py + 3.18, bz + fz * 0.14, yaw),
            green: makeMatrix(bx + fx * 0.14, py + 2.88, bz + fz * 0.14, yaw),
          });
        }
        // --- пешеходные светофоры по обоим концам перехода через эту улицу ---
        const anyLaneId = group.fwd[0] ?? group.rev[0];
        if (anyLaneId === undefined) continue;
        const anyLane = graph.lanes[anyLaneId];
        if (anyLane.rank < 4) continue;
        // Внешнее направление отрезка из узла
        let outX: number;
        let outZ: number;
        if (anyLane.fromNode === node.id) {
          outX = anyLane.dirX;
          outZ = anyLane.dirZ;
        } else {
          outX = -anyLane.dirX;
          outZ = -anyLane.dirZ;
        }
        let otherMaxCasing = 0;
        for (const oUid of incident) {
          if (oUid === segUid) continue;
          const og = graph.laneGroupsBySegment.get(oUid);
          const ol = og ? (og.fwd[0] ?? og.rev[0]) : undefined;
          if (ol === undefined) continue;
          const oLane = graph.lanes[ol];
          const casing = oLane.halfW + (oLane.halfW * 2 >= 6 ? 0.75 : 0.45);
          if (casing > otherMaxCasing) otherMaxCasing = casing;
        }
        const trim = Math.min(15, Math.max(2.2, (otherMaxCasing > 0 ? otherMaxCasing : anyLane.halfW + 0.75) + 1.2));
        const cx = node.x + outX * trim;
        const cz = node.z + outZ * trim;
        const cy = node.y;
        const rightX = -outZ;
        const rightZ = outX;
        const lat = anyLane.halfW + 1.6;
        const spots: { x: number; z: number; yaw: number }[] = [
          { x: cx + rightX * lat, z: cz + rightZ * lat, yaw: Math.atan2(-rightX, -rightZ) },
          { x: cx - rightX * lat, z: cz - rightZ * lat, yaw: Math.atan2(rightX, rightZ) },
        ];
        for (const s of spots) {
          const fx = Math.sin(s.yaw);
          const fz = Math.cos(s.yaw);
          pHeads.push({
            node,
            axis,
            housing: makeMatrix(s.x, cy, s.z, s.yaw),
            red: makeMatrix(s.x + fx * 0.11, cy + 2.75, s.z + fz * 0.11, s.yaw),
            green: makeMatrix(s.x + fx * 0.11, cy + 2.49, s.z + fz * 0.11, s.yaw),
          });
        }
      }
    }
    this.vehicleHeads = vHeads;
    this.pedHeads = pHeads;

    const createStatic = (geo: BufferGeometry, list: { housing: Matrix4 }[], name: string): InstancedMesh | null => {
      if (!list.length) return null;
      const mesh = new InstancedMesh(geo, this.housingMat, list.length);
      for (let i = 0; i < list.length; i++) mesh.setMatrixAt(i, list[i].housing);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
      return mesh;
    };
    const createLamp = (geo: BufferGeometry, mat: MeshBasicMaterial, cap: number, name: string): InstancedMesh | null => {
      if (cap <= 0) return null;
      const mesh = new InstancedMesh(geo, mat, cap);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
      return mesh;
    };
    this.housingVehicleMesh = createStatic(this.vehicleHousingGeo, vHeads, 'signal-housings-vehicle');
    this.housingPedMesh = createStatic(this.pedHousingGeo, pHeads, 'signal-housings-ped');
    this.lampRed = createLamp(this.vehicleLampGeo, this.lampRedMat, vHeads.length, 'signal-red');
    this.lampYellow = createLamp(this.vehicleLampGeo, this.lampYellowMat, vHeads.length, 'signal-yellow');
    this.lampGreen = createLamp(this.vehicleLampGeo, this.lampGreenMat, vHeads.length, 'signal-green');
    this.pedRed = createLamp(this.pedLampGeo, this.lampPoleRedMat, pHeads.length, 'signal-ped-red');
    this.pedGreen = createLamp(this.pedLampGeo, this.lampPoleGreenMat, pHeads.length, 'signal-ped-green');
    void this.tmpMat;
    void this.paused;
  }

  getStats(): { signalNodes: number; vehicleHeads: number; pedHeads: number } {
    return { signalNodes: this.keeper.current ? this.keeper.current.stats.signalNodes : 0, vehicleHeads: this.vehicleHeads.length, pedHeads: this.pedHeads.length };
  }

  dispose(): void {
    this.clearMeshes();
    this.vehicleLampGeo.dispose();
    this.pedLampGeo.dispose();
    this.vehicleHousingGeo.dispose();
    this.pedHousingGeo.dispose();
    this.housingMat.dispose();
    this.lampRedMat.dispose();
    this.lampYellowMat.dispose();
    this.lampGreenMat.dispose();
    this.lampPoleRedMat.dispose();
    this.lampPoleGreenMat.dispose();
    void mergeParts;
  }
}
