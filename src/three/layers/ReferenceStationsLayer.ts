/**
 * D7.1–D7.3 — слой эталонных станций метро (Three.js поверх Cesium).
 *
 * Слой самодостаточен: строит детализированные станции (сейчас 10) в якорной ENU-системе
 * (GEO_ANCHOR), ставит каждую в её геоточку на справочной глубине и разворачивает
 * вдоль направления линии метро (по соседним станциям из metro.json).
 *
 * Интеграция: в App слой живёт под ключом 'stations3d' и показывается в подземном
 * режиме; активная станция («Исследовать станцию») переводит камеру внутрь зала.
 * В обзорном подземном режиме далёкие станции отсекаются по расстоянию (LOD).
 */
import { AmbientLight, Group, Mesh, MeshLambertMaterial, PointLight } from 'three';
import type { OverlayLayer, OverlayFrameInfo } from '../ThreeOverlay';
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import type { MetroFile } from '../../world/types';
import { intColorToCss } from '../../world/search';
import { buildTrainGeometry } from '../models/livingModels';
import { buildMayakovskaya, MAYAKOVSKAYA_METRICS } from '../stations/buildMayakovskaya';
import { buildKomsomolskaya, KOMSOMOLSKAYA_METRICS } from '../stations/buildKomsomolskaya';
import { buildPloshchadRevolyutsii, REVOLYUTSII_METRICS } from '../stations/buildPloshchadRevolyutsii';
import { buildKievskaya, KIEVSKAYA_METRICS } from '../stations/buildKievskaya';
import { buildNovoslobodskaya, NOVOSLOBODSKAYA_METRICS } from '../stations/buildNovoslobodskaya';
import { buildBelorusskaya, BELORUSSKAYA_METRICS } from '../stations/buildBelorusskaya';
import { buildProspektMira, PROSPEKT_MIRA_METRICS } from '../stations/buildProspektMira';
import { buildElektrozavodskaya, ELEKTROZAVODSKAYA_METRICS } from '../stations/buildElektrozavodskaya';
import { buildTaganskaya, TAGANSKAYA_METRICS } from '../stations/buildTaganskaya';
import { buildKrasnopresnenskaya, KRASNOPRESNENSKAYA_METRICS } from '../stations/buildKrasnopresnenskaya';
import type { StationMetrics } from '../stations/stationLayout';
import { REFERENCE_STATION_NAMES, type ReferenceStationName } from '../stations/stationTypes';
export { REFERENCE_STATION_NAMES } from '../stations/stationTypes';
export type { ReferenceStationName } from '../stations/stationTypes';

/** Метрики каждой станции (согласовано с билдерами). */
const STATION_METRICS: Record<ReferenceStationName, StationMetrics> = {
  'Маяковская': MAYAKOVSKAYA_METRICS,
  'Комсомольская': KOMSOMOLSKAYA_METRICS,
  'Площадь Революции': REVOLYUTSII_METRICS,
  'Киевская': KIEVSKAYA_METRICS,
  'Новослободская': NOVOSLOBODSKAYA_METRICS,
  'Белорусская': BELORUSSKAYA_METRICS,
  'Проспект Мира': PROSPEKT_MIRA_METRICS,
  'Электрозаводская': ELEKTROZAVODSKAYA_METRICS,
  'Таганская': TAGANSKAYA_METRICS,
  'Краснопресненская': KRASNOPRESNENSKAYA_METRICS,
};
const STATION_TRAIN_PHASE: Record<ReferenceStationName, number> = {
  'Маяковская': 0,
  'Комсомольская': 11,
  'Площадь Революции': 22,
  'Киевская': 6,
  'Новослободская': 17,
  'Белорусская': 28,
  'Проспект Мира': 4,
  'Электрозаводская': 15,
  'Таганская': 26,
  'Краснопресненская': 33,
};
/** Справочные глубины для станций, отсутствующих в metro.json (Электрозаводская). */
const STATION_DEPTH_FALLBACK: Partial<Record<ReferenceStationName, number>> = {
  'Электрозаводская': 31.5,
};

interface StationBuildInfo {
  name: ReferenceStationName;
  lat: number;
  lon: number;
  depth: number;
  /** Направление платформы (heading, радианы; 0 — на север, +к востоку). */
  heading: number;
  /** Курс камеры вдоль платформы в градусах (конвенция Cesium). */
  camHeadingDeg: number;
  group: Group;
  /** Поезд на одном из путей станции (D7.1, «появление поездов»). */
  train: Mesh;
  /** Фаза цикла прибытия (секунды). */
  trainPhase: number;
  /** Длина зала (половина) для размаха движения поезда. */
  halfLen: number;
  /** Точка в якорной ENU (координаты центра станции). */
  x: number;
  y: number;
  z: number;
}

