/**
 * D4: слой отображения построенного маршрута (лента поверх дорог + маркеры старта/финиша).
 * Координаты — якорная ENU; лента строится по точкам lat/lon результата маршрутизации.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
} from 'three';
import type { OverlayLayer } from '../ThreeOverlay';
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import type { RouteResultView } from '../../city/living/routing';

export class RouteLayer implements OverlayLayer {
  readonly root = new Group();
  private mesh: Mesh | null = null;
  private startMarker: Mesh | null = null;
  private endMarker: Mesh | null = null;
  private hasRoute = false;

  constructor() {
    this.root.name = 'route-layer';
    this.root.renderOrder = 20;
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  hasActiveRoute(): boolean {
    return this.hasRoute;
  }

  clear(): void {
    this.hasRoute = false;
    if (this.mesh) {
      this.mesh.geometry.dispose();
      (this.mesh.material as MeshBasicMaterial).dispose();
      this.mesh.removeFromParent();
      this.mesh = null;
    }
    for (const m of [this.startMarker, this.endMarker]) {
      if (!m) continue;
      m.removeFromParent();
      m.geometry.dispose();
      (m.material as MeshBasicMaterial).dispose();
    }
    this.startMarker = null;
    this.endMarker = null;
  }

  setRoute(result: RouteResultView | null): void {
    this.clear();
    if (!result || !result.ok || result.path.length < 2) return;
    const pts: { x: number; y: number; z: number }[] = [];
    for (const p of result.path) {
      const local = geodeticToThreeLocal(p.lat, p.lon, 0, GEO_ANCHOR);
      pts.push({ x: local.x, y: local.y + 2.6, z: local.z });
    }
    const halfW = 7.5;
    const positions: number[] = [];
    const indices: number[] = [];
    // строим плоскую ленту по сегментам (с разрывами на очень длинных прямых не проблема)
    const addSegment = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) return;
      const nx = (-dz / len) * halfW;
      const nz = (dx / len) * halfW;
      const base = positions.length / 3;
      positions.push(
        a.x + nx, a.y, a.z + nz,
        a.x - nx, a.y, a.z - nz,
        b.x + nx, b.y, b.z + nz,
        b.x - nx, b.y, b.z - nz,
      );
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };
    for (let i = 1; i < pts.length; i++) addSegment(pts[i - 1], pts[i]);
    if (!positions.length) return;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new MeshBasicMaterial({
      color: new Color(result.color),
      transparent: true,
      opacity: 0.82,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new Mesh(geo, mat);
    mesh.name = 'route-ribbon';
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    this.root.add(mesh);
    this.mesh = mesh;

    // маркеры старта (зелёный) и финиша (красный)
    const marker = (p: { x: number; y: number; z: number }, color: number): Mesh => {
      const g = new CylinderGeometry(9, 9, 1.0, 18);
      const mm = new MeshBasicMaterial({ color, toneMapped: false, depthTest: false });
      const m = new Mesh(g, mm);
      m.position.set(p.x, p.y + 1.2, p.z);
      m.renderOrder = 21;
      m.frustumCulled = false;
      this.root.add(m);
      return m;
    };
    this.startMarker = marker(pts[0], 0x4fe07a);
    this.endMarker = marker(pts[pts.length - 1], 0xff5a4f);
    this.hasRoute = true;
  }

  dispose(): void {
    this.clear();
    this.root.clear();
  }

  getRootObject(): Object3D {
    return this.root;
  }
}
