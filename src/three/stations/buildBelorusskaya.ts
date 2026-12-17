/**
 * D7.2 — станция «Белорусская» (Замоскворецкая линия, 1938). Приближённая визуальная модель:
 *  - колонный зал с массивными квадратными колоннами и плоским кессонным потолком;
 *  - стены с барельефными панно (процедурный орнамент), фризом и лепным карнизом;
 *  - золочёный пояс, тёмная вставка в граните платформы, ряды потолочных плафонов;
 *  - платформа, пути, скамейки, указатели, порталы в переход/вестибюль (лестница).
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы; барельефы
 * процедурные (не копии реальных панно). Тип «колонная» выбран как приближённый.
 */
import { DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, RepeatWrapping } from 'three';
import {
  buildSquareColumn,
  buildStationMaterials,
  box,
  makeCofferPanelTexture,
  makeReliefTexture,
  mesh,
} from './stationParts';
import {
  installBenches,
  installHallBase,
  installPlatformSigns,
  installSignPillar,
  installVestibuleNode,
  type StationMetrics,
} from './stationLayout';

export const BELORUSSKAYA_METRICS: StationMetrics = {
  halfLen: 56,
  hallHeight: 5.6,
  platformWidth: 8.4,
  platformEdge: 4.2,
  platformH: 1.1,
  trackBayHalf: 9.4,
};

export function buildBelorusskaya(): Group {
  const group = new Group();
  group.name = 'station-belorusskaya';
  const mats = buildStationMaterials();
  const m = BELORUSSKAYA_METRICS;

  // Палитра: белый мрамор/керамика, камень, бронза
  mats.wall = new MeshLambertMaterial({ color: 0xe3e1da, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xdcd8cf, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xeae6dc, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xb9a06a, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x8f8a80, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xc9c6bd, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x4a3b22, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#8f8a80', endStyle: 'portal' });
  installPlatformSigns(group, m, 'БЕЛОРУССКАЯ', { color: '#1f5a3a' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const width2 = 2 * m.trackBayHalf;

  // Наружные стены на всю высоту
  for (const side of [-1, 1]) {
    group.add(mesh(box(2 * half, m.hallHeight, 0.3, 0, m.hallHeight / 2, side * (m.trackBayHalf - 0.15)), mats.wall));
    // лепной карниз под потолком
    group.add(mesh(box(2 * half, 0.18, 0.14, 0, m.hallHeight - 0.32, side * (m.trackBayHalf - 0.33)), mats.trim));
    // синий фриз
    const friezeMat = mats.frieze ?? new MeshLambertMaterial({ color: 0x3f5f7a, side: DoubleSide });
    mats.frieze = friezeMat;
    group.add(mesh(box(2 * half, 0.2, 0.06, 0, 1.95, side * (m.trackBayHalf - 0.31)), friezeMat));
  }

  // Плоский потолок-плита и кессонная панель (одна плоскость с повторяющейся текстурой)
  group.add(mesh(box(2 * half, 0.2, width2, 0, m.hallHeight + 0.1, 0), mats.ceil));
  const cofferTex = makeCofferPanelTexture();
  if (cofferTex) {
    cofferTex.wrapS = RepeatWrapping;
    cofferTex.wrapT = RepeatWrapping;
    cofferTex.repeat.set(26, 4);
    const ceilMat = new MeshLambertMaterial({ map: cofferTex, side: DoubleSide });
    const ceilPlane = new Mesh(new PlaneGeometry(2 * half, width2), ceilMat);
    ceilPlane.rotation.x = Math.PI / 2;
    ceilPlane.position.set(0, m.hallHeight - 0.01, 0);
    group.add(ceilPlane);
  }

  // Квадратные колонны
  const colZ = m.platformEdge - 0.8; // 3.4
  const colH = m.hallHeight - m.platformH - 0.44;
  const colStep = 5.2;
  const colGeo = buildSquareColumn(1.05, colH);
  for (let x = -half + 5; x <= half - 5; x += colStep) {
    for (const side of [-1, 1]) {
      const col = new Mesh(colGeo, mats.column);
      col.position.set(x, m.platformH, side * colZ);
      group.add(col);
    }
  }

  // Поперечные и продольные балки потолка
  for (let x = -half + 5; x <= half - 5; x += colStep) {
    group.add(mesh(box(0.42, 0.34, width2, x, m.hallHeight - 0.17, 0), mats.column));
  }
  for (const side of [-1, 1]) {
    group.add(mesh(box(2 * half, 0.3, 0.5, 0, m.hallHeight - 0.15, side * colZ), mats.column));
  }

  // Барельефные панно на путевых стенах (повторяющаяся текстура)
  const reliefTex = makeReliefTexture(1);
  if (reliefTex) {
    reliefTex.wrapS = RepeatWrapping;
    reliefTex.wrapT = RepeatWrapping;
    reliefTex.repeat.set(12, 1);
    const reliefMat = new MeshLambertMaterial({ map: reliefTex, side: DoubleSide });
    const reliefGeo = new PlaneGeometry(2 * half, 1.7);
    for (const side of [-1, 1]) {
      const p = new Mesh(reliefGeo, reliefMat);
      p.rotation.y = side === 1 ? Math.PI : 0;
      p.position.set(0, 3.15, side * (m.trackBayHalf - 0.32));
      group.add(p);
    }
  }

  // Оформление платформы: светлые акцентные полосы и тёмная центральная вставка
  const inlayLight = new MeshLambertMaterial({ color: 0xdcd6c8, side: DoubleSide });
  const inlayDark = new MeshLambertMaterial({ color: 0x55514a, side: DoubleSide });
  for (const side of [-1, 1]) {
    group.add(mesh(box(2 * half, 0.04, 0.55, 0, m.platformH + 0.02, side * (m.platformEdge - 0.95)), inlayLight));
  }
  group.add(mesh(box(2 * half, 0.04, 0.9, 0, m.platformH + 0.02, 0), inlayDark));

  // Ряды потолочных плафонов
  const lampGeo = new PlaneGeometry(2.6, 0.8);
  for (let x = -half + 7; x <= half - 7; x += 8) {
    for (const z of [-6.8, 0, 6.8]) {
      const lamp = new Mesh(lampGeo, mats.lamp);
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(x, m.hallHeight - 0.03, z);
      group.add(lamp);
    }
  }

  // Торцевые порталы: вестибюль с лестницей и переход
  installVestibuleNode(group, mats, m, 1, {
    label: 'ВЫХОД В ГОРОД',
    mode: 'stairs',
    signColor: '#1f5a3a',
  });
  installVestibuleNode(group, mats, m, -1, {
    label: 'ПЕРЕХОД',
    mode: 'passage',
    signColor: '#0b2030',
  });

  installSignPillar(group, mats, 'БЕЛОРУССКАЯ', -half + 10, 0, 3.2);

  return group;
}
