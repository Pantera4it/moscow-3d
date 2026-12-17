/**
 * D7.1 — общие строительные элементы для эталонных станций метро (Three.js).
 *
 * Модуль без данных/логики симуляции: только процедурная геометрия и материалы.
 * Локальная СК станции: +X — вдоль платформы (по ходу пути), +Y — вверх, +Z — поперёк.
 * Все размеры — метры. Элементы визуально убедительны, но НЕ претендуют на точную
 * реконструкцию (архитектура станций аппроксимирована по общеизвестной типологии).
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  type Material,
  type MeshLambertMaterialParameters,
} from 'three';

export interface StationMaterials {
  floor: Material;
  wall: Material;
  ceil: Material;
  column: Material;
  trim: Material;
  lamp: Material;
  sign: Material;
  [key: string]: Material;
}

function lambert(color: number, params: MeshLambertMaterialParameters = {}): MeshLambertMaterial {
  return new MeshLambertMaterial({ color, side: DoubleSide, ...params });
}

/** Базовый набор материалов эталонной станции (светлая отделка, как в реальном метро). */
export function buildStationMaterials(): StationMaterials {
  return {
    floor: lambert(0x9a948a, { emissive: new Color(0x000000) }),
    wall: lambert(0xb7b3ab),
    ceil: lambert(0xd8d5cd),
    column: lambert(0xe9e7e1),
    trim: lambert(0x8c877e),
    lamp: new MeshBasicMaterial({ color: 0xfff7e0, toneMapped: false }),
    sign: new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    // D7.1 дополнения (общие для всех станций)
    floorDark: lambert(0x4a4742),
    platform: lambert(0xbdb8ad),
    platformEdge: lambert(0x8c8478),
    rail: lambert(0x3c3f44),
    bench: lambert(0x6a4a2c),
    benchBack: lambert(0x4a5a68),
    chandelier: lambert(0x2a2418),
    escalator: lambert(0x6e6a63),
    tunnel: lambert(0x15171a),
  };
}

function mergeGeometries(parts: BufferGeometry[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (const g of parts) {
    const src = g.index ? g.toNonIndexed() : g.clone();
    const pos = src.getAttribute('position');
    const nrm = src.getAttribute('normal');
    const uv = src.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nrm ? nrm.getX(i) : 0, nrm ? nrm.getY(i) : 1, nrm ? nrm.getZ(i) : 0);
      if (uv) uvs.push(uv.getX(i), uv.getY(i));
      else uvs.push(0, 0);
    }
    src.dispose();
    g.dispose();
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geo.computeBoundingSphere();
  return geo;
}

export function box(w: number, h: number, d: number, cx: number, cy: number, cz: number): BufferGeometry {
  const g = new BoxGeometry(w, h, d);
  g.translate(cx, cy, cz);
  return g;
}

export function mesh(geo: BufferGeometry, mat: Material, name = ''): Mesh {
  const m = new Mesh(geo, mat);
  if (name) m.name = name;
  return m;
}

/** Колонна: база + ствол + капитель, одна BufferGeometry + одна трансляция на место. */
export function buildColumn(radius: number, height: number, flutes = 0): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(new CylinderGeometry(radius, radius * 1.08, height, 16, 1, false).translate(0, height / 2, 0));
  parts.push(new BoxGeometry(radius * 2.4, 0.12, radius * 2.4).translate(0, 0.08, 0));
  parts.push(new BoxGeometry(radius * 2.1, 0.22, radius * 2.1).translate(0, height + 0.11, 0));
  void flutes;
  return mergeGeometries(parts);
}

/** D7.2 — прямоугольная рама (бронзовая оправа витража/панно), одна BufferGeometry. */
export function buildVitrageFrame(width: number, height: number, bar = 0.16, depth = 0.22): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(box(width + bar * 2, bar, depth, 0, height / 2 + bar / 2, 0));
  parts.push(box(width + bar * 2, bar, depth, 0, -height / 2 - bar / 2, 0));
  parts.push(box(bar, height, depth, -width / 2 - bar / 2, 0, 0));
  parts.push(box(bar, height, depth, width / 2 + bar / 2, 0, 0));
  return mergeGeometries(parts);
}

