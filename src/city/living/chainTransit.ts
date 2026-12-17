/**
 * Симуляция движения по рельсовым линиям D3 (электрички/поезда и трамваи) — чистый TypeScript.
 *
 * Вагоны/поезда следуют по полилиниям реальных железнодорожных и трамвайных путей
 * (railNetwork.ts), разгоняются/тормозят, останавливаются на остановках (для ж/д это
 * симуляционные платформы, для трамваев — реальные POI-остановки либо симуляционные),
 * разворачиваются на конечных. Модуль не зависит от Three.js/Cesium.
 */
import { sampleRailLine, type RailLine, type RailStop } from './railNetwork';

export type RailVehicleKind = 'electric' | 'longdistance' | 'tram';

export interface RailVehicle {
  id: number;
  lineId: number;
  kind: RailVehicleKind;
  variantSeed: number;
  s: number;
  speed: number;
  dir: 1 | -1;
  x: number;
  y: number;
  z: number;
  yaw: number;
  dirX: number;
  dirZ: number;
  state: 'run' | 'dwell';
  dwell: number;
  dwellMax: number;
  nextStopIdx: number;
  lastStopName: string | null;
  nextStopName: string | null;
  reason: 'none' | 'stop' | 'terminus' | 'dwell';
  distanceFromCenter: number;
}

export interface RailSimParams {
  centerX: number;
  centerZ: number;
  radiusM: number;
  maxTrains: number;
  maxTrams: number;
  trainsEnabled: boolean;
  tramsEnabled: boolean;
  paused: boolean;
}

export interface RailSimStats {
  trains: number;
  trams: number;
  moving: number;
  stopped: number;
  lines: number;
  railLines: number;
  tramLines: number;
}

interface VehicleSpec {
  vmax: number;
  accel: number;
  brake: number;
  dwellMin: number;
  dwellMax: number;
  minLineLen: number;
  length: number;
}

