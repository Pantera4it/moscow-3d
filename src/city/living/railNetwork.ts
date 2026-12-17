/**
 * Построение линий наземного рельсового транспорта D3 из `TilePayload.roadNetwork.railSegments`
 * (реальные пути OpenStreetMap/OpenMapTiles: электрифицированные ж/д и трамвайные линии).
 *
 * Сырые короткие отрезки MVT склеиваются в цепочки по общим концам (степень 2 — продолжение,
 * степень ≠ 2 — ветвление/стык). Станции ж/д в тайлах OpenMapTiles отсутствуют, поэтому
 * платформы для электричек — симуляционные (явно помечаются simulated = true); для трамваев
 * используются реальные POI-остановки (tram_stop), а при их отсутствии — симуляционные.
 *
 * Модуль чистый (без Three.js/Cesium).
 */
import type { CityRoadNetwork } from '../types';

export interface RailSourceTile {
  key: string;
  data: CityRoadNetwork;
  objects: { name: string | null; kind: string; subclass: string; cls: string }[];
  stops: { kind: 'bus' | 'tram' | 'metro'; x: number; y: number; z: number; yaw: number; name: string | null }[];
}

export interface RailStop {
  s: number;
  x: number;
  y: number;
  z: number;
  /** Направление пути (a→b линии) в точке остановки. */
  dirX: number;
  dirZ: number;
  name: string;
  simulated: boolean;
}

export interface RailLine {
  id: number;
  kind: 1 | 2; // 1 — железная дорога, 2 — трамвай
  name: string | null;
  tileKey: string;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  cum: Float32Array;
  length: number;
  stops: RailStop[];
  /** Кратчайшее расстояние от линии до центра активной зоны, м. */
  distToCenter: number;
  loop: boolean;
  /** D6: реальные номера трамвайных маршрутов OSM, проходящих по этой линии (если загружены). */
  routeRefs: string[];
}

/** D6: геометрия реального трамвайного маршрута OSM в якорных ENU-координатах. */
export interface TramRouteGeometry {
  ref: string;
  name: string;
  /** Упорядоченные точки маршрута (x — восток, z — юг), якорные метры. */
  points: { x: number; z: number }[];
}

export interface BuildRailLinesOptions {
  kinds: (1 | 2)[];
  centerX: number;
  centerZ: number;
  radiusM: number;
  /** Минимальная длина итоговой линии, м. */
  minLineLengthM?: number;
}

export interface BuildRailLinesResult {
  lines: RailLine[];
  /** Статистика по исходным отрезкам (для диагностики). */
  rawSegments: number;
}

interface RawRailSeg {
  uid: number;
  tileKey: string;
  aKey: string;
  bKey: string;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  len: number;
  kind: 1 | 2;
  name: string | null;
  mx: number;
  mz: number;
}

