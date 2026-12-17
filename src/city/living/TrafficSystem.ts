/**
 * Three.js-система дорожного транспорта D3 (LivingAgentSystem + LivingInteractiveSystem):
 *  - владеет LaneGraph (через CityGraphKeeper) и симуляцией TrafficSimulation;
 *  - строит симуляционные маршруты автобусов/электробусов по графу и остановкам;
 *  - рисует все автомобили и общественный транспорт через InstancedMesh (детальная и
 *    упрощённая геометрия по дистанции/высоте камеры);
 *  - поддерживает выбор мышью (getPickables/describeAgent) и настройки (тип, плотность, пауза).
 */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshLambertMaterial } from 'three';
import type { LivingUpdateFrame, LivingAgentSystem, LivingAgentInfo, LivingInteractiveSystem, LivingPickPoint, LivingCity } from './LivingCity';
import { CityGraphKeeper } from './CityGraphKeeper';
import type { LaneGraph } from './graph';
import { TrafficSimulation, VEHICLE_SPECS, type BlockReason, type TrafficAgent, type TransitRoute } from './trafficSim';
import { buildSimulatedBusRoutes } from './transitRoutes';
import { CITY_QUALITY, type QualityKey } from '../../app/config';
import {
  getVehicleVariants,
  getVariantGroups,
  disposeVehicleVariants,
  type VehicleModelVariant,
  type VehicleCategoryId,
} from '../../three/models/livingModels';

export interface TrafficSystemSettings {
  carsEnabled: boolean;
  transitEnabled: boolean;
  /** Плотность транспорта 0..1. */
  density: number;
  paused: boolean;
}

const CATEGORY_LABEL: Record<VehicleCategoryId, { title: string; kind: string }> = {
  car: { title: 'Автомобиль', kind: 'Автомобиль' },
  taxi: { title: 'Такси', kind: 'Такси' },
  van: { title: 'Фургон', kind: 'Фургон' },
  truck: { title: 'Грузовик', kind: 'Грузовик' },
  bus: { title: 'Автобус', kind: 'Автобус' },
  electrobus: { title: 'Электробус', kind: 'Электробус' },
};

function stateText(reason: BlockReason, speed: number): string {
  switch (reason) {
    case 'signal':
      return 'стоит на красный свет';
    case 'conflict':
      return 'уступает / ждёт';
    case 'busStop':
      return 'подъезжает к остановке';
    case 'dwell':
      return 'остановка (посадка/высадка)';
    case 'leader':
      return speed < 0.3 ? 'ждёт в очереди' : 'снизил скорость за транспортом';
    default:
      return speed < 0.3 ? 'остановлен' : 'едет';
  }
}

interface VariantMeshes {
  variant: VehicleModelVariant;
  detail: InstancedMesh;
  lod: InstancedMesh;
  detailAgents: TrafficAgent[];
  lodAgents: TrafficAgent[];
}

export class TrafficSystem implements LivingAgentSystem, LivingInteractiveSystem {
  readonly name = 'traffic';
  readonly root = new Group();
  private readonly keeper: CityGraphKeeper;
  private readonly material: MeshLambertMaterial;
  private readonly variants: VehicleModelVariant[];
  private readonly groups: Record<VehicleCategoryId, number[]>;
  private readonly meshes: VariantMeshes[] = [];
  private readonly bucketDetail: TrafficAgent[][] = [];
  private readonly bucketLod: TrafficAgent[][] = [];
  private readonly capacity: number;
  private graph: LaneGraph | null = null;
  private sim: TrafficSimulation | null = null;
  private routes: TransitRoute[] = [];
  private quality: QualityKey;
  private settings: TrafficSystemSettings = { carsEnabled: true, transitEnabled: true, density: 0.6, paused: false };
  private readonly tmpMat = new Matrix4();
  private simTimeFallback = 0;


  constructor(keeper: CityGraphKeeper, quality: QualityKey) {
    this.keeper = keeper;
    this.quality = quality;
    this.root.name = 'living-traffic';
    this.material = new MeshLambertMaterial({ vertexColors: true });
    this.variants = getVehicleVariants();
    this.groups = getVariantGroups();
    this.capacity = Math.max(CITY_QUALITY.high.maxCars + 8, 320);
    for (let i = 0; i < this.variants.length; i++) {
      const variant = this.variants[i];
      const detail = new InstancedMesh(variant.detail, this.material, this.capacity);
      const lod = new InstancedMesh(variant.lod, this.material, this.capacity);
      for (const mesh of [detail, lod]) {
        mesh.name = `traffic-${variant.category}-${variant.id}`;
        mesh.count = 0;
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.matrixAutoUpdate = false;
        this.root.add(mesh);
      }
      detail.castShadow = true;
      this.meshes.push({ variant, detail, lod, detailAgents: [], lodAgents: [] });
      this.bucketDetail.push([]);
      this.bucketLod.push([]);
    }
  }

