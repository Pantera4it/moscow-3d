/**
 * Three.js-система наземного рельсового транспорта D3 (LivingAgentSystem + LivingInteractiveSystem):
 *  - электрички, поезда дальнего следования и трамваи по реальным путям OpenStreetMap
 *    (railSegments из TilePayload.roadNetwork, виды railKinds);
 *  - симуляция движения ChainTransitSimulation: разгон/торможение, остановки, развороты;
 *  - симуляционные платформы для ж/д (в данных OpenMapTiles станций нет) и знаки
 *    симуляционных трамвайных остановок; реальные трамвайные остановки уже стоят в CityLayer D2;
 *  - InstancedMesh на каждый вид транспорта, выбор мышью и карточка.
 */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshLambertMaterial, type BufferGeometry } from 'three';
import type { LivingUpdateFrame, LivingAgentSystem, LivingAgentInfo, LivingInteractiveSystem, LivingPickPoint, LivingCity } from './LivingCity';
import { buildRailLines, sampleRailLine, assignTramRouteRefs, type RailLine, type TramRouteGeometry } from './railNetwork';
import { ChainTransitSimulation, type RailSimParams, type RailVehicle } from './chainTransit';
import { CITY_QUALITY, GEO_ANCHOR, type QualityKey } from '../../app/config';
import { geodeticToThreeLocal } from '../../three/GeoMath';
import type { OsmTramRoute } from '../osmEnrich';
import type { CityRoadNetwork, CityStopInfo } from '../types';
import {
  buildRailPlatformGeometry,
  buildTramStopSignGeometry,
  buildTrainGeometry,
  buildTramGeometry,
  mergeParts,
} from '../../three/models/livingModels';

export interface RailSystemSettings {
  trainsEnabled: boolean;
  tramsEnabled: boolean;
  density: number;
  paused: boolean;
}

type RailGeomKind = 'electric' | 'longdistance' | 'tram';

export class RailTransitSystem implements LivingAgentSystem, LivingInteractiveSystem {
  readonly name = 'railTransit';
  readonly root = new Group();
  private readonly material = new MeshLambertMaterial({ vertexColors: true });
  private readonly geos: Record<RailGeomKind, BufferGeometry>;
  private readonly meshes: Record<RailGeomKind, InstancedMesh>;
  private readonly capacity = 8;
  private readonly city: LivingCity;
  private readonly tmpMat = new Matrix4();
  private sim = new ChainTransitSimulation();
  private lines: RailLine[] = [];
  private lastSig = '';
  private lastBuildTime = -1e9;
  private lastCenterX = NaN;
  private lastCenterZ = NaN;
  // D6: реальные трамвайные маршруты из OSM API и отдельная видимость слоя «Трамваи»
  private osmTramRoutes: OsmTramRoute[] = [];
  private routesVersion = 0;
  private lastRoutesVersion = -1;
  private tramRouteRefs: string[] = [];
  private tramsLayerVisible = true;
  private platformMesh: InstancedMesh | null = null;
  private tramSignMesh: InstancedMesh | null = null;
  private quality: QualityKey;
  private settings: RailSystemSettings = { trainsEnabled: true, tramsEnabled: true, density: 0.6, paused: false };
  private readonly platformGeo: BufferGeometry;
  private readonly tramSignGeo: BufferGeometry;

  constructor(city: LivingCity, quality: QualityKey) {
    this.city = city;
    this.quality = quality;
    this.root.name = 'living-rail';
    const electric = buildTrainGeometry('#c8ccd0', '#3f6fb0', '#24313d', 5, 17.6, true);
    const electricLod = buildTrainGeometry('#c8ccd0', '#3f6fb0', '#24313d', 5, 17.6, false);
    // Для поездов используем детальную геометрию; далёкая упрощённая для поездов не критична
    electricLod.dispose();
    this.geos = {
      electric,
      longdistance: buildTrainGeometry('#b1b9c4', '#a3332c', '#22303c', 5, 20.8, true),
      tram: buildTramGeometry(true),
    };
    this.meshes = {
      electric: this.makeMesh('electric', electric),
      longdistance: this.makeMesh('longdistance', this.geos.longdistance),
      tram: this.makeMesh('tram', this.geos.tram),
    };
    this.platformGeo = buildRailPlatformGeometry();
    this.tramSignGeo = buildTramStopSignGeometry();
  }

  private makeMesh(kind: RailGeomKind, geo: BufferGeometry): InstancedMesh {
    const mesh = new InstancedMesh(geo, this.material, this.capacity);
    mesh.name = `rail-${kind}`;
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = true;
    this.root.add(mesh);
    return mesh;
  }

  attach(city: LivingCity): void {
    void city;
  }

  setQuality(quality: QualityKey): void {
    this.quality = quality;
  }

