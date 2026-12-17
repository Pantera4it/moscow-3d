/**
 * D7.1 — общие компоненты зала станции: платформы, пути, тоннели, подписи, скамейки,
 * светильники, эскалаторные узлы и информационные плафоны.
 *
 * Локальная СК зала: +X — вдоль платформы/пути, +Y — вверх, +Z — поперёк.
 * Все функции кладут готовые меши в переданную группу.
 */
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, PointLight, type Material } from 'three';
import {
  box,
  buildChandelierBulbs,
  buildChandelierFixture,
  buildLampFixture,
  buildPlatform,
  buildRail,
  makeFloorTexture,
  makeSignTexture,
  mesh,
} from './stationParts';

export interface StationMetrics {
  /** Половина длины зала, м (X от -halfLen до +halfLen). */
  halfLen: number;
  /** Общая высота зала от пола до верха свода, м. */
  hallHeight: number;
  /** Ширина центральной платформы, м. */
  platformWidth: number;
  /** Половина ширины платформы (== platformWidth / 2). */
  platformEdge: number;
  /** Возвышение платформы над полом канала путей, м. */
  platformH: number;
  /** Половина общей ширины коробки зала (внешние стены), м. */
  trackBayHalf: number;
}

export type SignSide = 'both' | 'one' | 'none';

export interface HallBaseOptions {
  name?: string;
  floor?: string;
  /**
   * Тип торцов зала:
   *  - 'tunnel' (по умолчанию, D7.1) — сплошные тёмные тоннельные блоки;
   *  - 'portal' (D7.2) — торцы не строятся здесь: билдер добавляет портальные стены
   *    с проёмом и вестибюлем/переходом (см. installVestibuleNode).
   */
  endStyle?: 'tunnel' | 'portal';
}

/**
 * Подготовка общего основания станции: пол канала путей, пол платформы, платформа,
 * безопасные полосы, два пути, тоннельные торцы.
 */
export function installHallBase(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  opts: HallBaseOptions = {},
): void {
  const half = m.halfLen;
  const width = m.trackBayHalf * 2;

  // Пол канала путей по обе стороны от платформы
  for (const side of [-1, 1]) {
    const bedW = m.trackBayHalf - m.platformEdge;
    group.add(mesh(box(2 * half, 0.12, bedW, 0, 0.06, side * (m.platformEdge + bedW / 2)), mats.floorDark));
  }
  // Центральный пол платформы (плитка)
  if (opts.floor) {
    const tex = makeFloorTexture(opts.floor, '#7d776c', 256, 48);
    const mat = new MeshLambertMaterial({ map: tex ?? undefined });
    group.add(mesh(box(2 * half, 0.18, m.platformWidth, 0, 0.09, 0), mat));
  } else {
    group.add(mesh(box(2 * half, 0.18, m.platformWidth, 0, 0.09, 0), mats.floor));
  }
  // Платформа (возвышение)
  group.add(mesh(buildPlatform(2 * half, m.platformWidth, m.platformH), mats.platform));
  // Бортики безопасной зоны вдоль краёв платформы
  for (const side of [-1, 1]) {
    const ez = side * (m.platformEdge - 0.4);
    group.add(mesh(box(2 * half, 0.12, 0.18, 0, m.platformH + 0.06, ez), mats.platformEdge));
  }
  // Пути с двух сторон
  for (const side of [-1, 1]) {
    const trackZ = side * (m.platformEdge + 2.6);
    const rails = mesh(buildRail(2 * half, { railY: 0.16, railGauge: 1.52, sleeperInterval: 1.2, dark: '#222' }), mats.rail);
    rails.position.z = trackZ;
    group.add(rails);
  }
  // Тоннельные торцы (тёмные) — только в классическом варианте; при 'portal' их строит вестибюльный узел.
  if ((opts.endStyle ?? 'tunnel') === 'tunnel') {
    for (const end of [-1, 1]) {
      group.add(mesh(box(1.2, m.hallHeight, width, end * (half + 0.6), m.hallHeight / 2, 0), mats.tunnel));
    }
  }
  // Опечатка-совместимость: объёмная понятия, не используем name здесь
  void opts.name;
}

