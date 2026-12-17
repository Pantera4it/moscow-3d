import {
  Cartesian3,
  Color,
  CustomDataSource,
  DistanceDisplayCondition,
  HeightReference,
  HorizontalOrigin,
  LabelStyle,
  PolygonHierarchy,
  VerticalOrigin,
  type Viewer,
} from 'cesium';
import type { DistrictsFile } from '../world/types';

/**
 * Границы районов Москвы (OpenStreetMap admin_level=8) как геопривязанный слой Cesium:
 * полупрозрачные полигоны, контуры и подписи. Данные — из public/data/districts.json.
 */
export class DistrictsLayer {
  readonly dataSource: CustomDataSource;
  readonly districtCount: number;
  private readonly highlightSource: CustomDataSource;
  private selectedDistrictName: string | null = null;

  constructor(
    private readonly viewer: Viewer,
    private readonly data: DistrictsFile,
  ) {
    this.dataSource = new CustomDataSource('districts');
    this.dataSource.show = true;
    void viewer.dataSources.add(this.dataSource);
    this.highlightSource = new CustomDataSource('district-highlight');
    this.highlightSource.show = true;
    void viewer.dataSources.add(this.highlightSource);

    const fill = Color.fromCssColorString('#38bdf8').withAlpha(0.05);
    const outline = Color.fromCssColorString('#67d3ff').withAlpha(0.5);
    const labelColor = Color.fromCssColorString('#d9efff');
    const labelOutline = Color.fromCssColorString('#04101c');

    let count = 0;
    for (const d of data.districts) {
      for (const ring of d.r) {
        if (ring.length < 3) continue;
        const flat: number[] = [];
        for (const [lon, lat] of ring) flat.push(lon, lat);
        const positions = Cartesian3.fromDegreesArray(flat);
        this.dataSource.entities.add({
          name: `Граница: ${d.n}`,
          polygon: {
            hierarchy: new PolygonHierarchy(positions),
            height: 0,
            material: fill,
            outline: false,
            arcType: undefined,
          },
        });
      }
      // Внешний контур — отдельной линией, чтобы граница читалась поверх застройки
      const outer = d.r[0];
      if (outer && outer.length >= 3) {
        const flat: number[] = [];
        for (const [lon, lat] of outer) flat.push(lon, lat);
        this.dataSource.entities.add({
          name: `Контур: ${d.n}`,
          polyline: {
            positions: Cartesian3.fromDegreesArray(flat),
            width: 1.6,
            material: outline,
            clampToGround: true,
            arcType: undefined,
          },
        });
      }
      this.dataSource.entities.add({
        name: d.n,
        position: Cartesian3.fromDegrees(d.c[1], d.c[0], 0),
        label: {
          text: d.n,
          font: '600 12px "Segoe UI", "Inter", system-ui, sans-serif',
          fillColor: labelColor,
          outlineColor: labelOutline,
          outlineWidth: 3,
          style: LabelStyle.FILL_AND_OUTLINE,
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.CENTER,
          heightReference: HeightReference.CLAMP_TO_GROUND,
          distanceDisplayCondition: new DistanceDisplayCondition(150, 9500),
          disableDepthTestDistance: 12000,
          showBackground: false,
        },
      });
      count++;
    }
    this.districtCount = count;
  }

  setVisible(visible: boolean): void {
    this.dataSource.show = visible;
  }

  /**
   * D5: подсветка выбранного района по его реальным границам OSM (admin_level=8):
   * полупрозрачная заливка внешнего кольца и яркий контур всех колец поверх застройки.
   */
  setSelectedDistrict(name: string | null): void {
    if (name === this.selectedDistrictName) return;
    this.selectedDistrictName = name;
    this.highlightSource.entities.removeAll();
    if (!name) return;
    const d = this.data.districts.find((x) => x.n === name);
    if (!d) return;
    const fill = Color.fromCssColorString('#38bdf8').withAlpha(0.16);
    const outline = Color.fromCssColorString('#9be9ff').withAlpha(0.98);
    const outer = d.r[0];
    if (outer && outer.length >= 3) {
      const flat: number[] = [];
      for (const [lon, lat] of outer) flat.push(lon, lat);
      this.highlightSource.entities.add({
        name: `Выбранный район: ${d.n}`,
        polygon: {
          hierarchy: new PolygonHierarchy(Cartesian3.fromDegreesArray(flat)),
          height: 0,
          material: fill,
          outline: false,
        },
      });
    }
    for (const ring of d.r) {
      if (ring.length < 3) continue;
      const flat: number[] = [];
      for (const [lon, lat] of ring) flat.push(lon, lat);
      this.highlightSource.entities.add({
        name: `Контур выбранного района: ${d.n}`,
        polyline: {
          positions: Cartesian3.fromDegreesArray(flat),
          width: 3.4,
          material: outline,
          clampToGround: true,
        },
      });
    }
    this.viewer.scene.requestRender();
  }

  dispose(): void {
    this.dataSource.entities.removeAll();
    this.highlightSource.entities.removeAll();
  }
}
