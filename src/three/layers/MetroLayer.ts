import {
  CatmullRomCurve3,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  SphereGeometry,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import type { OverlayLayer, OverlayFrameInfo } from '../ThreeOverlay';
import { CITY_QUALITY, GEO_ANCHOR, type QualityKey } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import type { EpochsFile, MetroFile } from '../../world/types';
import { stationOpenedBy } from '../../world/epochs';
import { intColorToCss } from '../../world/search';
import type { LivingAgentInfo, LivingPickPoint } from '../../city/living/LivingCity';
import { buildTrainGeometry } from '../models/livingModels';

const TUBE_RADIUS_M = 13;
const STATION_RADIUS_M = 34;
const METRO_TRAIN_SPEED = 15; // м/с (~54 км/ч)
const METRO_TRAIN_ACCEL = 1.0;
const METRO_TRAIN_BRAKE = 1.15;

interface MetroTrain {
  id: number;
  lineIndex: number;
  dir: 1 | -1;
  s: number;
  speed: number;
  state: 'run' | 'dwell';
  dwell: number;
  dwellMax: number;
  nextStationIdx: number;
  lastStationName: string | null;
  nextStationName: string | null;
  reason: 'none' | 'stop' | 'dwell' | 'terminus';
}

interface MetroLineRuntime {
  ref: string;
  name: string;
  color: Color;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  cum: Float32Array;
  length: number;
  stationNames: string[];
  stationS: number[];
  trainMesh: InstancedMesh;
  trains: MetroTrain[];
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/**
 * 3D-сеть Московского метро в Three.js (X-ray поверх карты) + поезда D3/D4:
 *  - 15 линий и 256 станций из справочной сети legacy (X-ray трубки и сферы станций — как в D0/D1/D2);
 *  - поезда ходят по тем же сглаженным кривым линий, останавливаются на станциях (dwell),
 *    разворачиваются на конечных; модель поезда — 6 вагонов с цветной полосой линии;
 *  - видны и в X-Ray режиме (поверх карты), и в подземном режиме (поверхность скрывается в App);
 *  - управление: setTrainsEnabled, setDensity, setPaused, setQuality, setEpochYear (D4: только открытые
 *    к году станции/линии — перестраивает трубки, станции и поезда);
 *  - выбор мышью и карточка.
 */
export class MetroLayer implements OverlayLayer {
  readonly root = new Group();
  lineCount = 0;
  stationCount = 0;

  private readonly metro: MetroFile;
  private readonly epochs: EpochsFile | null;
  private epochYear: number | null = null;
  private readonly baseGeo: SphereGeometry;
  private readonly runtimeGeos: BufferGeometry[] = [];
  private readonly runtimeMats: Material[] = [];
  private readonly linesRuntime: MetroLineRuntime[] = [];
  private readonly displayRoot: Group;
  private readonly trainsRoot: Group;
  private trainsEnabled = true;
  private paused = false;
  private density = 0.6;
  private maxPerDir = 1;
  private simTime = 0;
  private accum = 0;
  private nextTrainId = 1;
  private rngState = 0x5eed1234;
  private readonly tmpMat = new Matrix4();
  private readonly tmpVecA = new Vector3();
  private readonly tmpVecB = new Vector3();
  private readonly tmpVecC = new Vector3();
  private readonly tmpVecD = new Vector3();
  private readonly quat = new Quaternion();

  constructor(metro: MetroFile, epochs: EpochsFile | null = null) {
    this.root.name = 'metro3d-network';
    this.metro = metro;
    this.epochs = epochs;
    this.displayRoot = new Group();
    this.displayRoot.name = 'metro-network-static';
    this.trainsRoot = new Group();
    this.trainsRoot.name = 'metro-trains';
    this.root.add(this.displayRoot);
    this.root.add(this.trainsRoot);
    this.baseGeo = new SphereGeometry(STATION_RADIUS_M, 10, 8);
    this.rebuildLines();
    this.setQuality('medium');
  }

  private clearRuntime(): void {
    this.displayRoot.clear();
    this.trainsRoot.clear();
    this.linesRuntime.length = 0;
    for (const g of this.runtimeGeos) g.dispose();
    for (const m of this.runtimeMats) m.dispose();
    this.runtimeGeos.length = 0;
    this.runtimeMats.length = 0;
    this.lineCount = 0;
    this.stationCount = 0;
    this.accum = 0;
  }

  private rebuildLines(): void {
    this.clearRuntime();
    const anchor = GEO_ANCHOR;
    let lineCount = 0;
    let stationCount = 0;

    for (const line of this.metro.lines) {
      const meta = this.metro.lineFix[line.ref] ?? this.metro.lineMeta[line.ref] ?? { name: `Линия ${line.ref}`, color: 0x8a94a6 };
      const color = new Color(intColorToCss(meta.color));
      const baseDepth = this.metro.lineBaseDepth[line.ref] ?? 20;

      const pts: Vector3[] = [];
      const stationNames: string[] = [];
      let validStations = 0;
      for (const [name, lat, lon] of line.stations) {
        if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
        if (this.epochYear != null && this.epochs && !stationOpenedBy(this.epochs, name, line.ref, this.epochYear)) continue;
        const depth = this.metro.stationDepths[name] ?? baseDepth;
        const p = geodeticToThreeLocal(lat, lon, -Math.abs(depth), anchor);
        pts.push(new Vector3(p.x, p.y, p.z));
        stationNames.push(name);
        validStations++;
      }
      if (pts.length < 2) continue;

      // Тоннель линии: плавная кривая через станции (как в D0–D2)
      const curve = new CatmullRomCurve3(pts, false, 'centripetal', 0.5);
      const segments = Math.max(24, Math.min(720, pts.length * 10));
      const tubeGeo = new TubeGeometry(curve, segments, TUBE_RADIUS_M, 6, false);
      const lineMat = new MeshBasicMaterial({ color, toneMapped: false });
      this.runtimeGeos.push(tubeGeo);
      this.runtimeMats.push(lineMat);
      const tube = new Mesh(tubeGeo, lineMat);
      tube.name = `metro-line-${line.ref}`;
      this.displayRoot.add(tube);

      // Станции линии — один InstancedMesh на линию
      const stationMat = new MeshBasicMaterial({ color: color.clone().lerp(new Color(0xffffff), 0.25), toneMapped: false });
      this.runtimeMats.push(stationMat);
      const stations = new InstancedMesh(this.baseGeo, stationMat, pts.length);
      stations.name = `metro-stations-${line.ref}`;
      const matrix = new Matrix4();
      const quat = new Quaternion();
      for (let i = 0; i < pts.length; i++) {
        matrix.compose(pts[i], quat, new Vector3(1, 1, 1));
        stations.setMatrixAt(i, matrix);
      }
      stations.instanceMatrix.needsUpdate = true;
      stations.computeBoundingSphere();
      this.displayRoot.add(stations);

      // Трасса для поездов: равномерные точки кривой (та же геометрия пути)
      const sampleCount = Math.max(48, Math.min(900, pts.length * 14));
      const spaced = curve.getSpacedPoints(sampleCount);
      const xs = new Float32Array(spaced.length);
      const ys = new Float32Array(spaced.length);
      const zs = new Float32Array(spaced.length);
      const cum = new Float32Array(spaced.length);
      let total = 0;
      for (let i = 0; i < spaced.length; i++) {
        xs[i] = spaced[i].x;
        ys[i] = spaced[i].y;
        zs[i] = spaced[i].z;
        if (i > 0) total += spaced[i].distanceTo(spaced[i - 1]);
        cum[i] = total;
      }
      // Позиции станций вдоль трассы (ближайшая точка полилинии к контрольной станции)
      const stationS: number[] = [];
      for (const p of pts) {
        let bestD = Infinity;
        let bestS = 0;
        for (let i = 0; i < spaced.length; i++) {
          const d = (xs[i] - p.x) ** 2 + (ys[i] - p.y) ** 2 + (zs[i] - p.z) ** 2;
          if (d < bestD) {
            bestD = d;
            bestS = cum[i];
          }
        }
        stationS.push(bestS);
      }
      for (let i = 1; i < stationS.length; i++) {
        if (stationS[i] < stationS[i - 1] + 40) stationS[i] = stationS[i - 1] + 40;
      }
      for (let i = 0; i < stationS.length; i++) {
        if (stationS[i] > total - 5) stationS[i] = Math.max(0, total - 5);
      }

      // Геометрия поезда линии (цветная полоса по цвету линии)
      const stripe = `#${color.getHexString()}`;
      const trainGeo = buildTrainGeometry('#dde1e4', stripe, '#22303c', 6, 16.8, true);
      this.runtimeGeos.push(trainGeo);
      const trainMat = new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
      this.runtimeMats.push(trainMat);
      const trainMesh = new InstancedMesh(trainGeo, trainMat, 6);
      trainMesh.name = `metro-trains-${line.ref}`;
      trainMesh.count = 0;
      trainMesh.visible = false;
      trainMesh.frustumCulled = false;
      trainMesh.instanceMatrix.setUsage(DynamicDrawUsage);
      trainMesh.matrixAutoUpdate = false;
      this.trainsRoot.add(trainMesh);

      const runtime: MetroLineRuntime = {
        ref: line.ref,
        name: meta.name,
        color,
        x: xs,
        y: ys,
        z: zs,
        cum,
        length: total,
        stationNames,
        stationS,
        trainMesh,
        trains: [],
      };
      this.linesRuntime.push(runtime);
      lineCount++;
      stationCount += validStations;
    }

    this.lineCount = lineCount;
    this.stationCount = stationCount;
    this.trainsRoot.visible = this.trainsEnabled;
  }

  /** D4: историческая эпоха — оставить только станции/линии, открытые к году (null — все). */
  setEpochYear(year: number | null): void {
    if (this.epochYear === year) return;
    this.epochYear = year;
    this.rebuildLines();
    this.nextTrainId = 1;
    if (this.trainsEnabled) {
      this.ensureTrains();
      this.syncMeshes();
    } else {
      this.removeAllTrains();
    }
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  /** Настройки поездов D3. */
  setTrainsEnabled(enabled: boolean): void {
    this.trainsEnabled = enabled;
    this.trainsRoot.visible = enabled;
    if (!enabled) this.removeAllTrains();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  setDensity(density: number): void {
    this.density = clamp(density, 0, 1);
  }

  setQuality(quality: QualityKey): void {
    this.maxPerDir = CITY_QUALITY[quality].metroTrainsPerDir;
  }

  private random(): number {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private removeAllTrains(): void {
    for (const line of this.linesRuntime) {
      line.trains.length = 0;
      line.trainMesh.count = 0;
      line.trainMesh.visible = false;
    }
  }

  private desiredPerDir(): number {
    if (!this.trainsEnabled) return 0;
    if (this.density <= 0.05) return 0;
    const want = Math.ceil(this.maxPerDir * this.density - 1e-6);
    return clamp(want, 0, 2);
  }

  private ensureTrains(): void {
    const want = this.desiredPerDir();
    for (let li = 0; li < this.linesRuntime.length; li++) {
      const line = this.linesRuntime[li];
      if (want <= 0) {
        line.trains.length = 0;
        continue;
      }
      for (const dir of [1, -1] as const) {
        const count = line.trains.filter((t) => t.dir === dir).length;
        if (count > want) {
          for (let i = line.trains.length - 1; i >= 0 && line.trains.filter((t) => t.dir === dir).length > want; i--) {
            if (line.trains[i].dir === dir) line.trains.splice(i, 1);
          }
        } else {
          for (let k = count; k < want; k++) {
            this.spawnTrain(li, line, dir, k, want);
          }
        }
      }
    }
  }

  private spawnTrain(lineIndex: number, line: MetroLineRuntime, dir: 1 | -1, slot: number, total: number): void {
    const nSt = line.stationS.length;
    if (nSt < 2) return;
    const frac = (slot + 0.5) / total;
    const s = clamp(line.length * (0.1 + 0.75 * frac) + (this.random() - 0.5) * 200, 10, line.length - 10);
    const train: MetroTrain = {
      id: this.nextTrainId++,
      lineIndex,
      dir,
      s,
      speed: 0,
      state: 'run',
      dwell: 0,
      dwellMax: 1,
      nextStationIdx: this.findNextStation(line, s, dir),
      lastStationName: null,
      nextStationName: null,
      reason: 'none',
    };
    train.speed = METRO_TRAIN_SPEED * 0.4;
    line.trains.push(train);
  }

  private findNextStation(line: MetroLineRuntime, s: number, dir: 1 | -1): number {
    const n = line.stationS.length;
    if (dir === 1) {
      for (let i = 0; i < n; i++) if (line.stationS[i] > s + 25) return i;
      return -1;
    }
    for (let i = n - 1; i >= 0; i--) if (line.stationS[i] < s - 25) return i;
    return -1;
  }

  private advanceStation(train: MetroTrain, line: MetroLineRuntime): void {
    const n = line.stationS.length;
    if (train.dir === 1) {
      let idx = train.nextStationIdx;
      if (idx >= 0 && idx < n && line.stationS[idx] <= train.s + 1) idx++;
      while (idx < n && line.stationS[idx] <= train.s + 2) idx++;
      if (idx >= n) {
        train.dir = -1;
        train.nextStationIdx = this.findNextStation(line, train.s, -1);
      } else {
        train.nextStationIdx = idx;
      }
    } else {
      let idx = train.nextStationIdx;
      if (idx >= 0 && idx < n && line.stationS[idx] >= train.s - 1) idx--;
      while (idx >= 0 && line.stationS[idx] >= train.s - 2) idx--;
      if (idx < 0) {
        train.dir = 1;
        train.nextStationIdx = this.findNextStation(line, train.s, 1);
      } else {
        train.nextStationIdx = idx;
      }
    }
  }

  update(frame: OverlayFrameInfo): void {
    if (this.paused) return;
    const dtClamped = clamp(frame.dt, 0, 0.1);
    this.accum += dtClamped;
    let steps = 0;
    while (this.accum >= 1 / 30 && steps < 2) {
      this.accum -= 1 / 30;
      this.step(1 / 30);
      steps++;
    }
    if (steps === 2) this.accum = 0;
    this.syncMeshes();
  }

  private step(dt: number): void {
    this.simTime += dt;
    this.ensureTrains();
    for (const line of this.linesRuntime) {
      for (const train of line.trains) {
        train.reason = 'none';
        if (train.state === 'dwell') {
          train.speed = 0;
          train.dwell -= dt;
          train.reason = train.dwellMax > 14 ? 'terminus' : 'dwell';
          if (train.dwell <= 0) {
            train.state = 'run';
            this.advanceStation(train, line);
          }
          continue;
        }
        const idx = train.nextStationIdx;
        const hasStop = idx >= 0 && idx < line.stationS.length;
        let targetSpeed = METRO_TRAIN_SPEED;
        let distToStop = Infinity;
        if (hasStop) {
          const stopS = line.stationS[idx];
          distToStop = (stopS - train.s) * train.dir;
          train.nextStationName = line.stationNames[idx] ?? null;
          const brakeDist = (train.speed * train.speed) / (2 * METRO_TRAIN_BRAKE);
          if (distToStop <= brakeDist + 1) {
            targetSpeed = 0;
            train.reason = 'stop';
          } else {
            targetSpeed = Math.min(METRO_TRAIN_SPEED, Math.sqrt(2 * METRO_TRAIN_BRAKE * Math.max(0, distToStop - 1)));
          }
        } else {
          train.nextStationName = null;
          const distEnd = train.dir === 1 ? line.length - train.s : train.s;
          targetSpeed = Math.min(METRO_TRAIN_SPEED, Math.sqrt(2 * METRO_TRAIN_BRAKE * Math.max(0, distEnd)));
        }
        if (targetSpeed > train.speed) train.speed = Math.min(targetSpeed, train.speed + METRO_TRAIN_ACCEL * dt);
        else train.speed = Math.max(targetSpeed, train.speed - METRO_TRAIN_BRAKE * dt);
        train.s += train.speed * dt * train.dir;

        if (hasStop && distToStop <= 1.0) {
          train.s = line.stationS[idx];
          train.speed = 0;
          train.state = 'dwell';
          train.dwell = 12 + this.random() * 6;
          train.dwellMax = train.dwell;
          train.lastStationName = line.stationNames[idx] ?? null;
          train.reason = 'dwell';
        } else if (train.s <= 2 && train.dir === -1) {
          train.s = 0;
          train.speed = 0;
          train.state = 'dwell';
          train.dwell = 15;
          train.dwellMax = 15;
          train.dir = 1;
          train.nextStationIdx = this.findNextStation(line, train.s, 1);
          train.reason = 'terminus';
        } else if (train.s >= line.length - 2 && train.dir === 1) {
          train.s = line.length;
          train.speed = 0;
          train.state = 'dwell';
          train.dwell = 15;
          train.dwellMax = 15;
          train.dir = -1;
          train.nextStationIdx = this.findNextStation(line, train.s, -1);
          train.reason = 'terminus';
        }
      }
    }
  }

  private sampleLine(line: MetroLineRuntime, s: number): { x: number; y: number; z: number; tx: number; ty: number; tz: number } {
    const { x, y, z, cum, length } = line;
    const n = x.length;
    const d = clamp(s, 0, length);
    let i = 1;
    while (i < n - 1 && cum[i] < d) i++;
    const s0 = cum[i - 1];
    const s1 = cum[i];
    const f = s1 > s0 ? (d - s0) / (s1 - s0) : 0;
    let tx = x[i] - x[i - 1];
    let ty = y[i] - y[i - 1];
    let tz = z[i] - z[i - 1];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    return {
      x: x[i - 1] + (x[i] - x[i - 1]) * f,
      y: y[i - 1] + (y[i] - y[i - 1]) * f,
      z: z[i - 1] + (z[i] - z[i - 1]) * f,
      tx,
      ty,
      tz,
    };
  }

  private syncMeshes(): void {
    for (const line of this.linesRuntime) {
      const mesh = line.trainMesh;
      const trains = line.trains;
      mesh.count = trains.length;
      mesh.visible = this.trainsEnabled && trains.length > 0;
      if (!mesh.visible) continue;
      for (let i = 0; i < trains.length; i++) {
        const t = trains[i];
        const p = this.sampleLine(line, t.s);
        this.tmpVecA.set(p.tx * t.dir, p.ty * t.dir, p.tz * t.dir).normalize();
        this.tmpVecB.set(0, 1, 0);
        this.tmpVecC.crossVectors(this.tmpVecA, this.tmpVecB);
        if (this.tmpVecC.lengthSq() < 1e-5) this.tmpVecC.set(0, 0, 1);
        this.tmpVecC.normalize();
        this.tmpVecD.crossVectors(this.tmpVecC, this.tmpVecA).normalize();
        this.tmpMat.makeBasis(this.tmpVecA, this.tmpVecD, this.tmpVecC);
        this.tmpMat.setPosition(p.x, p.y, p.z);
        mesh.setMatrixAt(i, this.tmpMat);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    void this.quat;
  }

  // --- Выбор мышью и карточка ---

  getPickables(): LivingPickPoint[] {
    const out: LivingPickPoint[] = [];
    if (!this.root.visible || !this.trainsEnabled) return out;
    for (const line of this.linesRuntime) {
      for (const train of line.trains) {
        const p = this.sampleLine(line, train.s);
        out.push({ agentId: train.id, x: p.x, y: p.y + 3, z: p.z });
        for (const off of [-35, 35]) {
          const s = clamp(train.s + off, 0, line.length);
          const q = this.sampleLine(line, s);
          out.push({ agentId: train.id, x: q.x, y: q.y + 3, z: q.z });
        }
      }
    }
    return out;
  }

  describeAgent(agentId: number): LivingAgentInfo | null {
    let foundLine: MetroLineRuntime | null = null;
    let foundTrain: MetroTrain | null = null;
    for (const line of this.linesRuntime) {
      const t = line.trains.find((x) => x.id === agentId);
      if (t) {
        foundLine = line;
        foundTrain = t;
        break;
      }
    }
    if (!foundLine || !foundTrain) return null;
    const p = this.sampleLine(foundLine, foundTrain.s);
    const state =
      foundTrain.state === 'dwell'
        ? foundTrain.reason === 'terminus'
          ? 'разворот на конечной станции'
          : 'стоянка на станции'
        : 'в пути';
    const facts: [string, string][] = [
      ['Линия', foundLine.name],
      ['Скорость', `${Math.round(foundTrain.speed * 3.6)} км/ч`],
      ['Состояние', state],
      ['Следующая станция', foundTrain.nextStationName ?? '—'],
      ['Последняя станция', foundTrain.lastStationName ?? '—'],
      ['Направление', foundTrain.dir === 1 ? 'по линии (к следующей станции)' : 'в обратную сторону'],
    ];
    return {
      agentId,
      title: `Поезд метро · ${foundLine.name} линия`,
      subtitle: 'Московское метро · движение по линии',
      kindLabel: 'Метро',
      description:
        'Поезд движется по линии справочной сети метро (реальные названия станций, приближённые координаты и глубины из данных legacy). Расписание и число поездов симуляционные.',
      facts,
      warn: 'Расписание симуляционное; координаты и глубины станций — справочные (legacy), не точная геодезия.',
      source: 'Линии и станции: справочник legacy MOSCOW 3D; движение — симуляция D3.',
      x: p.x,
      y: p.y + 3,
      z: p.z,
    };
  }

  getStats(): { trains: number; lines: number; stations: number; trainsEnabled: boolean } {
    let trains = 0;
    for (const line of this.linesRuntime) trains += line.trains.length;
    return { trains, lines: this.lineCount, stations: this.stationCount, trainsEnabled: this.trainsEnabled };
  }

  dispose(): void {
    this.removeAllTrains();
    this.clearRuntime();
    this.baseGeo.dispose();
  }
}