/** Путевые подписи с названием станции (на платформенных бортах). */
export function installPlatformSigns(
  group: Group,
  m: StationMetrics,
  name: string,
  opts: { color?: string; sides?: SignSide; step?: number } = {},
): void {
  const sides = opts.sides ?? 'both';
  if (sides === 'none') return;
  const tex = makeSignTexture(name, opts.color ?? '#7a0d0d', '#ffffff');
  if (!tex) return;
  const mat = new MeshBasicMaterial({ map: tex, toneMapped: false });
  const w = 9;
  const step = opts.step ?? 18;
  for (const side of sides === 'both' ? [-1, 1] as const : [1] as const) {
    for (let x = -m.halfLen + 12; x <= m.halfLen - 12; x += step) {
      const p = new Mesh(new PlaneGeometry(w, w / 5.4), mat);
      p.rotation.x = -Math.PI / 2;
      p.position.set(x, m.platformH + 0.02, side * (m.platformEdge - 0.55));
      group.add(p);
    }
  }
}

/** Ряд самосветящихся плафонов вдоль платформы. */
export function installLineLamps(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  rowsZ: number,
  step = 10,
): void {
  const geo = buildLampFixture(2.4, 0.5, 0.14);
  const lx = m.halfLen;
  for (let x = -lx + 6; x <= lx - 6; x += step) {
    for (const z of [rowsZ, -rowsZ]) {
      const gl = new Mesh(geo, mats.lamp);
      gl.name = 'station-lamp';
      gl.position.set(x, m.hallHeight - 0.5, z);
      group.add(gl);
    }
  }
}

/** Ряд люстр на цепочках (для торжественных залов). */
export function installChandelierRow(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  z: number,
  step = 12,
  heightDrop = 2.3,
): void {
  const radius = 0.8;
  const fixtureGeo = buildChandelierFixture(radius, heightDrop);
  const bulbGeo = buildChandelierBulbs(radius, heightDrop);
  const lx = m.halfLen;
  for (let x = -lx + 8; x <= lx - 8; x += step) {
    const fx = new Mesh(fixtureGeo, mats.chandelier ?? mats.lamp);
    fx.position.set(x, m.hallHeight - 0.4, z);
    group.add(fx);
    const bulbs = new Mesh(bulbGeo, mats.lamp);
    bulbs.position.set(x, m.hallHeight - 0.4, z);
    group.add(bulbs);
  }
}

/** Скамейки вдоль платформы. */
export function installBenches(group: Group, mats: Record<string, Material>, m: StationMetrics, step = 18): void {
  const lx = m.halfLen;
  for (const side of [-1, 1]) {
    const z = side * (m.platformEdge - 1.2);
    for (let x = -lx + 9; x <= lx - 9; x += step) {
      group.add(mesh(box(1.8, 0.45, 0.5, x, m.platformH + 0.22, z), mats.bench));
      group.add(mesh(box(1.8, 0.08, 0.5, x, m.platformH + 0.48, z), mats.benchBack));
    }
  }
}

/** Колонна-указатель с названием станции (у вестибюля). */
export function installSignPillar(
  group: Group,
  mats: Record<string, Material>,
  name: string,
  x: number,
  z: number,
  h = 3.1,
  color = '#7a0d0d',
): void {
  group.add(mesh(box(0.18, 0.9, 0.18, x, 0.5, z), mats.column));
  const tex = makeSignTexture(name, color, '#ffffff', 512, 96);
  if (tex) {
    const mat = new MeshBasicMaterial({ map: tex, toneMapped: false });
    for (const rot of [0, Math.PI]) {
      const p = new Mesh(new PlaneGeometry(2.3, 0.44), mat);
      p.rotation.y = rot;
      p.position.set(x, h, z);
      group.add(p);
    }
  }
}

/** Информационный щит «ВЫХОД В ГОРОД» на стене/борте. */
export function installExitBoard(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  side: 1 | -1,
  label = 'ВЫХОД В ГОРОД',
): void {
  const tex = makeSignTexture(label, '#0b2030', '#d7f0ff', 512, 96);
  if (!tex) return;
  const mat = new MeshBasicMaterial({ map: tex, toneMapped: false });
  const x = m.halfLen - 8;
  const h = Math.min(m.hallHeight - 0.6, 5.0);
  const p = new Mesh(new PlaneGeometry(3.2, 0.6), mat);
  p.rotation.y = side === 1 ? Math.PI : 0;
  p.rotation.x = -Math.PI / 2;
  p.position.set(x, h, side * (m.trackBayHalf - 0.7));
  group.add(p);
}