export interface StationExploreTarget {
  name: string;
  lat: number;
  lon: number;
  depth: number;
  headingDeg: number;
  /** Высота камеры (уровень глаз) над эллипсоидом, м. */
  eyeHeight: number;
}

function findStation(metro: MetroFile, name: string): { lat: number; lon: number; ref: string; index: number } | null {
  for (const line of metro.lines) {
    const idx = line.stations.findIndex((s) => s[0] === name);
    if (idx >= 0) {
      const [, lat, lon] = line.stations[idx];
      return { lat, lon, ref: line.ref, index: idx };
    }
  }
  return null;
}

function findStationInLine(metro: MetroFile, name: string, ref: string): { lat: number; lon: number; prev: [string, number, number] | null; next: [string, number, number] | null } | null {
  const line = metro.lines.find((l) => l.ref === ref);
  if (!line) return null;
  const idx = line.stations.findIndex((s) => s[0] === name);
  if (idx < 0) return null;
  const [, lat, lon] = line.stations[idx];
  const n = line.stations.length;
  let prev = line.stations[idx - 1] ?? null;
  let next = line.stations[idx + 1] ?? null;
  // Кольцевые линии (5 — Кольцевая, 11/11А — Большая кольцевая): соседи замыкаются по кругу,
  // иначе крайние станции (например, «Краснопресненская») получают вырожденный курс.
  const isRing = ref === '5' || ref === '11' || ref === '11А';
  if (isRing && n > 2) {
    if (!prev) prev = line.stations[n - 1];
    if (!next) next = line.stations[0];
  }
  return { lat, lon, prev, next };
}

export class ReferenceStationsLayer implements OverlayLayer {
  readonly root = new Group();
  private readonly stations = new Map<ReferenceStationName, StationBuildInfo>();
  private active: ReferenceStationName | null = null;
  private visible = true;
  private suppressed = false;

  constructor(metro: MetroFile) {
    this.root.name = 'reference-stations';
    // D7.1: заполняющий свет подземного зала (солнце сюда не проникает)
    this.root.add(new AmbientLight(0xffffff, 1.15));
    this.build(metro);
    this.root.visible = false;
  }

  private build(metro: MetroFile): void {
    // Выбор линии для ориентации каждой станции (если станция на нескольких — берём нужную).
    const preferredLine: Record<ReferenceStationName, string> = {
      'Маяковская': '2',
      'Комсомольская': '5',
      'Площадь Революции': '3',
      'Киевская': '5',
      'Новослободская': '5',
      'Белорусская': '2',
      'Проспект Мира': '5',
      'Электрозаводская': '3',
      'Таганская': '5',
      'Краснопресненская': '5',
    };
    const builders: Record<ReferenceStationName, () => Group> = {
      'Маяковская': buildMayakovskaya,
      'Комсомольская': buildKomsomolskaya,
      'Площадь Революции': buildPloshchadRevolyutsii,
      'Киевская': buildKievskaya,
      'Новослободская': buildNovoslobodskaya,
      'Белорусская': buildBelorusskaya,
      'Проспект Мира': buildProspektMira,
      'Электрозаводская': buildElektrozavodskaya,
      'Таганская': buildTaganskaya,
      'Краснопресненская': buildKrasnopresnenskaya,
    };

    for (const name of REFERENCE_STATION_NAMES) {
      const base = findStation(metro, name);
      if (!base) continue;
      const metrics = STATION_METRICS[name];
      const depth = metro.stationDepths[name] ?? STATION_DEPTH_FALLBACK[name] ?? 30;
      const loc = geodeticToThreeLocal(base.lat, base.lon, -depth, GEO_ANCHOR);
      const group = builders[name]();
      group.position.set(loc.x, loc.y, loc.z);

      // Направление платформы: по соседним станциям выбранной линии.
      let heading = 0;
      let camHeadingDeg = 0;
      const lineInfo = findStationInLine(metro, name, preferredLine[name]) ?? findStationInLine(metro, name, base.ref);
      if (lineInfo && (lineInfo.prev || lineInfo.next)) {
        const prev = lineInfo.prev ?? lineInfo.next!;
        const next = lineInfo.next ?? lineInfo.prev!;
        const pPrev = geodeticToThreeLocal(prev[1], prev[2], -depth, GEO_ANCHOR);
        const pNext = geodeticToThreeLocal(next[1], next[2], -depth, GEO_ANCHOR);
        const dx = pNext.x - pPrev.x;
        const dz = pNext.z - pPrev.z;
        heading = Math.atan2(-dz, dx);
        // Компасный курс: восток = +dx, север = -dz.
        camHeadingDeg = (Math.atan2(dx, -dz) * 180) / Math.PI;
      }
      group.rotation.y = heading;

      // Локальные источники света внутри зала (только у видимой группы)
      const lightH = Math.max(4.0, metrics.hallHeight - 0.8);
      for (const lx of [-30, 0, 30]) {
        const pl = new PointLight(0xfff0d8, 1.6, 90, 1.6);
        pl.position.set(lx, lightH, 0);
        group.add(pl);
      }

      // Поезд на одном из путей (прибывает, стоит у платформы, уезжает).
      const meta = metro.lineFix[preferredLine[name]] ?? metro.lineMeta[preferredLine[name]] ?? { color: 0x8a94a6 };
      const stripe = intColorToCss(meta.color);
      const trainGeo = buildTrainGeometry('#dde1e4', stripe, '#22303c', 4, 14, true);
      const trainMat = new MeshLambertMaterial({ vertexColors: true });
      const train = new Mesh(trainGeo, trainMat);
      train.name = `station-train-${name}`;
      // Трек сбоку от платформы (как у путей в stationLayout: platformEdge + 2.6)
      const trackZ = metrics.platformEdge + 2.6;
      train.position.set(-200, 0.16, trackZ);
      group.add(train);

      this.root.add(group);
      this.stations.set(name, {
        name,
        lat: base.lat,
        lon: base.lon,
        depth,
        heading,
        camHeadingDeg,
        group,
        train,
        trainPhase: STATION_TRAIN_PHASE[name],
        halfLen: metrics.halfLen,
        x: loc.x,
        y: loc.y,
        z: loc.z,
      });
    }
  }

