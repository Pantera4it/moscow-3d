/**
 * Three.js-система пешеходов D3 (LivingAgentSystem + LivingInteractiveSystem):
 *  - использует PedestrianSimulation поверх LaneGraph (CityGraphKeeper.current);
 *  - рисует пешеходов через InstancedMesh: 6 цветовых вариантов, детальная и упрощённая
 *    геометрия по дистанции/высоте камеры;
 *  - выбор мышью и карточка (getPickables/describeAgent);
 *  - настройки: включено/выключено, плотность 0..1, пауза.
 */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshLambertMaterial } from 'three';
import type { LivingUpdateFrame, LivingAgentSystem, LivingAgentInfo, LivingInteractiveSystem, LivingPickPoint, LivingCity } from './LivingCity';
import type { CityGraphKeeper } from './CityGraphKeeper';
import { PedestrianSimulation, type Pedestrian } from './pedestrianSim';
import { CITY_QUALITY, type QualityKey } from '../../app/config';
import { PED_VARIANTS, buildPedestrianGeometry } from '../../three/models/livingModels';

export interface PedestrianSystemSettings {
  enabled: boolean;
  density: number;
  paused: boolean;
}

export class PedestrianSystem implements LivingAgentSystem, LivingInteractiveSystem {
  readonly name = 'pedestrians';
  readonly root = new Group();
  private readonly keeper: CityGraphKeeper;
  private readonly material = new MeshLambertMaterial({ vertexColors: true });
  private readonly detailGeos = PED_VARIANTS.map((v) => buildPedestrianGeometry(v, true));
  private readonly lodGeos = PED_VARIANTS.map((v) => buildPedestrianGeometry(v, false));
  private readonly meshes: { detail: InstancedMesh; lod: InstancedMesh }[] = [];
  private readonly detailBuckets: Pedestrian[][] = PED_VARIANTS.map(() => []);
  private readonly lodBuckets: Pedestrian[][] = PED_VARIANTS.map(() => []);
  private readonly capacity: number;
  private readonly tmpMat = new Matrix4();
  private sim: PedestrianSimulation | null = null;
  private graphVersion = -1;
  private quality: QualityKey;
  private settings: PedestrianSystemSettings = { enabled: true, density: 0.6, paused: false };
  private crossingSafe: (nodeId: number, lookaheadM: number) => boolean = () => true;

  constructor(keeper: CityGraphKeeper, quality: QualityKey) {
    this.keeper = keeper;
    this.quality = quality;
    this.root.name = 'living-pedestrians';
    this.capacity = Math.max(CITY_QUALITY.high.maxPedestrians + 10, 320);
    for (let i = 0; i < PED_VARIANTS.length; i++) {
      const detail = new InstancedMesh(this.detailGeos[i], this.material, this.capacity);
      const lod = new InstancedMesh(this.lodGeos[i], this.material, this.capacity);
      for (const m of [detail, lod]) {
        m.name = `pedestrian-${i}`;
        m.count = 0;
        m.visible = false;
        m.frustumCulled = false;
        m.instanceMatrix.setUsage(DynamicDrawUsage);
        m.matrixAutoUpdate = false;
        this.root.add(m);
      }
      detail.castShadow = true;
      this.meshes.push({ detail, lod });
    }
  }

  attach(city: LivingCity): void {
    void city;
  }

  setQuality(quality: QualityKey): void {
    this.quality = quality;
  }

  setSettings(partial: Partial<PedestrianSystemSettings>): void {
    this.settings = { ...this.settings, ...partial };
  }

  setCrossingSafe(fn: (nodeId: number, lookaheadM: number) => boolean): void {
    this.crossingSafe = fn;
  }

  update(frame: LivingUpdateFrame): void {
    const graph = this.keeper.current;
    if (!graph) {
      this.hideAll();
      return;
    }
    if (graph.version !== this.graphVersion || !this.sim) {
      this.graphVersion = graph.version;
      if (!this.sim) this.sim = new PedestrianSimulation(graph);
      else this.sim.setGraph(graph);
    }
    const preset = CITY_QUALITY[this.quality];
    const cx = frame.cameraX ?? 0;
    const cz = frame.cameraZ ?? 0;
    const cameraHeight = frame.cameraHeight;
    // На больших высотах пешеходы неразличимы — не тратим ресурсы
    const heightFactor = cameraHeight <= 550 ? 1 : cameraHeight <= 1200 ? 0.55 : 0;
    const density = Math.max(0, Math.min(1, this.settings.density));
    const radius = preset.livingRadiusM * (cameraHeight <= 800 ? 1 : 0.7);
    const target = Math.round(preset.maxPedestrians * density * heightFactor);
    this.sim.update(frame.dt, {
      centerX: cx,
      centerZ: cz,
      radiusM: radius,
      targetCount: target,
      enabled: this.settings.enabled,
      paused: this.settings.paused,
      isCrossingSafe: this.crossingSafe,
    });
    const hasAgents = this.sim.agents.length > 0;
    this.root.visible = this.settings.enabled && hasAgents;
    if (!this.root.visible) {
      this.hideAll();
      return;
    }
    this.syncMeshes(cx, cz, preset.livingDetailDistM, cameraHeight);
  }