  attach(city: LivingCity): void {
    void city;
  }

  setQuality(quality: QualityKey): void {
    this.quality = quality;
  }

  setSettings(partial: Partial<TrafficSystemSettings>): void {
    this.settings = { ...this.settings, ...partial };
  }

  getSettings(): TrafficSystemSettings {
    return { ...this.settings };
  }

  /** Время симуляции для синхронизации светофоров (останавливается на паузе). */
  getSimTime(): number {
    return this.sim ? this.sim.getSimTime() : this.simTimeFallback;
  }

  isCrossingSafe(nodeId: number, lookaheadM: number): boolean {
    return this.sim ? this.sim.isCrossingSafe(nodeId, lookaheadM) : true;
  }

  getGraph(): LaneGraph | null {
    return this.graph;
  }

  getRoutes(): TransitRoute[] {
    return this.routes;
  }

  private radiusForHeight(cameraHeight: number): number {
    const preset = CITY_QUALITY[this.quality];
    if (cameraHeight <= 800) return preset.livingRadiusM;
    if (cameraHeight <= 1800) return preset.livingRadiusM * 0.7;
    return preset.livingRadiusM * 0.45;
  }

  private heightFactor(cameraHeight: number): number {
    if (cameraHeight <= 550) return 1;
    if (cameraHeight <= 1500) return 0.65;
    if (cameraHeight <= 3000) return 0.3;
    return 0.12;
  }

  update(frame: LivingUpdateFrame): void {
    const cx = frame.cameraX ?? 0;
    const cz = frame.cameraZ ?? 0;
    const preset = CITY_QUALITY[this.quality];
    const radius = this.radiusForHeight(frame.cameraHeight);
    const graph = this.keeper.ensure(cx, cz, radius, frame.time);
    if (graph !== this.graph) {
      this.graph = graph;
      if (graph) {
        if (!this.sim) {
          this.sim = new TrafficSimulation(graph);
        } else {
          this.sim.setGraph(graph);
        }
        const maxRoutes = this.quality === 'low' ? 2 : this.quality === 'medium' ? 4 : 6;
        this.routes = buildSimulatedBusRoutes(graph, {
          maxRoutes,
          seed: (graph.version * 2654435761) >>> 0,
        });
        this.sim.setRoutes(this.routes);
      }
    }
    if (!this.sim) {
      this.hideAll();
      return;
    }
    const hf = this.heightFactor(frame.cameraHeight);
    const density = Math.max(0, Math.min(1, this.settings.density));
    const targetCars = Math.round(preset.maxCars * density * hf);
    const transitHf = Math.max(0.35, hf);
    const targetTransit = Math.round(preset.maxTransit * density * transitHf);
    const params = {
      time: frame.time,
      centerX: cx,
      centerZ: cz,
      radiusM: radius,
      targetCars,
      targetTransit,
      carsEnabled: this.settings.carsEnabled,
      transitEnabled: this.settings.transitEnabled,
      paused: this.settings.paused,
    };
    if (this.settings.paused) this.simTimeFallback = this.sim.getSimTime();
    this.sim.update(frame.dt, params);

    const anyEnabled = this.settings.carsEnabled || this.settings.transitEnabled;
    this.root.visible = anyEnabled;
    if (!anyEnabled) {
      this.hideAll();
      return;
    }
    this.syncMeshes(frame, cx, cz, preset.livingDetailDistM, frame.cameraHeight);
  }

  private hideAll(): void {
    for (const m of this.meshes) {
      m.detail.count = 0;
      m.lod.count = 0;
      m.detail.visible = false;
      m.lod.visible = false;
    }
  }

  private syncMeshes(frame: LivingUpdateFrame, cx: number, cz: number, detailDist: number, cameraHeight: number): void {
    void frame;
    for (const b of this.bucketDetail) b.length = 0;
    for (const b of this.bucketLod) b.length = 0;
    const agents = this.sim ? this.sim.agents : [];
    const allowDetail = cameraHeight <= 480;
    for (const a of agents) {
      if (a.isTransit && !this.settings.transitEnabled) continue;
      if (!a.isTransit && !this.settings.carsEnabled) continue;
      const variantId = this.pickVariant(a);
      if (variantId < 0) continue;
      const dist = Math.hypot(a.x - cx, a.z - cz);
      const detail = allowDetail && dist <= detailDist;
      if (detail) {
        if (this.bucketDetail[variantId].length < this.capacity) this.bucketDetail[variantId].push(a);
      } else if (this.bucketLod[variantId].length < this.capacity) {
        this.bucketLod[variantId].push(a);
      }
    }
    for (let i = 0; i < this.meshes.length; i++) {
      this.writeMesh(this.meshes[i].detail, this.bucketDetail[i]);
      this.writeMesh(this.meshes[i].lod, this.bucketLod[i]);
    }
  }

