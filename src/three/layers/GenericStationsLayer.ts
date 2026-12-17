/**
 * D7.4 — слой универсальных 3D-интерьеров всех остальных станций метро (ленивый).
 *
 * В отличие от десяти эталонных станций (ReferenceStationsLayer, строятся один раз),
 * здесь интерьеры создаются ПО ТРЕБОВАНИЮ:
 *  - при «Исследовать станцию» — только активная станция;
 *  - в подземном обзоре — станции в радиусе LOD (900 м) от камеры, не более одной
 *    постройки за кадр; далёкие станции остаются в X-ray-слое MetroLayer;
 *  - кэш ограничен (MAX_BUILT), лишние модели выгружаются с dispose геометрий/материалов/текстур.
 */
import {
  AmbientLight,
  Group,
  Mesh,
  MeshLambertMaterial,
  PointLight,
  type BufferGeometry,
  type Material,
  type Object3D,
  type Texture,
} from 'three';
import type { OverlayLayer, OverlayFrameInfo } from '../ThreeOverlay';
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import type { MetroFile } from '../../world/types';
import { buildTrainGeometry } from '../models/livingModels';
import { buildStationCatalog, type StationArchetype, type StationMeta } from '../stations/stationTypes';
import { buildGenericStation, metricsForArchetype } from '../stations/buildGenericStation';

const LOD_RADIUS_M = 900;
const MAX_BUILT = 6;
const TRAIN_CYCLE = 34;

interface BuiltGenericStation {
  meta: StationMeta;
  group: Group;
  train: Mesh;
  x: number;
  y: number;
  z: number;
  trainPhase: number;
  halfLen: number;
}

export interface GenericExploreTarget {
  name: string;
  lat: number;
  lon: number;
  depth: number;
  headingDeg: number;
  eyeHeight: number;
}

export interface GenericStationsStats {
  total: number;
  built: number;
  active: string | null;
  cached: string[];
  byArchetype: Record<string, number>;
}

export interface GenericStationsAudit {
  total: number;
  built: number;
  failed: string[];
  minMeshes: number;
  archetypes: Record<string, number>;
}

function disposeObjectTree(root: Object3D): void {
  root.traverse((obj) => {
    const o = obj as unknown as { geometry?: BufferGeometry; material?: Material | Material[] };
    if (o.geometry && typeof o.geometry.dispose === 'function') o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const mat of mats) {
      const mm = mat as unknown as { map?: Texture | null; dispose?: () => void };
      if (mm.map && typeof mm.map.dispose === 'function') mm.map.dispose();
      if (typeof mm.dispose === 'function') mm.dispose();
    }
  });
}

export class GenericStationsLayer implements OverlayLayer {
  readonly root = new Group();
  private readonly catalog: Map<string, StationMeta>;
  private readonly coords = new Map<string, { x: number; y: number; z: number }>();
  private readonly built = new Map<string, BuiltGenericStation>();
  private active: string | null = null;
  private visible = false;
  private suppressed = false;

  constructor(metro: MetroFile) {
    this.root.name = 'generic-stations';
    this.root.add(new AmbientLight(0xffffff, 1.15));
    this.catalog = buildStationCatalog(metro);
    // Предрасчёт якорных координат (дёшево, без геометрии) — для LOD и постройки по требованию.
    for (const meta of this.catalog.values()) {
      if (meta.isReference) continue;
      const loc = geodeticToThreeLocal(meta.lat, meta.lon, meta.baseHeight, GEO_ANCHOR);
      this.coords.set(meta.name, { x: loc.x, y: loc.y, z: loc.z });
    }
    this.root.visible = false;
  }

  hasStation(name: string): boolean {
    const meta = this.catalog.get(name);
    return !!meta && !meta.isReference;
  }

