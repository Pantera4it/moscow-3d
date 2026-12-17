/**
 * Хранитель активного графа полос (LaneGraph) для систем LivingCity D3.
 * Пересобирает граф из отображаемых тайлов вокруг камеры, когда меняется набор тайлов
 * или камера смещается заметно дальше (с троттлингом, чтобы не пересобирать каждый кадр).
 */
import type { LivingCity, TileNetwork } from './LivingCity';
import { buildLaneGraph, type GraphSourceTile, type LaneGraph } from './graph';

export class CityGraphKeeper {
  private graph: LaneGraph | null = null;
  private version = 0;
  private lastSig = '';
  private lastBuildTime = -1e9;
  private lastRadius = 0;
  private lastCenterX = NaN;
  private lastCenterZ = NaN;

  constructor(private readonly city: LivingCity) {}

  get current(): LaneGraph | null {
    return this.graph;
  }

  private collectSources(centerX: number, centerZ: number, radiusM: number): TileNetwork[] {
    const out: TileNetwork[] = [];
    this.city.forEachNetwork(true, (net) => {
      if (Math.hypot(net.centerX - centerX, net.centerZ - centerZ) <= radiusM + net.halfDiagM + 120) {
        out.push(net);
      }
    });
    out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return out;
  }

  /**
   * Возвращает актуальный граф (может быть null, если подходящих тайлов нет).
   * time — монотонное время в секундах для троттлинга пересборки.
   */
  ensure(centerX: number, centerZ: number, radiusM: number, time: number): LaneGraph | null {
    const nets = this.collectSources(centerX, centerZ, radiusM);
    const sig = nets.map((n) => n.key).join('|');
    if (!this.graph) {
      if (!nets.length) return null;
      this.rebuild(nets, centerX, centerZ, radiusM, time, sig);
      return this.graph;
    }
    const sigChanged = sig !== this.lastSig;
    const moved =
      Math.hypot(this.lastCenterX - centerX, this.lastCenterZ - centerZ) > 140 ||
      Math.abs(this.lastRadius - radiusM) > 50;
    if (!sigChanged && !moved) return this.graph;
    if (time - this.lastBuildTime < 0.45) return this.graph;
    if (!nets.length) {
      // Все тайлы ушли — оставляем старый граф до появления новых (агенты выселятся по радиусу)
      return this.graph;
    }
    this.rebuild(nets, centerX, centerZ, radiusM, time, sig);
    return this.graph;
  }

  private rebuild(nets: TileNetwork[], centerX: number, centerZ: number, radiusM: number, time: number, sig: string): void {
    const sources: GraphSourceTile[] = nets.map((net) => ({
      key: net.key,
      data: net.data,
      objects: net.objects,
      stops: net.stops,
      centerX: net.centerX,
      centerZ: net.centerZ,
    }));
    this.version++;
    this.graph = buildLaneGraph(sources, { centerX, centerZ, radiusM, version: this.version });
    this.lastSig = sig;
    this.lastBuildTime = time;
    this.lastRadius = radiusM;
    this.lastCenterX = centerX;
    this.lastCenterZ = centerZ;
  }

  dispose(): void {
    this.graph = null;
    this.version = 0;
    this.lastSig = '';
    this.lastBuildTime = -1e9;
  }
}