/** D7.2 — квадратная колонна (ствол-параллелепипед + база + капитель) для «Белорусской». */
export function buildSquareColumn(size: number, height: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const s = size;
  parts.push(new BoxGeometry(s, height, s).translate(0, height / 2, 0));
  parts.push(new BoxGeometry(s * 1.32, Math.min(0.35, height * 0.08), s * 1.32).translate(0, Math.min(0.35, height * 0.08) / 2, 0));
  parts.push(new BoxGeometry(s * 1.26, 0.28, s * 1.26).translate(0, height + 0.14, 0));
  parts.push(new BoxGeometry(s * 1.5, 0.16, s * 1.5).translate(0, height + 0.36, 0));
  return mergeGeometries(parts);
}

/** Массивная пилон: прямоугольная опора с низами/декором. */
export function buildPylon(w: number, d: number, h: number, plinth = 0.6): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(box(w, h - plinth, d, 0, (h - plinth) / 2 + plinth, 0));
  parts.push(box(w + 0.5, plinth, d + 0.5, 0, plinth / 2, 0));
  parts.push(box(w + 0.35, 0.25, d + 0.35, 0, h - 0.12, 0));
  return mergeGeometries(parts);
}

/**
 * Полукруглая арка над проёмом (lintel): поверхность полуцилиндра в плоскости X–Y
 * (пролёт от -radius до +radius по X, коронка +radius по Y), глубина вдоль Z.
 * Размещать центром на уровне пят (пятовая линия — y=0).
 */