  getExploreTarget(name: string): GenericExploreTarget | null {
    const meta = this.catalog.get(name);
    if (!meta || meta.isReference) return null;
    const m = metricsForArchetype(meta);
    return {
      name: meta.name,
      lat: meta.lat,
      lon: meta.lon,
      depth: meta.depth,
      headingDeg: meta.camHeadingDeg,
      eyeHeight: meta.baseHeight + m.platformH + 1.7,
    };
  }

  /** Построить станцию (если ещё не построена) и положить в кэш. */
  ensureBuilt(name: string): BuiltGenericStation | null {
    const existing = this.built.get(name);
    if (existing) return existing;
    const meta = this.catalog.get(name);
    const c = this.coords.get(name);
    if (!meta || !c || meta.isReference) return null;
    const m = metricsForArchetype(meta);
    const group = buildGenericStation(meta);
    group.position.set(c.x, c.y, c.z);
    group.rotation.y = meta.rotationY;

    // Локальный поезд станции (полоса по цвету линии), как у эталонных станций
    const trainGeo = buildTrainGeometry('#dde1e4', meta.lineColor, '#22303c', 4, 14, true);
    const trainMat = new MeshLambertMaterial({ vertexColors: true });
    const train = new Mesh(trainGeo, trainMat);
    train.name = `generic-train-${name}`;
    train.position.set(-200, 0.16, m.platformEdge + 2.6);
    group.add(train);

    // Пара локальных источников света
    const lightH = Math.max(3.5, m.hallHeight - 0.8);
    for (const lx of [-m.halfLen * 0.45, m.halfLen * 0.45]) {
      const pl = new PointLight(0xfff0d8, 1.3, 60, 1.6);
      pl.position.set(lx, lightH, 0);
      group.add(pl);
    }

    group.visible = false;
    this.root.add(group);
    const info: BuiltGenericStation = {
      meta,
      group,
      train,
      x: c.x,
      y: c.y,
      z: c.z,
      trainPhase: meta.hash % TRAIN_CYCLE,
      halfLen: m.halfLen,
    };
    this.built.set(name, info);
    this.evictIfNeeded(name);
    return info;
  }

  private evictIfNeeded(keep: string): void {
    while (this.built.size > MAX_BUILT) {
      let oldest: string | null = null;
      for (const key of this.built.keys()) {
        if (key === keep || key === this.active) continue;
        oldest = key;
        break;
      }
      if (oldest == null) break;
      const info = this.built.get(oldest);
      this.built.delete(oldest);
      if (info) {
        info.group.removeFromParent();
        disposeObjectTree(info.group);
        info.group.clear();
      }
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.visible = visible;
    if (!visible) {
      for (const info of this.built.values()) info.group.visible = false;
    }
  }

  setActiveStation(name: string | null): void {
    this.active = name;
    if (name) {
      const info = this.ensureBuilt(name);
      for (const [key, b] of this.built) b.group.visible = key === name && !!info && !this.suppressed;
    } else {
      for (const b of this.built.values()) b.group.visible = false;
    }
  }

  /**
   * D7.4: временно скрыть весь универсальный слой (когда исследуется эталонная станция —
   * чтобы рядом не строились/не рисовались универсальные станции и не росли draw calls).
   */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (suppressed) {
      for (const b of this.built.values()) b.group.visible = false;
    }
  }

  getActiveStation(): string | null {
    return this.active;
  }