const SPECS: Record<RailVehicleKind, VehicleSpec> = {
  electric: { vmax: 19, accel: 0.8, brake: 1.0, dwellMin: 12, dwellMax: 18, minLineLen: 420, length: 88 },
  longdistance: { vmax: 22, accel: 0.65, brake: 0.9, dwellMin: 16, dwellMax: 24, minLineLen: 550, length: 104 },
  tram: { vmax: 6.4, accel: 0.65, brake: 0.9, dwellMin: 8, dwellMax: 13, minLineLen: 220, length: 22 },
};

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export class ChainTransitSimulation {
  private lines: RailLine[] = [];
  readonly vehicles: RailVehicle[] = [];
  private nextId = 1;
  private time = 0;
  private accum = 0;
  private rngState = 0x2f6e2b1;
  private statsCache: RailSimStats = { trains: 0, trams: 0, moving: 0, stopped: 0, lines: 0, railLines: 0, tramLines: 0 };

  private random(): number {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  setLines(lines: RailLine[]): void {
    this.lines = lines;
    this.vehicles.length = 0;
  }

  getLines(): RailLine[] {
    return this.lines;
  }

  getLine(lineId: number): RailLine | undefined {
    return this.lines.find((l) => l.id === lineId);
  }

  getStats(): RailSimStats {
    const s: RailSimStats = {
      trains: 0,
      trams: 0,
      moving: 0,
      stopped: 0,
      lines: this.lines.length,
      railLines: 0,
      tramLines: 0,
    };
    for (const l of this.lines) {
      if (l.kind === 1) s.railLines++;
      else s.tramLines++;
    }
    for (const v of this.vehicles) {
      if (v.kind === 'tram') s.trams++;
      else s.trains++;
      if (v.speed > 0.5) s.moving++;
      else s.stopped++;
    }
    this.statsCache = s;
    return s;
  }

  update(dt: number, params: RailSimParams): void {
    if (params.paused) return;
    const clamped = clamp(dt, 0, 0.1);
    this.accum += clamped;
    let steps = 0;
    while (this.accum >= 1 / 30 && steps < 2) {
      this.accum -= 1 / 30;
      this.step(1 / 30, params);
      steps++;
    }
    if (steps === 2) this.accum = 0;
  }

  private step(dt: number, params: RailSimParams): void {
    this.time += dt;
    this.ensureVehicles(params);
    for (const v of this.vehicles) {
      const line = this.lines.find((l) => l.id === v.lineId);
      if (!line) continue;
      const spec = SPECS[v.kind];
      v.reason = 'none';

      if (v.state === 'dwell') {
        v.speed = 0;
        v.dwell -= dt;
        v.reason = 'dwell';
        this.updatePose(v, line);
        v.distanceFromCenter = Math.hypot(v.x - params.centerX, v.z - params.centerZ);
        if (v.dwell <= 0) {
          v.state = 'run';
          this.advanceStopTarget(v, line);
        }
        continue;
      }

      const stop = this.currentStop(v, line);
      const vmax = spec.vmax;
      let target = vmax;
      let distToStop = Infinity;
      if (stop) {
        distToStop = (stop.s - v.s) * v.dir;
        v.nextStopName = stop.name;
        // Заблаговременное торможение
        const brakeDist = (v.speed * v.speed) / (2 * spec.brake);
        if (distToStop <= brakeDist + 0.5) {
          target = 0;
          v.reason = 'stop';
        } else {
          const allowed = Math.sqrt(2 * spec.brake * Math.max(0, distToStop - 0.3));
          target = Math.min(vmax, allowed);
        }
      } else {
        v.nextStopName = null;
        // Без остановок — тормозим у концов линии
        const distEnd = v.dir === 1 ? line.length - v.s : v.s;
        const allowed = Math.sqrt(2 * spec.brake * Math.max(0, distEnd));
        target = Math.min(vmax, allowed);
      }
      if (target > v.speed) v.speed = Math.min(target, v.speed + spec.accel * dt);
      else v.speed = Math.max(target, v.speed - spec.brake * dt);
      v.s += v.speed * dt * v.dir;

      if (stop && distToStop <= 0.35) {
        // Прибытие на остановку
        v.s = stop.s;
        v.speed = 0;
        v.state = 'dwell';
        v.dwell = spec.dwellMin + this.random() * (spec.dwellMax - spec.dwellMin);
        v.dwellMax = v.dwell;
        v.lastStopName = stop.name;
        v.reason = 'dwell';
      } else if (v.s <= 0.05 && v.dir === -1) {
        v.s = 0;
        v.state = 'dwell';
        v.dwell = 4;
        v.dwellMax = 4;
        v.reason = 'terminus';
        v.dir = 1;
        v.nextStopIdx = this.findNextStopForDir(line, v.s, v.dir);
      } else if (v.s >= line.length - 0.05 && v.dir === 1) {
        v.s = line.length;
        v.state = 'dwell';
        v.dwell = 4;
        v.dwellMax = 4;
        v.reason = 'terminus';
        v.dir = -1;
        v.nextStopIdx = this.findNextStopForDir(line, v.s, v.dir);
      }

      this.updatePose(v, line);
      v.distanceFromCenter = Math.hypot(v.x - params.centerX, v.z - params.centerZ);
    }

    // Выселение ушедших далеко (для поездов радиус больше)
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      const maxD = params.radiusM * (v.kind === 'tram' ? 1.4 : 2.2);
      if (v.distanceFromCenter > maxD) this.vehicles.splice(i, 1);
    }
  }

  private currentStop(v: RailVehicle, line: RailLine): RailStop | null {
    if (v.nextStopIdx < 0 || v.nextStopIdx >= line.stops.length) return null;
    return line.stops[v.nextStopIdx];
  }

  private advanceStopTarget(v: RailVehicle, line: RailLine): void {
    if (!line.stops.length) {
      v.nextStopIdx = -1;
      return;
    }
    if (v.dir === 1) {
      let idx = v.nextStopIdx;
      // Индекс указывает на только что пройденную остановку (или ближайшую впереди при спавне)
      if (idx >= 0 && idx < line.stops.length && line.stops[idx].s <= v.s + 0.5) idx++;
      while (idx < line.stops.length && line.stops[idx].s <= v.s + 1) idx++;
      v.nextStopIdx = idx < line.stops.length ? idx : -1;
      if (v.nextStopIdx === -1) {
        // Конец линии: если не у конца — просто едем до конца и развернёмся там
      }
    } else {
      let idx = v.nextStopIdx;
      if (idx >= 0 && idx < line.stops.length && line.stops[idx].s >= v.s - 0.5) idx--;
      while (idx >= 0 && line.stops[idx].s >= v.s - 1) idx--;
      v.nextStopIdx = idx >= 0 ? idx : -1;
    }
  }

  private findNextStopForDir(line: RailLine, s: number, dir: 1 | -1): number {
    if (!line.stops.length) return -1;
    if (dir === 1) {
      for (let i = 0; i < line.stops.length; i++) if (line.stops[i].s > s + 4) return i;
      return -1;
    }
    for (let i = line.stops.length - 1; i >= 0; i--) if (line.stops[i].s < s - 4) return i;
    return -1;
  }

  private spawnVehicle(line: RailLine, kind: RailVehicleKind, s: number, dir: 1 | -1): void {
    const spec = SPECS[kind];
    const v: RailVehicle = {
      id: this.nextId++,
      lineId: line.id,
      kind,
      variantSeed: this.random(),
      s: clamp(s, 1, Math.max(1, line.length - 1)),
      speed: 0,
      dir,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      dirX: dir,
      dirZ: 0,
      state: 'run',
      dwell: 0,
      dwellMax: 1,
      nextStopIdx: -1,
      lastStopName: null,
      nextStopName: null,
      reason: 'none',
      distanceFromCenter: Infinity,
    };
    // Для поезда, стоящего вплотную к остановке, планируем следующую
    v.nextStopIdx = this.findNextStopForDir(line, v.s, dir);
    v.speed = Math.min(spec.vmax * 0.5, 6);
    this.updatePose(v, line);
    this.vehicles.push(v);
  }

  private ensureVehicles(params: RailSimParams): void {
    // Железнодорожные поезда
    let trains = 0;
    let trams = 0;
    for (const v of this.vehicles) {
      if (v.kind === 'tram') trams++;
      else trains++;
    }
    const spawnOnLines = (lineKind: 1 | 2, desired: number, current: number, enabled: boolean) => {
      if (!enabled) return;
      if (current >= desired) return;
      // Кандидаты: линии нужного вида, проходящие рядом с активной зоной
      const candidates = this.lines
        .filter((l) => l.kind === lineKind && l.length >= (lineKind === 2 ? SPECS.tram.minLineLen : 420) && l.distToCenter < params.radiusM + l.length * 0.5)
        .sort((a, b) => a.distToCenter - b.distToCenter || b.length - a.length);
      if (!candidates.length) return;
      let attempts = 0;
      while (current < desired && attempts++ < 8) {
        const line = candidates[(attempts - 1) % candidates.length];
        const existingOnLine = this.vehicles.filter((v) => v.lineId === line.id).length;
        // Не больше 2 поездов на линию
        if (existingOnLine >= (lineKind === 1 ? 2 : 2)) {
          if (attempts >= candidates.length * 2) break;
          continue;
        }
        const isTram = lineKind === 2;
        const kind: RailVehicleKind = isTram ? 'tram' : this.random() < 0.78 ? 'electric' : 'longdistance';
        const dir: 1 | -1 = existingOnLine === 0 ? 1 : -1;
        const s = existingOnLine === 0 ? line.length * (0.12 + this.random() * 0.45) : line.length * (0.55 + this.random() * 0.35);
        this.spawnVehicle(line, kind, s, dir);
        current++;
      }
    };
    spawnOnLines(1, params.maxTrains, trains, params.trainsEnabled);
    spawnOnLines(2, params.maxTrams, trams, params.tramsEnabled);
    // Выключенные типы — удаляем
    if (!params.trainsEnabled || !params.tramsEnabled) {
      for (let i = this.vehicles.length - 1; i >= 0; i--) {
        const v = this.vehicles[i];
        if ((!params.trainsEnabled && v.kind !== 'tram') || (!params.tramsEnabled && v.kind === 'tram')) this.vehicles.splice(i, 1);
      }
    }
  }

  private updatePose(v: RailVehicle, line: RailLine): void {
    const p = sampleRailLine(line, v.s);
    v.x = p.x;
    v.y = p.y;
    v.z = p.z;
    const tx = p.tx * v.dir;
    const tz = p.tz * v.dir;
    v.dirX = tx;
    v.dirZ = tz;
    v.yaw = Math.atan2(-tz, tx);
  }
}