export function buildRailLines(sources: RailSourceTile[], opts: BuildRailLinesOptions): BuildRailLinesResult {
  const minLen = opts.minLineLengthM ?? 220;
  const kindSet = new Set(opts.kinds);
  const raw: RawRailSeg[] = [];
  const stopCandidates: { kind: 'tram'; x: number; y: number; z: number; name: string | null }[] = [];
  const keyOf = (x: number, z: number): string => `${Math.round(x * 2)}:${Math.round(z * 2)}`;

  for (const src of sources) {
    const d = src.data;
    for (const st of src.stops) {
      if (st.kind === 'tram') stopCandidates.push({ kind: 'tram', x: st.x, y: st.y, z: st.z, name: st.name });
    }
    const segs = d.railSegments;
    const kinds = d.railKinds;
    const refs = d.railRef;
    for (let i = 0; i < d.railSegmentCount; i++) {
      const kindRaw = kinds && i < kinds.length ? kinds[i] : 1;
      if (kindRaw !== 1 && kindRaw !== 2) continue;
      if (!kindSet.has(kindRaw)) continue;
      const o = i * 7;
      const ax = segs[o];
      const ay = segs[o + 1];
      const az = segs[o + 2];
      const bx = segs[o + 3];
      const by = segs[o + 4];
      const bz = segs[o + 5];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.5 || len > 4000) continue;
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (Math.hypot(mx - opts.centerX, mz - opts.centerZ) > opts.radiusM + Math.min(600, len)) continue;
      const ref = refs && i < refs.length ? refs[i] : -1;
      const obj = ref >= 0 ? src.objects[ref] : undefined;
      raw.push({
        uid: raw.length,
        tileKey: src.key,
        aKey: keyOf(ax, az),
        bKey: keyOf(bx, bz),
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        len,
        kind: kindRaw,
        name: obj && obj.name ? obj.name : null,
        mx,
        mz,
      });
    }
  }
  if (!raw.length) return { lines: [], rawSegments: 0 };

  const inc = new Map<string, number[]>();
  for (const r of raw) {
    let a = inc.get(r.aKey);
    if (!a) {
      a = [];
      inc.set(r.aKey, a);
    }
    a.push(r.uid);
    let b = inc.get(r.bKey);
    if (!b) {
      b = [];
      inc.set(r.bKey, b);
    }
    b.push(r.uid);
  }

  const used = new Uint8Array(raw.length);
  const lines: RailLine[] = [];

  const extend = (startEdge: number, fromKey: string, reverseInitial: boolean): { pts: { x: number; y: number; z: number }[]; keys: string[]; segs: RawRailSeg[]; loop: boolean } => {
    // Идём по цепочке от startEdge в направлении ОТ узла fromKey
    const seg0 = raw[startEdge];
    const pts: { x: number; y: number; z: number }[] = [];
    const keys: string[] = [fromKey];
    const segs: RawRailSeg[] = [];
    let curEdge = startEdge;
    let curKey = fromKey;
    let guard = 0;
    let loop = false;
    while (guard++ < 100000) {
      if (used[curEdge]) break;
      const s = raw[curEdge];
      used[curEdge] = 1;
      segs.push(s);
      const atA = s.aKey === curKey;
      const px = atA ? s.ax : s.bx;
      const py = atA ? s.ay : s.by;
      const pz = atA ? s.az : s.bz;
      if (!pts.length) pts.push({ x: px, y: py, z: pz });
      const nx = atA ? s.bx : s.ax;
      const ny = atA ? s.by : s.ay;
      const nz = atA ? s.bz : s.az;
      const nextKey = atA ? s.bKey : s.aKey;
      pts.push({ x: nx, y: ny, z: nz });
      keys.push(nextKey);
      curKey = nextKey;
      const options = (inc.get(curKey) ?? []).filter((u) => !used[u] && raw[u].kind === s.kind);
      if (!options.length) {
        if (curKey === keys[0]) loop = true;
        break;
      }
      // Продолжение: при степени 2 — единственная; при ветвлении — самая прямая (макс. скалярное произведение)
      if (options.length === 1) {
        curEdge = options[0];
      } else {
        const inDirX = nx - px;
        const inDirZ = nz - pz;
        const inLen = Math.hypot(inDirX, inDirZ) || 1;
        let best = options[0];
        let bestDot = -Infinity;
        for (const o of options) {
          const cand = raw[o];
          const atA2 = cand.aKey === curKey;
          const ox = (atA2 ? cand.bx - cand.ax : cand.ax - cand.bx) || 0;
          const oz = (atA2 ? cand.bz - cand.az : cand.az - cand.bz) || 0;
          const ol = Math.hypot(ox, oz) || 1;
          const dot = (inDirX / inLen) * (ox / ol) + (inDirZ / inLen) * (oz / ol);
          if (dot > bestDot) {
            bestDot = dot;
            best = o;
          }
        }
        curEdge = best;
      }
    }
    void reverseInitial;
    return { pts, keys, segs, loop };
  };

  // Стартуем с концов (степень узла != 2), затем — оставшиеся кольца
  const startEdges: { edge: number; fromKey: string }[] = [];
  for (const r of raw) {
    if (used[r.uid]) continue;
    const da = (inc.get(r.aKey) ?? []).length;
    const db = (inc.get(r.bKey) ?? []).length;
    if (da !== 2) startEdges.push({ edge: r.uid, fromKey: r.aKey });
    else if (db !== 2) startEdges.push({ edge: r.uid, fromKey: r.bKey });
  }
  for (const r of raw) {
    if (used[r.uid]) continue;
    const da = (inc.get(r.aKey) ?? []).length;
    const db = (inc.get(r.bKey) ?? []).length;
    if (da !== 2 && db !== 2) {
      // Изолированный отрезок: тянем в обе стороны (сначала от a, потом остаток)
      startEdges.push({ edge: r.uid, fromKey: r.aKey });
    }
  }
  const processStart = (edge: number, fromKey: string) => {
    if (used[edge]) return;
    const s = raw[edge];
    // Тянем в обе стороны: от конца fromKey и от противоположного
    const forward = extend(edge, fromKey, false);
    const otherKey = fromKey === s.aKey ? s.bKey : s.aKey;
    // Продолжение в обратную сторону от другого конца первого отрезка (если там есть неиспользованные)
    let backward: { x: number; y: number; z: number }[] = [];
    const backOptions = (inc.get(otherKey) ?? []).filter((u) => !used[u] && raw[u].kind === s.kind);
    if (backOptions.length) {
      // Берём самый прямой вариант
      let best = backOptions[0];
      let bestDot = -Infinity;
      const fdx = forward.keys[1] ? 1 : 1;
      void fdx;
      const inX = s.bx - s.ax;
      const inZ = s.bz - s.az;
      for (const o of backOptions) {
        const cand = raw[o];
        const atA = cand.aKey === otherKey;
        const ox = atA ? cand.bx - cand.ax : cand.ax - cand.bx;
        const oz = atA ? cand.bz - cand.az : cand.az - cand.bz;
        const dot = (inX * ox + inZ * oz) / ((Math.hypot(inX, inZ) || 1) * (Math.hypot(ox, oz) || 1));
        if (dot > bestDot) {
          bestDot = dot;
          best = o;
        }
      }
      const back = extend(best, otherKey, true);
      backward = back.pts.slice(1).reverse(); // точки от второго конца обратно к началу
    }
    const pts = [...backward, ...forward.pts];
    if (pts.length < 2) return;
    // Длина и отбраковка коротких обрывков
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const cumArr: number[] = [];
    let total = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
      xs.push(pts[i].x);
      ys.push(pts[i].y);
      zs.push(pts[i].z);
      cumArr.push(total);
    }
    if (total < minLen) return;
    const segsAll = [...forward.segs];
    let mx = 0;
    let mz = 0;
    let minDist = Infinity;
    for (const p of pts) {
      mx += p.x;
      mz += p.z;
      const d = Math.hypot(p.x - opts.centerX, p.z - opts.centerZ);
      if (d < minDist) minDist = d;
    }
    mx /= pts.length;
    mz /= pts.length;
    const line: RailLine = {
      id: lines.length,
      kind: s.kind,
      name: s.name,
      tileKey: s.tileKey,
      x: new Float32Array(xs),
      y: new Float32Array(ys),
      z: new Float32Array(zs),
      cum: new Float32Array(cumArr),
      length: total,
      stops: [],
      distToCenter: minDist,
      loop: false,
      routeRefs: [],
    };
    line.stops = buildStopsForLine(line, s.kind, stopCandidates, s.tileKey);
    void segsAll;
    lines.push(line);
  };

  for (const se of startEdges) processStart(se.edge, se.fromKey);
  // Оставшиеся кольца
  for (const r of raw) {
    if (used[r.uid]) continue;
    processStart(r.uid, r.aKey);
  }

  // Сортируем линии по близости к центру, затем по длине
  lines.sort((a, b) => a.distToCenter - b.distToCenter || b.length - a.length);
  lines.forEach((l, i) => {
    l.id = i;
  });
  return { lines, rawSegments: raw.length };
}