  update(frame: OverlayFrameInfo): void {
    if (!this.visible || this.suppressed) return;
    const t = frame.time;
    if (this.active != null) {
      const info = this.ensureBuilt(this.active);
      for (const [key, b] of this.built) b.group.visible = key === this.active && !!info;
    } else {
      // LOD-обзор: строим/показываем только станции в радиусе LOD; далёкие — X-ray
      const R2 = LOD_RADIUS_M * LOD_RADIUS_M;
      let buildsThisFrame = 0;
      for (const meta of this.catalog.values()) {
        if (meta.isReference) continue;
        const c = this.coords.get(meta.name);
        if (!c) continue;
        const dx = frame.cameraX - c.x;
        const dz = frame.cameraZ - c.z;
        const near = dx * dx + dz * dz <= R2;
        const b = this.built.get(meta.name);
        if (b) {
          b.group.visible = near;
        } else if (near && buildsThisFrame < 1) {
          const nb = this.ensureBuilt(meta.name);
          if (nb) {
            nb.group.visible = true;
            buildsThisFrame++;
          }
        }
      }
    }
    // Анимация поездов у платформ видимых построенных станций
    for (const info of this.built.values()) {
      if (!info.group.visible) continue;
      const local = (((t + info.trainPhase) % TRAIN_CYCLE) + TRAIN_CYCLE) % TRAIN_CYCLE;
      const enterLen = info.halfLen + 24;
      let x: number;
      if (local < 11) {
        const p = local / 11;
        const ease = 1 - Math.pow(1 - p, 2.2);
        x = -enterLen * (1 - ease);
      } else if (local < 23) {
        x = 0;
      } else if (local < TRAIN_CYCLE) {
        const p = (local - 23) / 11;
        x = enterLen * Math.pow(p, 2.0);
      } else {
        x = enterLen;
      }
      info.train.position.x = x;
      info.train.visible = local < TRAIN_CYCLE;
    }
  }

  getStats(): GenericStationsStats {
    const byArchetype: Record<string, number> = {};
    let total = 0;
    for (const meta of this.catalog.values()) {
      if (meta.isReference) continue;
      total++;
      byArchetype[meta.archetype] = (byArchetype[meta.archetype] ?? 0) + 1;
    }
    return {
      total,
      built: this.built.size,
      active: this.active,
      cached: [...this.built.keys()],
      byArchetype,
    };
  }

  /** Полный аудит: построить и проверить каждую универсальную станцию по очереди (затем выгрузить). */
  auditAll(): GenericStationsAudit {
    const failed: string[] = [];
    const archetypes: Record<string, number> = {};
    let built = 0;
    let minMeshes = Infinity;
    for (const meta of this.catalog.values()) {
      if (meta.isReference) continue;
      archetypes[meta.archetype] = (archetypes[meta.archetype] ?? 0) + 1;
      try {
        const g = buildGenericStation(meta);
        let meshCount = 0;
        g.traverse((o) => {
          if ((o as unknown as { isMesh?: boolean }).isMesh) meshCount++;
        });
        if (meshCount <= 0) {
          failed.push(meta.name);
        } else {
          built++;
          if (meshCount < minMeshes) minMeshes = meshCount;
        }
        disposeObjectTree(g);
        g.clear();
      } catch {
        failed.push(meta.name);
      }
    }
    return {
      total: built + failed.length,
      built,
      failed,
      minMeshes: minMeshes === Infinity ? 0 : minMeshes,
      archetypes,
    };
  }

  /** Справочно: архетипы (для диагностики/документации). */
  getArchetypeCounts(): Record<StationArchetype | string, number> {
    const out: Record<string, number> = {};
    for (const meta of this.catalog.values()) {
      if (meta.isReference) continue;
      out[meta.archetype] = (out[meta.archetype] ?? 0) + 1;
    }
    return out;
  }

  /** Метаданные конкретной универсальной станции (для диагностики/проверки). */
  getStationMeta(name: string): {
    name: string;
    archetype: StationArchetype;
    depth: number;
    baseHeight: number;
    approxDepth: boolean;
    approxType: boolean;
    transfer: boolean;
    lines: string[];
  } | null {
    const m = this.catalog.get(name);
    if (!m || m.isReference) return null;
    return {
      name: m.name,
      archetype: m.archetype,
      depth: m.depth,
      baseHeight: m.baseHeight,
      approxDepth: m.approxDepth,
      approxType: m.approxType,
      transfer: m.transfer,
      lines: m.lines.map((l) => l.name),
    };
  }

  dispose(): void {
    for (const info of this.built.values()) {
      info.group.removeFromParent();
      disposeObjectTree(info.group);
      info.group.clear();
    }
    this.built.clear();
    this.root.clear();
  }
}