  private writeMesh(mesh: InstancedMesh, list: TrafficAgent[]): void {
    const n = list.length;
    mesh.count = n;
    mesh.visible = n > 0;
    if (!n) return;
    for (let i = 0; i < n; i++) {
      const a = list[i];
      this.tmpMat.makeRotationY(a.yaw);
      this.tmpMat.setPosition(a.x, a.y, a.z);
      mesh.setMatrixAt(i, this.tmpMat);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private pickVariant(a: TrafficAgent): number {
    const list = this.groups[a.category as VehicleCategoryId];
    if (!list || !list.length) return -1;
    const idx = Math.min(list.length - 1, Math.max(0, Math.floor(a.variantSeed * list.length)));
    return list[idx];
  }

  // --- Выбор мышью и карточка ---

  getPickables(): LivingPickPoint[] {
    const out: LivingPickPoint[] = [];
    if (!this.sim || !this.root.visible) return out;
    for (const a of this.sim.agents) {
      if (a.isTransit && !this.settings.transitEnabled) continue;
      if (!a.isTransit && !this.settings.carsEnabled) continue;
      const y = a.y + Math.max(0.9, a.height * 0.5);
      out.push({ agentId: a.id, x: a.x, y, z: a.z });
      if (a.length > 8) {
        const half = a.length * 0.32;
        out.push({ agentId: a.id, x: a.x + a.dirX * half, y, z: a.z + a.dirZ * half });
        out.push({ agentId: a.id, x: a.x - a.dirX * half, y, z: a.z - a.dirZ * half });
      }
    }
    return out;
  }

  describeAgent(agentId: number): LivingAgentInfo | null {
    if (!this.sim) return null;
    const a = this.sim.agents.find((x) => x.id === agentId);
    if (!a) return null;
    const label = CATEGORY_LABEL[a.category as VehicleCategoryId];
    const variantId = this.pickVariant(a);
    const variantName = variantId >= 0 ? this.variants[variantId]?.name : '';
    const lane = a.mode === 'lane' ? this.graph?.lanes[a.laneId] : null;
    const street = lane?.name ?? 'без названия (MVT)';
    const speedKmh = Math.round(a.speed * 3.6);
    const facts: [string, string][] = [
      ['Скорость', `${speedKmh} км/ч`],
      ['Состояние', stateText(a.reason, a.speed)],
      ['Улица', street],
      ['Модель', variantName || label.title],
    ];
    let title = label.title;
    let subtitle = 'Дорожный транспорт · симуляция D3';
    let description =
      'Движение симулируется по реальной дорожной сети OpenStreetMap: полосы, повороты на перекрёстках, дистанция, светофоры. Это не реальное транспортное средство.';
    let warn: string | undefined;
    if (a.route) {
      title = `${label.title} · ${a.route.label}`;
      subtitle = 'Общественный транспорт · симуляционный маршрут';
      facts.push(['Маршрут', a.route.label]);
      facts.push(['Остановки', a.route.stopNames.join(' → ')]);
      facts.push(['Следующая остановка', a.pendingStopName ?? (a.reason === 'dwell' ? a.lastStopName ?? '—' : '—')]);
      facts.push(['Последняя остановка', a.lastStopName ?? '—']);
      description =
        'Маршрут симуляционный: построен процедурно по реальным улицам и реальным остановкам OpenStreetMap (bus_stop). Это не официальный маршрут и не расписание Москвы.';
      warn = 'Симуляционный маршрут: не официальные данные о маршрутах/расписании.';
    }
    return {
      agentId: a.id,
      title,
      subtitle,
      kindLabel: label.kind,
      description,
      facts,
      warn,
      source: 'Улицы и остановки: © OpenStreetMap contributors (ODbL), OpenMapTiles; движение — симуляция D3.',
      x: a.x,
      y: a.y + 1,
      z: a.z,
    };
  }

  getStats(): {
    cars: number;
    transit: number;
    routes: number;
    active: number;
    graphLanes: number;
    graphNodes: number;
    signalNodes: number;
    stoppedAtSignal: number;
  } {
    const st = this.sim ? this.sim.getStats() : null;
    const gs = this.graph ? this.graph.stats : { lanes: 0, nodes: 0, signalNodes: 0, segments: 0 };
    let active = 0;
    for (const m of this.meshes) active += m.detail.count + m.lod.count;
    return {
      cars: st?.cars ?? 0,
      transit: st?.transit ?? 0,
      routes: this.routes.length,
      active,
      graphLanes: gs.lanes,
      graphNodes: gs.nodes,
      signalNodes: gs.signalNodes,
      stoppedAtSignal: st?.stoppedAtSignal ?? 0,
    };
  }

  dispose(): void {
    for (const m of this.meshes) {
      m.detail.removeFromParent();
      m.lod.removeFromParent();
      m.detail.dispose();
      m.lod.dispose();
    }
    this.meshes.length = 0;
    this.material.dispose();
    this.sim = null;
    this.graph = null;
    this.routes = [];
    disposeVehicleVariants();
  }
}