/** Эскалаторный/лестничный узел в торце зала (наклонный марш, три ленты). */
export function installEscalatorNode(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  end: 1 | -1,
  label = 'ЭСКАЛАТОР',
): void {
  const half = m.halfLen;
  const run = 8;
  const rise = 3.0;
  const x0 = end * (half + 1.6);
  const x1 = end * (half + 1.6 + run);
  const xm = (x0 + x1) / 2;
  const len = Math.hypot(run, rise);
  const pitch = Math.atan2(rise, run);
  const sign = end === 1 ? 1 : -1;

  for (const z of [-1.6, 0, 1.6]) {
    const stair = new Mesh(new BoxGeometry(len, 0.3, 1.1), mats.escalator);
    stair.position.set(xm, (len / 2) * Math.sin(pitch) + 0.15, z);
    stair.rotation.z = sign * pitch;
    group.add(stair);
    // поручень
    const rail = new Mesh(new BoxGeometry(len + 1.5, 0.1, 0.08), mats.column);
    rail.position.set(xm, (len / 2) * Math.sin(pitch) + 0.65 + 0.4, z + 0.68);
    rail.rotation.z = sign * pitch;
    group.add(rail);
  }
  // Боковое ограждение узла
  for (const z of [-2.4, 2.4]) {
    group.add(mesh(box(run, 1.1, 0.12, xm, 0.55, z), mats.platformEdge));
  }
  const tex = makeSignTexture(label, '#7a0d0d', '#ffffff', 256, 64);
  if (tex) {
    const mat = new MeshBasicMaterial({ map: tex, toneMapped: false });
    const p = new Mesh(new PlaneGeometry(3.4, 0.56), mat);
    p.rotation.z = sign * pitch;
    p.position.set(xm, (len / 2) * Math.sin(pitch) + 1.25, 0);
    group.add(p);
  }
}

// ---------------------------------------------------------------------------
// D7.2 — портальный торец + помещение вестибюля/перехода (лестница или эскалатор)
// ---------------------------------------------------------------------------

export interface VestibuleOptions {
  /** Надпись на портале: 'ПЕРЕХОД' | 'ВЫХОД В ГОРОД' | 'ЭСКАЛАТОР'. */
  label?: string;
  /** Тип узла: лестница, эскалатор или ровный переход. */
  mode?: 'stairs' | 'escalator' | 'passage';
  /** Ширина проёма портала, м. */
  portalW?: number;
  /** Высота проёма портала от пола, м. */
  portalH?: number;
  /** Длина помещения за порталом, м. */
  run?: number;
  /** Высота помещения, м. */
  roomHeight?: number;
  /** Цвет фона таблички. */
  signColor?: string;
  /** Пороговая высота пола помещения (по умолчанию platformH). */
  floorY?: number;
}

/**
 * D7.2 — торец зала с порталом и помещением за ним (для «перемещения между помещениями»):
 * строит стену-торец с проёмом, тёмные тоннельные устья путей, помещение вестибюля/перехода,
 * лестницу или эскалатор и самосветящийся выход; добавляет локальный свет помещения.
 * Заменяет `installHallBase`-торец при `endStyle: 'portal'`.
 */