  setSettings(partial: Partial<RailSystemSettings>): void {
    this.settings = { ...this.settings, ...partial };
  }

  /** D6: обновить реальные трамвайные маршруты из OSM API (номера и геометрия). */
  setOsmTramRoutes(routes: OsmTramRoute[]): void {
    this.osmTramRoutes = routes;
    this.routesVersion++;
  }

  /** D6: видимость слоя «Трамваи» (отдельный переключатель слоёв). */
  setTramLayerVisible(visible: boolean): void {
    this.tramsLayerVisible = visible;
  }

  /** D6: номера реальных трамвайных маршрутов, сопоставленных загруженным путям. */
  getTramRouteRefs(): string[] {
    return [...this.tramRouteRefs];
  }

  /** D6: данные трамваев для DOM-подписей (номер маршрута над вагоном). */
  getTramLabelVehicles(): { id: number; x: number; y: number; z: number; routeText: string }[] {
    const out: { id: number; x: number; y: number; z: number; routeText: string }[] = [];
    for (const v of this.sim.vehicles) {
      if (v.kind !== 'tram') continue;
      const line = this.sim.getLine(v.lineId);
      const refs = line?.routeRefs ?? [];
      out.push({ id: v.id, x: v.x, y: v.y + 4.3, z: v.z, routeText: refs.length ? refs.join(', ') : 'трамвай' });
    }
    return out;
  }

  private convertOsmTramRoutes(): TramRouteGeometry[] {
    const out: TramRouteGeometry[] = [];
    for (const r of this.osmTramRoutes) {
      const points: { x: number; z: number }[] = [];
      for (const part of r.parts) {
        for (const [lat, lon] of part) {
          const loc = geodeticToThreeLocal(lat, lon, 0, GEO_ANCHOR);
          points.push({ x: loc.x, z: loc.z });
        }
      }
      if (points.length >= 2) out.push({ ref: r.ref, name: r.name, points });
    }
    return out;
  }

  private collectSig(centerX: number, centerZ: number, radiusM: number): string {
    const keys: string[] = [];
    this.city.forEachNetwork(true, (net) => {
      if (Math.hypot(net.centerX - centerX, net.centerZ - centerZ) <= radiusM + net.halfDiagM + 150) keys.push(net.key);
    });
    keys.sort();
    return keys.join('|');
  }

  private rebuildLines(centerX: number, centerZ: number, radiusM: number, time: number, sig: string): void {
    const sources: {
      key: string;
      data: CityRoadNetwork;
      objects: { name: string | null; kind: string; subclass: string; cls: string }[];
      stops: CityStopInfo[];
    }[] = [];
    this.city.forEachNetwork(true, (net) => {
      if (Math.hypot(net.centerX - centerX, net.centerZ - centerZ) <= radiusM + net.halfDiagM + 150) {
        sources.push({
          key: net.key,
          data: net.data,
          objects: net.objects.map((o) => ({ name: o.name, kind: o.kind, subclass: o.subclass, cls: o.cls })),
          stops: net.stops,
        });
      }
    });
    const res = buildRailLines(sources, {
      kinds: [1, 2],
      centerX,
      centerZ,
      radiusM,
      minLineLengthM: 160,
    });
    this.lines = res.lines;
    // D6: сопоставляем реальные трамвайные маршруты OSM с трамвайными линиями
    const routeGeoms = this.convertOsmTramRoutes();
    this.tramRouteRefs = routeGeoms.length ? assignTramRouteRefs(this.lines, routeGeoms) : [];
    this.lastRoutesVersion = this.routesVersion;
    this.sim.setLines(this.lines);
    this.lastSig = sig;
    this.lastBuildTime = time;
    this.lastCenterX = centerX;
    this.lastCenterZ = centerZ;
    this.rebuildStaticProps(centerX, centerZ, radiusM);
  }