/**
 * D6: сопоставление реальных трамвайных маршрутов OSM (номера/геометрия из OSM API)
 * с линиями, построенными по трамвайным путям OpenMapTiles. Линия получает номер маршрута,
 * если её контрольные точки в основном (≥40% и минимум 3 точки) лежат рядом с геометрией маршрута.
 */
export function assignTramRouteRefs(lines: RailLine[], routes: TramRouteGeometry[]): string[] {
  const refsAll = new Set<string>();
  if (!routes.length) return [];
  // Пространственная сетка точек каждого маршрута (ячейка 45 м)
  const CELL = 45;
  const gk = (x: number, z: number) => `${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`;
  const routeGrids = routes.map((r) => {
    const pts = r.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
    const grid = new Map<string, { x: number; z: number }[]>();
    for (const p of pts) {
      const k = gk(p.x, p.z);
      let arr = grid.get(k);
      if (!arr) {
        arr = [];
        grid.set(k, arr);
      }
      arr.push(p);
    }
    return { r, pts, grid };
  });
  const nearRoute = (grid: Map<string, { x: number; z: number }[]>, x: number, z: number, maxD: number): boolean => {
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    const maxD2 = maxD * maxD;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = grid.get(`${gx + dx}:${gz + dz}`);
        if (!arr) continue;
        for (const p of arr) {
          const ddx = p.x - x;
          const ddz = p.z - z;
          if (ddx * ddx + ddz * ddz <= maxD2) return true;
        }
      }
    }
    return false;
  };
  for (const line of lines) {
    if (line.kind !== 2) continue;
    const sampleCount = Math.max(6, Math.min(90, Math.floor(line.length / 22)));
    const samples: { x: number; z: number }[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const s = (line.length * (i + 0.5)) / sampleCount;
      const p = samplePointOnLine(line, s);
      samples.push({ x: p.x, z: p.z });
    }
    const refs: string[] = [];
    for (const rg of routeGrids) {
      if (!rg.pts.length) continue;
      let hit = 0;
      for (const sp of samples) if (nearRoute(rg.grid, sp.x, sp.z, 30)) hit++;
      const ratio = hit / samples.length;
      if ((hit >= 3 && ratio >= 0.35) || (line.length < 130 && hit >= 2 && ratio >= 0.5)) {
        refs.push(rg.r.ref);
        refsAll.add(rg.r.ref);
      }
    }
    refs.sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
    line.routeRefs = [...new Set(refs)];
  }
  return [...refsAll].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
}