export function installVestibuleNode(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  end: 1 | -1,
  opts: VestibuleOptions = {},
): void {
  const half = m.halfLen;
  const label = opts.label ?? 'ВЫХОД В ГОРОД';
  const mode = opts.mode ?? 'escalator';
  const portalW = opts.portalW ?? 4.4;
  const portalH = opts.portalH ?? Math.min(4.2, m.hallHeight - 1.0);
  const run = opts.run ?? 12;
  const roomHeight = opts.roomHeight ?? 4.4;
  const floorY = opts.floorY ?? m.platformH;
  const signColor = opts.signColor ?? '#7a0d0d';
  const xw = end * (half + 0.3); // центр торцевой стены (толщина 0.6)

  // --- Стена-торец с центральным проёмом ---
  const sideW = m.trackBayHalf - portalW / 2;
  for (const s of [-1, 1]) {
    const cz = s * (portalW / 2 + sideW / 2);
    group.add(mesh(box(0.6, m.hallHeight, sideW, xw, m.hallHeight / 2, cz), mats.wall));
  }
  const topH = m.hallHeight - portalH;
  if (topH > 0.05) {
    group.add(mesh(box(0.6, topH, portalW, xw, portalH + topH / 2, 0), mats.wall));
  }
  // Тёмные тоннельные устья над путями (на внутренней стороне торца)
  const trackZ = m.platformEdge + 2.6;
  for (const s of [-1, 1]) {
    group.add(mesh(box(0.12, 3.2, 3.2, xw - end * 0.34, 1.7, s * trackZ), mats.tunnel));
  }
  // Портал: обрамление и табличка
  group.add(mesh(box(0.72, 0.32, portalW + 0.5, xw - end * 0.33, portalH + 0.16, 0), mats.trim ?? mats.column));
  for (const s of [-1, 1]) {
    group.add(mesh(box(0.72, portalH, 0.34, xw - end * 0.33, portalH / 2, s * (portalW / 2 + 0.17)), mats.trim ?? mats.column));
  }
  const signW = Math.min(portalW, 3.9);
  const signTex = makeSignTexture(label, signColor, '#ffffff', 512, 96);
  if (signTex) {
    const signMat = new MeshBasicMaterial({ map: signTex, toneMapped: false });
    const p = new Mesh(new PlaneGeometry(signW, signW / 5.33), signMat);
    p.rotation.y = -end * (Math.PI / 2);
    p.position.set(xw - end * 0.71, Math.min(m.hallHeight - 0.5, portalH + 0.72), 0);
    group.add(p);
  }

  // --- Помещение за порталом ---
  const x0 = xw; // от центра торцевой стены (пол/стены перекрывают её проём без разрыва)
  const x1 = x0 + end * run;
  const xc = (x0 + x1) / 2;
  // пол
  group.add(mesh(box(run, 0.25, portalW + 0.6, xc, floorY - 0.125, 0), mats.platform));
  // боковые стены и потолок
  const wallBottom = floorY - 0.25;
  const wallH = roomHeight - wallBottom;
  const wallCy = (roomHeight + wallBottom) / 2;
  for (const s of [-1, 1]) {
    group.add(mesh(box(run, wallH, 0.3, xc, wallCy, s * (portalW / 2 + 0.15)), mats.wall));
  }
  group.add(mesh(box(run + 0.4, 0.22, portalW + 0.9, xc, roomHeight + 0.11, 0), mats.ceil));
  // дальняя стена
  group.add(mesh(box(0.3, wallH, portalW + 0.6, x1 + end * 0.15, wallCy, 0), mats.wall));
  // светящийся дверной проём в дальнем торце
  const doorMat = mats.lamp;
  const door = new Mesh(new PlaneGeometry(1.8, 2.5), doorMat);
  door.rotation.y = -end * (Math.PI / 2);
  door.position.set(x1 - end * 0.02, floorY + 1.35, 0);
  group.add(door);
  // потолочные плафоны помещения
  for (const f of [0.22, 0.6]) {
    const lamp = new Mesh(new PlaneGeometry(1.5, 0.5), mats.lamp);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(x0 + end * run * f, roomHeight - 0.02, 0);
    group.add(lamp);
  }

  // --- Лестница / эскалатор / ровный переход ---
  if (mode === 'stairs' || mode === 'escalator') {
    const xs = x0 + end * 1.4;
    const xe = x1 - end * 0.9;
    const len = Math.abs(xe - xs);
    const rise = 2.8;
    const angle = Math.atan2(rise, len);
    const xm = (xs + xe) / 2;
    if (mode === 'stairs') {
      const n = 10;
      const stepRun = len / n;
      const stepRise = rise / n;
      for (let i = 0; i < n; i++) {
        const h = stepRise * (i + 1);
        group.add(mesh(box(stepRun, h, portalW - 0.9, xs + end * (i + 0.5) * stepRun, floorY + h / 2, 0), mats.column));
      }
    } else {
      const slab = new Mesh(new BoxGeometry(len, 0.3, 2.4), mats.escalator ?? mats.column);
      slab.position.set(xm, floorY + rise / 2 + 0.15, 0);
      slab.rotation.z = end * angle;
      group.add(slab);
    }
    // поручни по бокам
    for (const s of [-1, 1]) {
      const rail = new Mesh(new BoxGeometry(len + 0.6, 0.1, 0.08), mats.column);
      rail.position.set(xm, floorY + rise / 2 + (mode === 'stairs' ? 1.1 : 0.95), s * (portalW / 2 - 0.55));
      rail.rotation.z = end * angle;
      group.add(rail);
    }
  }

  // Локальный свет помещения
  const pl = new PointLight(0xfff0d8, 1.1, 26, 1.6);
  pl.position.set(xc, roomHeight - 0.5, 0);
  group.add(pl);
}