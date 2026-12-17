import {
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  TorusGeometry,
  type BufferGeometry,
  type Material,
} from 'three';
import type { OverlayLayer } from '../ThreeOverlay';
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';

interface ProbeSpec {
  name: string;
  lat: number;
  lon: number;
  height: number;
  color: number;
}

const PROBES: ProbeSpec[] = [
  { name: 'Кремль', lat: 55.7518, lon: 37.6176, height: 320, color: 0x59e3ff },
  { name: 'ВДНХ', lat: 55.8264, lon: 37.6324, height: 300, color: 0x8ef5c2 },
  { name: 'МГУ', lat: 55.7033, lon: 37.5306, height: 300, color: 0xffd27a },
];

/**
 * Технические маяки синхронизации Cesium ↔ Three (НЕ объекты города).
 * Служат визуальной проверкой привязки: вертикальные лучи и кольца в реальных
 * координатах Кремля, ВДНХ и МГУ. Включаются только в разделе «Диагностика».
 */
export class SyncProbesLayer implements OverlayLayer {
  readonly root = new Group();
  private geometries: BufferGeometry[] = [];
  private materials: Material[] = [];

  constructor() {
    this.root.name = 'sync-probes';
    const anchor = GEO_ANCHOR;
    const beamGeo = new CylinderGeometry(2.5, 5.5, 1, 8, 1, true);
    const capGeo = new OctahedronGeometry(16, 0);
    const ringGeo = new TorusGeometry(46, 5, 6, 40);
    this.geometries.push(beamGeo, capGeo, ringGeo);

    for (const probe of PROBES) {
      const mat = new MeshBasicMaterial({ color: probe.color, transparent: true, opacity: 0.9, toneMapped: false });
      this.materials.push(mat);
      const base = geodeticToThreeLocal(probe.lat, probe.lon, 0, anchor);
      const top = geodeticToThreeLocal(probe.lat, probe.lon, probe.height, anchor);

      const beam = new Mesh(beamGeo, mat);
      beam.position.set(base.x, base.y + probe.height / 2, base.z);
      beam.scale.set(1, probe.height, 1);
      beam.name = `sync-beam-${probe.name}`;
      this.root.add(beam);

      const cap = new Mesh(capGeo, mat);
      cap.position.set(top.x, top.y, top.z);
      this.root.add(cap);

      const ring = new Mesh(ringGeo, mat);
      ring.position.set(base.x, base.y + 12, base.z);
      ring.rotation.x = Math.PI / 2;
      this.root.add(ring);
    }
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries = [];
    this.materials = [];
  }
}