  private hideAll(): void {
    for (const m of this.meshes) {
      m.detail.count = 0;
      m.lod.count = 0;
      m.detail.visible = false;
      m.lod.visible = false;
    }
  }

  private syncMeshes(cx: number, cz: number, detailDist: number, cameraHeight: number): void {
    for (const b of this.detailBuckets) b.length = 0;
    for (const b of this.lodBuckets) b.length = 0;
    if (!this.sim) return;
    const allowDetail = cameraHeight <= 320;
    for (const a of this.sim.agents) {
      const v = Math.min(PED_VARIANTS.length - 1, Math.max(0, Math.floor(a.variantSeed * PED_VARIANTS.length)));
      const dist = Math.hypot(a.x - cx, a.z - cz);
      if (allowDetail && dist <= detailDist) {
        if (this.detailBuckets[v].length < this.capacity) this.detailBuckets[v].push(a);
      } else if (this.lodBuckets[v].length < this.capacity) {
        this.lodBuckets[v].push(a);
      }
    }
    for (let i = 0; i < this.meshes.length; i++) {
      this.writeMesh(this.meshes[i].detail, this.detailBuckets[i]);
      this.writeMesh(this.meshes[i].lod, this.lodBuckets[i]);
    }
  }

  private writeMesh(mesh: InstancedMesh, list: Pedestrian[]): void {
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

  getPickables(): LivingPickPoint[] {
    const out: LivingPickPoint[] = [];
    if (!this.sim || !this.root.visible) return out;
    for (const a of this.sim.agents) out.push({ agentId: a.id, x: a.x, y: a.y + 1.0, z: a.z });
    return out;
  }

  describeAgent(agentId: number): LivingAgentInfo | null {
    if (!this.sim) return null;
    const a = this.sim.agents.find((p) => p.id === agentId);
    if (!a) return null;
    const net = this.sim.network;
    const edge = net.edges[a.edgeId];
    const state =
      a.mode === 'wait'
        ? a.reason === 'traffic'
          ? 'ждёт окна в потоке'
          : 'ждёт зелёный сигнал'
        : a.mode === 'transition'
          ? 'переходит проезжую часть'
          : a.speed > 0.2
            ? 'идёт по тротуару'
            : 'стоит';
    return {
      agentId: a.id,
      title: 'Пешеход',
      subtitle: 'Пешеход · симуляция D3',
      kindLabel: 'Пешеход',
      description:
        'Пешеход симулируется по тротуарам вдоль реальных улиц OpenStreetMap; перекрёстки переходит по сигналу светофора (или при отсутствии близких машин). Модель процедурная, не конкретный человек.',
      facts: [
        ['Скорость', `${(a.speed * 3.6).toFixed(1)} км/ч`],
        ['Состояние', state],
        ['Улица', edge?.name ?? 'без названия (MVT)'],
        ['Тротуар', a.side >= 0 ? 'правая сторона' : 'левая сторона'],
      ],
      source: 'Улицы: © OpenStreetMap contributors (ODbL), OpenMapTiles; движение — симуляция D3.',
      x: a.x,
      y: a.y + 1,
      z: a.z,
    };
  }

  getStats(): { total: number; walking: number; waitingSignal: number; waitingTraffic: number; inTransition: number; rendered: number } {
    const st = this.sim ? this.sim.getStats() : { total: 0, walking: 0, waitingSignal: 0, waitingTraffic: 0, inTransition: 0, edges: 0 };
    let rendered = 0;
    for (const m of this.meshes) rendered += m.detail.count + m.lod.count;
    return {
      total: st.total,
      walking: st.walking,
      waitingSignal: st.waitingSignal,
      waitingTraffic: st.waitingTraffic,
      inTransition: st.inTransition,
      rendered,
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
    for (const g of [...this.detailGeos, ...this.lodGeos]) g.dispose();
    this.material.dispose();
    this.sim = null;
  }
}