export function buildArchHead(radius: number, depth: number, thickness: number): BufferGeometry {
  const seg = 18;
  const r = radius + thickness * 0.5;
  const halfD = depth / 2;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let iz = 0; iz < 2; iz++) {
    const z = iz === 0 ? -halfD : halfD;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI; // 0..π: от +x к -x через коронку +y
      positions.push(r * Math.cos(a), r * Math.sin(a), z);
    }
  }
  const cols = seg + 1;
  for (let i = 0; i < seg; i++) {
    const a = i;
    const b = i + 1;
    const c = cols + i;
    const d = cols + i + 1;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Бочкообразный свод вдоль X: арка в плоскости Z–Y, вытянутая по X.
 * @param span Полная ширина по Z (от -span/2 до +span/2), м.
 * @param rise Высота подъёма арки от пят до замка (коронки), м.
 * @param length Длина свода вдоль X, м.
 * @param segments Сегментов дуги (например 16).
 * @param invert true — арка вниз (для декора на потолке). По умолчанию коронка сверху (+Y).
 * Свод идёт от y=0 (пяты) до y=rise (коронка) — размещать по базовой высоте пят.
 */
export function buildVaultSurface(span: number, rise: number, length: number, segments = 16, invert = false): BufferGeometry {
  const halfSpan = span / 2;
  const halfLen = length / 2;
  const positions: number[] = [];
  const indices: number[] = [];
  const cols = segments + 1;
  for (let ix = 0; ix <= 1; ix++) {
    const x = ix === 0 ? -halfLen : halfLen;
    for (let s = 0; s <= segments; s++) {
      const a = (s / segments) * Math.PI;
      const z = halfSpan * Math.cos(a);
      const y = rise * Math.sin(a);
      positions.push(x, y, z);
    }
  }
  const rowLen = cols;
  for (let s = 0; s < segments; s++) {
    const a = s;
    const b = s + 1;
    const c = rowLen + s;
    const d = rowLen + s + 1;
    // invert переворачивает только порядок обхода (нормали), но НЕ форму свода:
    // свод всегда выгнут вверх (коронка +Y), от пят y=0.
    if (invert) indices.push(a, c, b, b, c, d);
    else indices.push(a, b, c, b, d, c);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Платформа и пути
// ---------------------------------------------------------------------------

export interface TrackDef {
  railY: number;
  railGauge: number;
  sleeperInterval: number;
  dark: string;
}

export function buildRail(trackLen: number, def: TrackDef): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const half = trackLen / 2;
  for (const zs of [-def.railGauge / 2, def.railGauge / 2]) {
    parts.push(box(0.12, 0.16, trackLen, 0, def.railY, zs));
  }
  const nSleepers = Math.floor(trackLen / def.sleeperInterval);
  for (let i = 0; i <= nSleepers; i++) {
    const x = -half + i * def.sleeperInterval;
    parts.push(box(def.sleeperInterval, 0.08, def.railGauge + 0.5, x, def.railY - 0.1, 0));
  }
  return mergeGeometries(parts);
}

/** Платформа с плиточным рисунком (по ширине несколько полос). */
export function buildPlatform(length: number, width: number, height = 1.1, edgeColor = 0x8c8a83): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(box(length, height, width, 0, height / 2, 0));
  // окантовка безопасной зоны по краям
  const edgeTh = 0.22;
  parts.push(box(length, edgeTh, 0.35, 0, height, width / 2 - 0.175));
  parts.push(box(length, edgeTh, 0.35, 0, height, -width / 2 + 0.175));
  void edgeColor;
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------------------
// Освещение и подписи
// ---------------------------------------------------------------------------

/** Простой плафон освещения (самосветящийся материал + геометрия). */
export function buildLampFixture(w: number, d: number, h: number): BufferGeometry {
  return mergeGeometries([box(w, h, d, 0, h / 2, 0), box(w * 0.6, h * 1.8, d * 0.6, 0, h + 0.4, 0)]);
}

/** Люстра: стержень и каркас (тёмный металл). */
export function buildChandelierFixture(radius: number, height: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(new CylinderGeometry(0.06, 0.06, height, 8).translate(0, -height / 2, 0));
  parts.push(new CylinderGeometry(radius, radius, 0.08, 12).translate(0, -height, 0));
  return mergeGeometries(parts);
}

/** Плафоны-лампы люстры (яркие, отдельный материал). */
export function buildChandelierBulbs(radius: number, height: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const sph = new SphereGeometry(0.09, 8, 6);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const x = Math.cos(a) * radius;
    const z = Math.sin(a) * radius;
    parts.push(sph.clone().translate(x, -height, z));
  }
  sph.dispose();
  return mergeGeometries(parts);
}

/** Люстра целиком (одна геометрия; используется, когда материал общий). */
export function buildChandelier(radius: number, height: number): BufferGeometry {
  return mergeGeometries([buildChandelierFixture(radius, height), buildChandelierBulbs(radius, height)]);
}

/** Текстура таблички с названием станции (CanvasTexture). */
export function makeSignTexture(text: string, bg: string, fg = '#ffffff', width = 512, height = 96): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = fg;
    ctx.font = `bold ${Math.floor(height * 0.58)}px Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width / 2, height / 2 + 4);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Текстура пола (плитка) с указанным цветом швов. */
export function makeFloorTexture(base: string, joint: string, size = 128, px = 32): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = joint;
    ctx.lineWidth = Math.max(1, size / px);
    const n = px;
    for (let i = 0; i <= n; i++) {
      const p = (i / n) * size;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// ---------------------------------------------------------------------------
// D7.2 — декоративные текстуры новых станций (витраж, мозаика, барельеф, кессон)
// ---------------------------------------------------------------------------

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

/**
 * Витраж «Новослободской»: тёмная бронзовая рама, цветные стёкла с орнаментом
 * (центральный медальон-розетка + лепестки + угловые вставки). Яркая (самосветящаяся).
 */
export function makeStainedGlassTexture(seed = 1): CanvasTexture | null {
  const made = makeCanvas(160, 256);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  const H = canvas.height;
  // фон-рама
  ctx.fillStyle = '#2b2113';
  ctx.fillRect(0, 0, W, H);
  // рамка-золото
  ctx.strokeStyle = '#b8934a';
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, W - 12, H - 12);
  // поле витража
  const pad = 16;
  const fw = W - pad * 2;
  const fh = H - pad * 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad, pad, fw, fh);
  ctx.clip();
  const pal = ['#2f7fc4', '#d9a52c', '#c23a2c', '#3f9a5a', '#e8d9a8', '#7a4fb0', '#2b5f9e', '#e07a2a'];
  // фоновая сетка стёкол
  const cols = 5;
  const rows = 7;
  const cw = fw / cols;
  const chh = fh / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const n = Math.sin(c * 2.3 + r * 1.7 + seed * 0.7) * 0.5 + 0.5;
      ctx.fillStyle = pal[Math.floor(n * pal.length) % pal.length];
      ctx.fillRect(pad + c * cw, pad + r * chh, cw + 0.5, chh + 0.5);
      // свинцовые швы
      ctx.strokeStyle = 'rgba(20,14,8,0.75)';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad + c * cw, pad + r * chh, cw, chh);
    }
  }
  // центральный медальон-розетка
  const cx = W / 2;
  const cy = H / 2;
  const rad = Math.min(W, H) * 0.32;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + seed * 0.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad, a, a + Math.PI / 12);
    ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? '#f0d27a' : '#d45a3c';
    ctx.fill();
    ctx.strokeStyle = '#1c140b';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.42, 0, Math.PI * 2);
  ctx.fillStyle = '#2f7fc4';
  ctx.fill();
  ctx.strokeStyle = '#f0d27a';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.18, 0, Math.PI * 2);
  ctx.fillStyle = '#fff2c0';
  ctx.fill();
  // вертикальная ось-ромб
  for (const dy of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * rad * 1.15);
    ctx.lineTo(cx + rad * 0.28, cy + dy * rad * 1.6);
    ctx.lineTo(cx, cy + dy * rad * 2.0);
    ctx.lineTo(cx - rad * 0.28, cy + dy * rad * 1.6);
    ctx.closePath();
    ctx.fillStyle = '#3f9a5a';
    ctx.fill();
    ctx.strokeStyle = '#1c140b';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
  // верхняя арочная часть (если текстура вытянута — оставим как есть, арка геометрическая)
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Мозаичное панно «Киевской»: золотистые мозаики на синем фоне, орнамент
 * «солнце с лучами», рамка из цветных кубиков.
 */
export function makeMosaicPanelTexture(seed = 1): CanvasTexture | null {
  const made = makeCanvas(288, 192);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = '#12233f';
  ctx.fillRect(0, 0, W, H);
  const pal = ['#e3c15a', '#c98a2c', '#7fb4e8', '#e8e0c8', '#c4472f', '#3f7f5a', '#4a6fa8', '#d8a23a'];
  const cell = 8;
  const cols = Math.floor(W / cell);
  const rows = Math.floor(H / cell);
  const cx = W / 2;
  const cy = H * 0.52;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = c * cell + cell / 2;
      const py = r * cell + cell / 2;
      const dx = px - cx;
      const dy = py - cy;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      let col: string;
      const border = c < 2 || r < 2 || c >= cols - 2 || r >= rows - 2;
      if (border) {
        col = (c + r) % 2 === 0 ? '#c98a2c' : '#7fb4e8';
      } else if (dist < 26) {
        col = dist < 10 ? '#fff2c0' : '#e3c15a';
      } else if (dist < 62) {
        const ray = Math.sin(ang * 9 + seed) > 0.2;
        col = ray ? '#e3c15a' : '#d8a23a';
      } else if (dist < 78) {
        col = '#2b4a7a';
      } else {
        const n = Math.sin(c * 1.3 + r * 0.9 + seed) * 0.5 + 0.5;
        col = pal[Math.floor(n * pal.length) % pal.length];
        if (Math.sin(ang * 6 + dist * 0.08 + seed) > 0.55) col = '#3f7f5a';
      }
      ctx.fillStyle = col;
      ctx.fillRect(c * cell, r * cell, cell - 1, cell - 1);
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Круглый мозаичный медальон (для стен/путевых стен). */
export function makeMosaicMedallionTexture(seed = 1): CanvasTexture | null {
  const made = makeCanvas(128, 128);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  ctx.fillStyle = '#101c30';
  ctx.fillRect(0, 0, W, W);
  const cx = W / 2;
  const cy = W / 2;
  const pal = ['#e3c15a', '#7fb4e8', '#c4472f', '#e8e0c8', '#3f7f5a', '#d8a23a'];
  const R = W * 0.46;
  const rings = 5;
  for (let ring = rings; ring >= 1; ring--) {
    const r = (ring / rings) * R;
    const n = 6 + ring * 4;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, a0, a1);
      ctx.closePath();
      const c = pal[(i + ring + seed) % pal.length];
      ctx.fillStyle = c;
      ctx.fill();
      ctx.strokeStyle = '#0e1626';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.18, 0, Math.PI * 2);
  ctx.fillStyle = '#fff2c0';
  ctx.fill();
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Барельефное панно (светлый камень/бронза): орнамент с имитацией рельефа. */
export function makeReliefTexture(seed = 1, base = '#cfc7b4', ink = '#8a7a55'): CanvasTexture | null {
  const made = makeCanvas(256, 128);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  // рамка
  ctx.strokeStyle = ink;
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, W - 12, H - 12);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, W - 24, H - 24);
  // орнамент: ромбы + окружности с тенью
  const cx = W / 2;
  const cy = H / 2;
  for (let i = -3; i <= 3; i++) {
    const x = cx + i * 30;
    ctx.save();
    ctx.translate(x, cy + (i % 2 === 0 ? 0 : 0));
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = 'rgba(120,100,60,0.35)';
    ctx.fillRect(-9, -9, 22, 22);
    ctx.fillStyle = base;
    ctx.fillRect(-12, -12, 22, 22);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.strokeRect(-12, -12, 22, 22);
    ctx.restore();
  }
  // лучи-полосы
  ctx.strokeStyle = 'rgba(120,100,60,0.4)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(20, 20 + i * 15);
    ctx.lineTo(W - 20, 20 + i * 15);
    ctx.stroke();
  }
  // центральный диск
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,250,235,0.8)';
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = 'rgba(110,90,50,0.35)';
  ctx.beginPath();
  ctx.arc(cx + 2, cy + 2, 10, 0, Math.PI * 2);
  ctx.fill();
  void seed;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Кессонная панель потолка «Белорусской» (геометрический орнамент в холодных тонах). */
export function makeCofferPanelTexture(): CanvasTexture | null {
  const made = makeCanvas(256, 256);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  ctx.fillStyle = '#e6e0d3';
  ctx.fillRect(0, 0, W, W);
  ctx.strokeStyle = '#9a8f7a';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, W - 20, W - 20);
  ctx.strokeStyle = '#c7bca3';
  ctx.lineWidth = 4;
  ctx.strokeRect(34, 34, W - 68, W - 68);
  // ромб в центре
  const cx = W / 2;
  const cy = W / 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 70);
  ctx.lineTo(cx + 70, cy);
  ctx.lineTo(cx, cy + 70);
  ctx.lineTo(cx - 70, cy);
  ctx.closePath();
  ctx.fillStyle = '#d9cfb6';
  ctx.fill();
  ctx.strokeStyle = '#b3a581';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - 40);
  ctx.lineTo(cx + 40, cy);
  ctx.lineTo(cx, cy + 40);
  ctx.lineTo(cx - 40, cy);
  ctx.closePath();
  ctx.fillStyle = '#b9c0b6';
  ctx.fill();
  // розетка
  ctx.beginPath();
  ctx.arc(cx, cy, 16, 0, Math.PI * 2);
  ctx.fillStyle = '#c9a44e';
  ctx.fill();
  // угловые кружки
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + sx * 92, cy + sy * 92, 14, 0, Math.PI * 2);
      ctx.fillStyle = '#c2b892';
      ctx.fill();
      ctx.strokeStyle = '#9a8f7a';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ---------------------------------------------------------------------------
// D7.3 — оптимизация повторов и декор новых станций
// ---------------------------------------------------------------------------

export interface InstancePlacement {
  x: number;
  y: number;
  z: number;
  rx?: number;
  ry?: number;
  rz?: number;
}

/** Инстансированный набор (медальоны/барельефы/ниши/рёбра) — один draw call вместо десятков. */
export function makeInstancedMesh(
  geometry: BufferGeometry,
  material: Material,
  items: InstancePlacement[],
  name = '',
): InstancedMesh {
  const im = new InstancedMesh(geometry, material, Math.max(1, items.length));
  const m = new Matrix4();
  const q = new Quaternion();
  const e = new Euler();
  const p = new Vector3();
  const s = new Vector3(1, 1, 1);
  items.forEach((it, i) => {
    e.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0);
    q.setFromEuler(e);
    p.set(it.x, it.y, it.z);
    m.compose(p, q, s);
    im.setMatrixAt(i, m);
  });
  im.count = items.length;
  im.instanceMatrix.needsUpdate = true;
  if (name) im.name = name;
  return im;
}

/** Мрамор с прожилками (CanvasTexture) — для красных/светлых пилонов. */
export function makeMarbleTexture(base: string, vein: string, seed = 1): CanvasTexture | null {
  const made = makeCanvas(256, 256);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, W);
  for (let k = 0; k < 8; k++) {
    const y0 = (k * 53 + seed * 37) % W;
    ctx.beginPath();
    ctx.moveTo(-10, y0);
    for (let x = 0; x <= W + 10; x += 14) {
      const y = y0 + Math.sin(x * 0.045 + k * 1.7 + seed) * 16 + Math.sin(x * 0.11 + k) * 6;
      ctx.lineTo(x, y);
    }
    ctx.strokeStyle = vein;
    ctx.globalAlpha = 0.28 + 0.28 * ((k % 3) / 2);
    ctx.lineWidth = 2 + (k % 3);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Мозаичное панно в своде «Проспекта Мира»: небо, солнце, золотое поле (сельхоз-тема). */
export function makeHarvestMosaicTexture(): CanvasTexture | null {
  const made = makeCanvas(256, 96);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = '#86b6e2';
  ctx.fillRect(0, 0, W, H);
  // солнце с лучами
  const sx = W / 2;
  const sy = H * 0.42;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.strokeStyle = i % 2 === 0 ? '#f3d16a' : '#e8b84a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(sx + Math.cos(a) * 12, sy + Math.sin(a) * 12);
    ctx.lineTo(sx + Math.cos(a) * 26, sy + Math.sin(a) * 26);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(sx, sy, 12, 0, Math.PI * 2);
  ctx.fillStyle = '#fae08a';
  ctx.fill();
  // золотое поле (колосья) в нижней части
  for (let yy = H * 0.6; yy < H; yy += 5) {
    for (let xx = 4; xx < W; xx += 6) {
      const n = Math.sin(xx * 0.4 + yy * 0.7);
      ctx.fillStyle = n > 0 ? '#e2b94a' : '#caa03a';
      ctx.fillRect(xx, yy, 4, 4);
    }
  }
  // зелёные всходы
  for (let i = 0; i < 40; i++) {
    const gx = (i * 37 + 13) % W;
    const gh = 8 + ((i * 7) % 10);
    ctx.fillStyle = i % 2 === 0 ? '#3f8a54' : '#2f6f44';
    ctx.fillRect(gx, H - gh, 3, gh);
  }
  // сетка смальты
  ctx.strokeStyle = 'rgba(20,30,50,0.18)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 8) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y < H; y += 8) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Венок-медальон «Проспекта Мира» (под CircleGeometry): лавр, колосья, солнце. */
export function makeWreathMedallionTexture(): CanvasTexture | null {
  const made = makeCanvas(128, 128);
  if (!made) return null;
  const { canvas, ctx } = made;
  const cx = 64;
  const cy = 64;
  ctx.fillStyle = '#eae4d4';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#c9a44e';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, 60, 0, Math.PI * 2);
  ctx.stroke();
  // лавровый венок
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const lx = cx + Math.cos(a) * 42;
    const ly = cy + Math.sin(a) * 42;
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = i % 2 === 0 ? '#3f8a54' : '#2f6f44';
    ctx.beginPath();
    ctx.ellipse(0, 0, 6, 2.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // центр: золотой колос-солнце
  ctx.beginPath();
  ctx.arc(cx, cy, 20, 0, Math.PI * 2);
  ctx.fillStyle = '#e3c15a';
  ctx.fill();
  ctx.strokeStyle = '#b8934a';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#8a6a2a';
  ctx.beginPath();
  ctx.arc(cx, cy, 6, 0, Math.PI * 2);
  ctx.fill();
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Майоликовое панно «Таганской» (под стрельчатую нишу): кобальт, золото, белый орнамент. */
export function makeMajolicaTexture(seed = 1): CanvasTexture | null {
  const made = makeCanvas(96, 160);
  if (!made) return null;
  const { canvas, ctx } = made;
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = '#1c3f86';
  ctx.fillRect(0, 0, W, H);
  // золотая рамка
  ctx.strokeStyle = '#d9b24a';
  ctx.lineWidth = 6;
  ctx.strokeRect(7, 7, W - 14, H - 14);
  ctx.strokeStyle = '#f0e2b0';
  ctx.lineWidth = 2;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  const cx = W / 2;
  // верхний золотой веер-сияние
  for (let i = 0; i < 12; i++) {
    const a = Math.PI + (i / 12) * Math.PI;
    ctx.strokeStyle = i % 2 === 0 ? '#e8c25a' : '#f0e2b0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, 52);
    ctx.lineTo(cx + Math.cos(a) * 34, 52 + Math.sin(a) * 34);
    ctx.stroke();
  }
  // центральный щит-звезда
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 26 : 11;
    const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
    const px = cx + Math.cos(a) * r;
    const py = 84 + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#f4ecd0';
  ctx.fill();
  ctx.strokeStyle = '#c9a44e';
  ctx.lineWidth = 3;
  ctx.stroke();
  // лавровые ветви по бокам
  for (const s of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      ctx.save();
      ctx.translate(cx + s * 26, 120 - i * 12);
      ctx.rotate(s * 0.7);
      ctx.fillStyle = i % 2 === 0 ? '#e8c25a' : '#d9b24a';
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  // нижний поясок-ромбы
  for (let i = 0; i < 5; i++) {
    ctx.save();
    ctx.translate(20 + i * 14, 144);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = i % 2 === 0 ? '#d9b24a' : '#f0e2b0';
    ctx.fillRect(-4, -4, 8, 8);
    ctx.restore();
  }
  void seed;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Заполненная стрельчатая фигура (для ниши с майоликовым панно), плоскость X–Y:
 * основание y=0 от -width/2 до +width/2, вершина (0, height). UV нормированы в [0,1].
 */
export function buildPointedArchGeometry(width: number, height: number): BufferGeometry {
  const w = width / 2;
  const R = (height * height + w * w) / (2 * w);
  const c = R - w;
  const apexLeft = Math.atan2(height, -c);
  const apexRight = Math.atan2(height, c);
  const shape = new Shape();
  const steps = 12;
  let first = true;
  for (let i = 0; i <= steps; i++) {
    const a = Math.PI - (Math.PI - apexLeft) * (i / steps);
    const x = c + R * Math.cos(a);
    const y = R * Math.sin(a);
    if (first) {
      shape.moveTo(x, y);
      first = false;
    } else shape.lineTo(x, y);
  }
  for (let i = 1; i <= steps; i++) {
    const a = apexRight * (1 - i / steps);
    const x = -c + R * Math.cos(a);
    const y = R * Math.sin(a);
    shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new ShapeGeometry(shape, 1);
  const pos = geo.getAttribute('position');
  const uvs: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uvs.push((x + w) / (2 * w), y / height);
  }
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geo.computeVertexNormals();
  return geo;
}