function samplePointOnLine(line: RailLine, s: number): { x: number; y: number; z: number; tx: number; tz: number } {
  const { x, y, z, cum, length } = line;
  const n = x.length;
  const d = Math.max(0, Math.min(length, s));
  let i = 1;
  while (i < n - 1 && cum[i] < d) i++;
  const s0 = cum[i - 1];
  const s1 = cum[i];
  const f = s1 > s0 ? (d - s0) / (s1 - s0) : 0;
  const tx = x[i] - x[i - 1];
  const tz = z[i] - z[i - 1];
  const tl = Math.hypot(tx, tz) || 1;
  return {
    x: x[i - 1] + (x[i] - x[i - 1]) * f,
    y: y[i - 1] + (y[i] - y[i - 1]) * f,
    z: z[i - 1] + (z[i] - z[i - 1]) * f,
    tx: tx / tl,
    tz: tz / tl,
  };
}

export function sampleRailLine(line: RailLine, s: number): { x: number; y: number; z: number; tx: number; tz: number } {
  return samplePointOnLine(line, s);
}

/** Проекция точки на полилинию линии: расстояние, продольная координата s и касательная. */
export function projectOnRailLine(line: RailLine, px: number, pz: number): { distM: number; s: number; x: number; y: number; z: number; dirX: number; dirZ: number } {
  let best = Infinity;
  let bestS = 0;
  let bestX = 0;
  let bestY = 0;
  let bestZ = 0;
  let bestDx = 1;
  let bestDz = 0;
  for (let i = 1; i < line.x.length; i++) {
    const ax = line.x[i - 1];
    const ay = line.y[i - 1];
    const az = line.z[i - 1];
    const bx = line.x[i];
    const by = line.y[i];
    const bz = line.z[i];
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const d = Math.hypot(px - qx, pz - qz);
    if (d < best) {
      best = d;
      const l = Math.sqrt(l2);
      bestS = line.cum[i - 1] + l * t;
      bestX = qx;
      bestY = ay + (by - ay) * t;
      bestZ = qz;
      bestDx = dx / l;
      bestDz = dz / l;
    }
  }
  return { distM: best, s: bestS, x: bestX, y: bestY, z: bestZ, dirX: bestDx, dirZ: bestDz };
}

function buildStopsForLine(
  line: RailLine,
  kind: 1 | 2,
  stopCandidates: { kind: 'tram'; x: number; y: number; z: number; name: string | null }[],
  _tileKey: string,
): RailStop[] {
  const out: RailStop[] = [];
  if (kind === 2) {
    // Трамвай: реальные остановки (POI tram_stop) вдоль линии
    const cand: { s: number; dist: number; p: ReturnType<typeof projectOnRailLine>; name: string | null }[] = [];
    for (const st of stopCandidates) {
      const p = projectOnRailLine(line, st.x, st.z);
      if (p.distM <= 36) cand.push({ s: p.s, dist: p.distM, p, name: st.name });
    }
    cand.sort((a, b) => a.s - b.s);
    let lastS = -999;
    for (const c of cand) {
      if (c.s - lastS < 55) continue;
      const lo = c.p;
      lastS = c.s;
      out.push({
        s: c.s,
        x: lo.x,
        y: lo.y,
        z: lo.z,
        dirX: lo.dirX,
        dirZ: lo.dirZ,
        name: c.name && c.name.trim() ? c.name.trim() : `Остановка трамвая ${out.length + 1}`,
        simulated: false,
      });
    }
    // Если реальных остановок мало — симуляционные остановки с явной пометкой
    if (out.length < 2) {
      out.length = 0;
      const spacing = 520;
      const offset = Math.min(260, line.length * 0.25);
      let idx = 1;
      for (let s = offset; s < line.length - 80; s += spacing) {
        const p = samplePointOnLine(line, s);
        out.push({
          s,
          x: p.x,
          y: p.y,
          z: p.z,
          dirX: p.tx,
          dirZ: p.tz,
          name: `Симуляционная остановка трамвая ${idx++}`,
          simulated: true,
        });
      }
    }
    return out;
  }
  // Железная дорога: данные станций в OpenMapTiles отсутствуют — симуляционные платформы
  const spacing = 1500;
  const firstOffset = Math.min(650, line.length * 0.22);
  let idx = 1;
  for (let s = firstOffset; s < line.length - Math.min(160, line.length * 0.1); s += spacing) {
    const p = samplePointOnLine(line, s);
    out.push({
      s,
      x: p.x,
      y: p.y,
      z: p.z,
      dirX: p.tx,
      dirZ: p.tz,
      name: `Симуляционная платформа ${idx++}`,
      simulated: true,
    });
  }
  return out;
}