  private rebuildStaticProps(centerX: number, centerZ: number, radiusM: number): void {
    if (this.platformMesh) {
      this.platformMesh.removeFromParent();
      this.platformMesh.dispose();
      this.platformMesh = null;
    }
    if (this.tramSignMesh) {
      this.tramSignMesh.removeFromParent();
      this.tramSignMesh.dispose();
      this.tramSignMesh = null;
    }
    const platformMatrices: Matrix4[] = [];
    const tramMatrices: Matrix4[] = [];
    for (const line of this.lines) {
      if (line.distToCenter > radiusM + 400) continue;
      for (const stop of line.stops) {
        if (Math.hypot(stop.x - centerX, stop.z - centerZ) > radiusM + 200) continue;
        const yaw = Math.atan2(-stop.dirZ, stop.dirX);
        if (line.kind === 1) {
          const m = new Matrix4().makeRotationY(yaw);
          m.setPosition(stop.x, stop.y - 0.05, stop.z);
          platformMatrices.push(m);
        } else if (stop.simulated) {
          const rx = -stop.dirZ;
          const rz = stop.dirX;
          const m = new Matrix4().makeRotationY(yaw);
          m.setPosition(stop.x + rx * 2.6, stop.y, stop.z + rz * 2.6);
          tramMatrices.push(m);
        }
      }
    }
    if (platformMatrices.length) {
      const mesh = new InstancedMesh(this.platformGeo, this.material, platformMatrices.length);
      mesh.name = 'rail-platforms';
      for (let i = 0; i < platformMatrices.length; i++) mesh.setMatrixAt(i, platformMatrices[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
      this.platformMesh = mesh;
    }
    if (tramMatrices.length) {
      const mesh = new InstancedMesh(this.tramSignGeo, this.material, tramMatrices.length);
      mesh.name = 'tram-sim-stops';
      for (let i = 0; i < tramMatrices.length; i++) mesh.setMatrixAt(i, tramMatrices[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
      this.tramSignMesh = mesh;
    }
  }

  update(frame: LivingUpdateFrame): void {
    const cx = frame.cameraX ?? 0;
    const cz = frame.cameraZ ?? 0;
    const preset = CITY_QUALITY[this.quality];
    const cameraHeight = frame.cameraHeight;
    const radius = preset.livingRadiusM * 1.5 * (cameraHeight <= 800 ? 1 : cameraHeight <= 1800 ? 0.75 : 0.5);
    const sig = this.collectSig(cx, cz, radius);
    const sigChanged = sig !== this.lastSig;
    const moved = Math.hypot(cx - this.lastCenterX, cz - this.lastCenterZ) > 220;
    const routesChanged = this.lastRoutesVersion !== this.routesVersion;
    if (sigChanged || moved || routesChanged || this.lastBuildTime < 0) {
      if (this.lastBuildTime < 0 || frame.time - this.lastBuildTime >= 0.6) {
        this.rebuildLines(cx, cz, radius, frame.time, sig);
      }
    }
    const heightFactor = cameraHeight <= 800 ? 1 : cameraHeight <= 1800 ? 0.7 : cameraHeight <= 3000 ? 0.4 : 0.25;
    const density = Math.max(0, Math.min(1, this.settings.density));
    const trainTarget = this.settings.trainsEnabled ? Math.round(preset.maxRailVehicles * density * heightFactor) : 0;
    const tramTarget = this.settings.tramsEnabled ? Math.round(preset.maxTrams * density * heightFactor) : 0;
    const params: RailSimParams = {
      centerX: cx,
      centerZ: cz,
      radiusM: radius,
      maxTrains: trainTarget,
      maxTrams: tramTarget,
      trainsEnabled: this.settings.trainsEnabled,
      tramsEnabled: this.settings.tramsEnabled,
      paused: this.settings.paused,
    };
    this.sim.update(frame.dt, params);
    this.syncMeshes();
  }

  private syncMeshes(): void {
    const buckets: Record<RailGeomKind, RailVehicle[]> = { electric: [], longdistance: [], tram: [] };
    for (const v of this.sim.vehicles) {
      const b = buckets[v.kind];
      if (b.length < this.capacity) b.push(v);
    }
    for (const kind of ['electric', 'longdistance', 'tram'] as RailGeomKind[]) {
      const mesh = this.meshes[kind];
      const list = buckets[kind];
      const layerOff = kind === 'tram' && !this.tramsLayerVisible;
      mesh.count = layerOff ? 0 : list.length;
      mesh.visible = !layerOff && list.length > 0;
      if (!list.length || layerOff) continue;
      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        this.tmpMat.makeRotationY(v.yaw);
        this.tmpMat.setPosition(v.x, v.y, v.z);
        mesh.setMatrixAt(i, this.tmpMat);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  getPickables(): LivingPickPoint[] {
    const out: LivingPickPoint[] = [];
    for (const v of this.sim.vehicles) {
      if (v.kind === 'tram' && !this.tramsLayerVisible) continue;
      const line = this.sim.getLine(v.lineId);
      if (!line) continue;
      out.push({ agentId: v.id, x: v.x, y: v.y + 2.2, z: v.z });
      const half = (v.kind === 'tram' ? 22 : v.kind === 'longdistance' ? 104 : 88) * 0.32;
      for (const off of [-half, half]) {
        const s = v.s + off * v.dir;
        if (s < 0 || s > line.length) continue;
        const p = sampleRailLine(line, s);
        out.push({ agentId: v.id, x: p.x, y: p.y + 2.2, z: p.z });
      }
    }
    return out;
  }

  describeAgent(agentId: number): LivingAgentInfo | null {
    const v = this.sim.vehicles.find((x) => x.id === agentId);
    if (!v) return null;
    const line = this.sim.getLine(v.lineId);
    const tramRefs = v.kind === 'tram' ? (line?.routeRefs ?? []) : [];
    const title = v.kind === 'tram' ? (tramRefs.length ? `Трамвай · маршрут ${tramRefs.join(', ')}` : 'Трамвай') : v.kind === 'longdistance' ? 'Поезд дальнего следования' : 'Электричка';
    const kindLabel = v.kind === 'tram' ? 'Трамвай' : 'Поезд';
    const state = v.state === 'dwell' ? (v.reason === 'terminus' ? 'разворот на конечной' : 'остановка у платформы/остановки') : 'в пути';
    const facts: [string, string][] = [
      ['Скорость', `${Math.round(v.speed * 3.6)} км/ч`],
      ['Состояние', state],
      ['Следующая остановка', v.nextStopName ?? '—'],
      ['Последняя остановка', v.lastStopName ?? '—'],
      ['Линия', line && line.name ? line.name : v.kind === 'tram' ? 'трамвайная линия (без названия в MVT)' : 'железнодорожная линия (без названия в MVT)'],
      ['Направление', v.dir === 1 ? 'прямое (по линии)' : 'обратное (по линии)'],
    ];
    if (v.kind === 'tram') {
      facts.push(['Маршрут (номера OSM)', tramRefs.length ? tramRefs.join(', ') : 'не загружены (нет данных OSM API для этой зоны)']);
    }
    const simulatedStops = line ? line.stops.some((s) => s.simulated) : true;
    let description: string;
    let warn: string | undefined;
    if (v.kind === 'tram') {
      description =
        'Движение симулируется по реальным трамвайным путям OpenStreetMap. Номера маршрутов взяты из отношений OSM route=tram, загруженных для области просмотра (если доступны); остановки — реальные POI tram_stop, при отсутствии — симуляционные (помечены). Расписание симуляционное.';
      const warnParts: string[] = [];
      if (!tramRefs.length) warnParts.push('Номера маршрутов не загружены (OSM API недоступен или зона вне загрузки) — показана симуляционная линия по реальным путям.');
      if (simulatedStops) warnParts.push('Часть остановок симуляционная (реальных tram_stop вдоль линии недостаточно).');
      if (warnParts.length) warn = warnParts.join(' ');
    } else {
      description =
        'Движение симулируется по реальным железнодорожным путям OpenStreetMap. Данных о станциях/платформах в MVT-тайлах нет — платформы и расписание симуляционные.';
      warn = 'Платформы и расписание симуляционные: реальные станции в тайлах OpenMapTiles отсутствуют.';
    }
    return {
      agentId: v.id,
      title,
      subtitle: v.kind === 'tram' ? 'Наземный рельсовый транспорт · симуляция D3' : 'Железнодорожный транспорт · симуляция D3',
      kindLabel,
      description,
      facts,
      warn,
      source: 'Пути: © OpenStreetMap contributors (ODbL), OpenMapTiles; движение — симуляция D3.',
      x: v.x,
      y: v.y + 2.2,
      z: v.z,
    };
  }

  getStats(): {
    vehicles: number;
    trains: number;
    trams: number;
    lines: number;
    railLines: number;
    tramLines: number;
    platforms: number;
    tramRouteRefs: string[];
    tramStopsReal: number;
    tramStopsSimulated: number;
  } {
    const st = this.sim.getStats();
    let platforms = 0;
    let tramStopsReal = 0;
    let tramStopsSimulated = 0;
    for (const l of this.lines) {
      platforms += l.stops.length;
      if (l.kind === 2) {
        for (const s of l.stops) {
          if (s.simulated) tramStopsSimulated++;
          else tramStopsReal++;
        }
      }
    }
    return {
      vehicles: this.sim.vehicles.length,
      trains: st.trains,
      trams: st.trams,
      lines: st.lines,
      railLines: st.railLines,
      tramLines: st.tramLines,
      platforms,
      tramRouteRefs: [...this.tramRouteRefs],
      tramStopsReal,
      tramStopsSimulated,
    };
  }

  dispose(): void {
    for (const kind of ['electric', 'longdistance', 'tram'] as RailGeomKind[]) {
      const mesh = this.meshes[kind];
      mesh.removeFromParent();
      mesh.dispose();
      this.geos[kind].dispose();
    }
    if (this.platformMesh) {
      this.platformMesh.removeFromParent();
      this.platformMesh.dispose();
      this.platformMesh = null;
    }
    if (this.tramSignMesh) {
      this.tramSignMesh.removeFromParent();
      this.tramSignMesh.dispose();
      this.tramSignMesh = null;
    }
    this.platformGeo.dispose();
    this.tramSignGeo.dispose();
    this.material.dispose();
    this.lines = [];
    void mergeParts;
  }
}