  /** Анимация поездов у платформ и LOD-отсечение обзора (вызывается ThreeOverlay каждый кадр). */
  update(frame: OverlayFrameInfo): void {
    if (this.suppressed) return;
    const t = frame.time;
    // D7.3: в обзорном подземном режиме (активная станция не выбрана) подробные модели
    // показываем только вблизи камеры — дальние станции не рисуются (экономия draw calls).
    if (this.visible && this.active == null && !this.suppressed) {
      const R = 1200;
      for (const info of this.stations.values()) {
        const dx = frame.cameraX - info.x;
        const dz = frame.cameraZ - info.z;
        info.group.visible = dx * dx + dz * dz <= R * R;
      }
    }
    for (const info of this.stations.values()) {
      if (!info.group.visible) continue;
      const cycle = 34;
      const local = (((t + info.trainPhase) % cycle) + cycle) % cycle;
      const half = info.halfLen;
      const enterLen = half + 24;
      let x: number;
      if (local < 11) {
        // прибытие: с -enterLen к 0 с замедлением
        const p = local / 11;
        const ease = 1 - Math.pow(1 - p, 2.2);
        x = -enterLen * (1 - ease);
      } else if (local < 23) {
        // стоянка у платформы
        x = 0;
      } else if (local < 34) {
        // отправление: от 0 к +enterLen с ускорением
        const p = (local - 23) / 11;
        const ease = Math.pow(p, 2.0);
        x = enterLen * ease;
      } else {
        x = enterLen;
      }
      info.train.position.x = x;
      info.train.visible = local < 34;
    }
  }

  /** Показ слоя (подземный режим). */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.visible = visible;
    this.applyActive();
  }

  /** Включить «Исследовать станцию»: видна только активная станция. null — все. */
  setActiveStation(name: ReferenceStationName | null): void {
    this.active = name;
    this.applyActive();
  }

  getActiveStation(): ReferenceStationName | null {
    return this.active;
  }

  /**
   * D7.4: временно скрыть весь слой эталонных станций (когда исследуется универсальная
   * станция — чтобы рядом не рисовались чужие эталонные залы и не росли draw calls).
   */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (suppressed) {
      for (const info of this.stations.values()) info.group.visible = false;
    } else {
      this.applyActive();
    }
  }

  private applyActive(): void {
    for (const [name, info] of this.stations) {
      info.group.visible = this.suppressed ? false : this.active == null ? true : name === this.active;
    }
    if (!this.visible) this.root.visible = false;
  }

  hasStation(name: string): name is ReferenceStationName {
    return this.stations.has(name as ReferenceStationName);
  }

  getExploreTarget(name: string): StationExploreTarget | null {
    const info = this.stations.get(name as ReferenceStationName);
    if (!info) return null;
    return {
      name: info.name,
      lat: info.lat,
      lon: info.lon,
      depth: info.depth,
      headingDeg: info.camHeadingDeg,
      eyeHeight: -info.depth + 1.1 + 1.7,
    };
  }

  getStationNames(): ReferenceStationName[] {
    return [...this.stations.keys()];
  }

  /** Диагностика. */
  getStats(): { count: number; active: ReferenceStationName | null; names: string[] } {
    return { count: this.stations.size, active: this.active, names: [...this.stations.keys()] };
  }

  dispose(): void {
    this.root.clear();
    this.stations.clear();
  }
}