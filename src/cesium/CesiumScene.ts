import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  Credit,
  Ellipsoid,
  EllipsoidTerrainProvider,
  HeadingPitchRange,
  OpenStreetMapImageryProvider,
  ScreenSpaceEventType,
  Viewer,
  Math as CesiumMath,
  type ImageryLayer,
} from 'cesium';
import {
  HOME_VIEW,
  OSM_IMAGERY_URL,
  OSM_MAX_LEVEL,
  QUALITY_PRESETS,
  type QualityKey,
} from '../app/config';
import { ATMOSPHERE, type AtmospherePreset, type TimeOfDay } from '../three/atmosphere';
import { computeEnvironmentEffects, type EnvironmentEffects } from '../three/weather';

export interface CameraPose {
  lat: number;
  lon: number;
  height: number;
  headingDeg: number;
  pitchDeg: number;
}

export interface FlyToOptions {
  lat: number;
  lon: number;
  altitude?: number;
  range: number;
  pitchDeg?: number;
  headingDeg?: number;
  duration?: number;
}

export interface CameraStatus {
  lat: number;
  lon: number;
  height: number;
  headingDeg: number;
  pitchDeg: number;
  fovDeg: number;
}

/**
 * Географическая основа на CesiumJS:
 *  - OSM-растровая подложка (без токена Cesium ion);
 *  - эллипсоидный terrain (без токена);
 *  - камера, полёт к объектам, качество рендера.
 *
 * OpenFreeMap MVT сюда НЕ подключается как растровая подложка: векторные тайлы
 * разбираются в 3D-слой Three.js (см. MIGRATION.md, этап D1).
 */
export class CesiumScene {
  readonly viewer: Viewer;
  readonly osmLayer: ImageryLayer;
  private destroyed = false;
  private imageryVisible = true;
  private underground = false;
  private currentTod: TimeOfDay = 'day';
  private currentPreset: AtmospherePreset = ATMOSPHERE.day;
  private currentEffects: EnvironmentEffects | null = computeEnvironmentEffects('clear', 'summer');

  constructor(container: HTMLElement, creditContainer: HTMLElement) {
    const credit = new Credit(
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
      true,
    );
    const osmProvider = new OpenStreetMapImageryProvider({
      url: OSM_IMAGERY_URL,
      maximumLevel: OSM_MAX_LEVEL,
      credit,
    });

    this.viewer = new Viewer(container, {
      baseLayer: false,
      terrainProvider: new EllipsoidTerrainProvider(),
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      navigationHelpButton: false,
      sceneModePicker: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      scene3DOnly: true,
      shouldAnimate: true,
      useDefaultRenderLoop: true,
      creditContainer,
      msaaSamples: 4,
      contextOptions: {
        webgl: {
          alpha: false,
          antialias: true,
          depth: true,
          stencil: false,
          preserveDrawingBuffer: false,
          powerPreference: 'high-performance',
          failIfMajorPerformanceCaveat: false,
        },
      },
    });

    const scene = this.viewer.scene;
    scene.backgroundColor = Color.fromCssColorString('#040911');
    scene.globe.baseColor = Color.fromCssColorString('#0b1622');
    scene.globe.showGroundAtmosphere = true;
    scene.globe.enableLighting = false;
    scene.globe.depthTestAgainstTerrain = false;
    scene.globe.tileCacheSize = 220;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    if (scene.sun) scene.sun.show = true;
    if (scene.moon) scene.moon.show = true;

    this.osmLayer = this.viewer.imageryLayers.addImageryProvider(osmProvider);
    this.osmLayer.brightness = 0.92;
    this.osmLayer.saturation = 0.88;
    this.osmLayer.gamma = 1.0;

    const controller = scene.screenSpaceCameraController;
    controller.minimumZoomDistance = 1.5;
    controller.maximumZoomDistance = 52000;
    controller.inertiaSpin = 0.82;
    controller.inertiaTranslate = 0.82;
    controller.inertiaZoom = 0.72;

    // Двойной клик в Cesium по умолчанию приближает камеру — отключаем,
    // чтобы не конфликтовал с выбором объектов.
    this.viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

    this.applyQuality('medium');
    this.setHomeView(false);
  }

  get camera() {
    return this.viewer.camera;
  }

  get scene() {
    return this.viewer.scene;
  }

  applyQuality(quality: QualityKey): void {
    const preset = QUALITY_PRESETS[quality];
    this.viewer.resolutionScale = preset.cesiumResolutionScale;
    this.scene.globe.maximumScreenSpaceError = preset.maximumScreenSpaceError;
  }

  setImageryVisible(visible: boolean): void {
    this.imageryVisible = visible;
    this.osmLayer.show = visible && !this.underground;
  }

  /**
   * Подземный режим метро D3: скрывает поверхность (глобус/подложку/небо), оставляя
   * непрозрачный тёмный фон, в котором видны 3D-тоннели, станции и поезда метро.
   * Отключает столкновение камеры с эллипсоидом, чтобы можно было приближаться к глубинам.
   */
  applyUndergroundMode(on: boolean): void {
    this.underground = on;
    this.scene.globe.show = !on;
    if (on) {
      this.osmLayer.show = false;
    }
    this.scene.screenSpaceCameraController.enableCollisionDetection = !on;
    this.applyAtmosphere(this.currentPreset, this.currentEffects);
  }

  isUnderground(): boolean {
    return this.underground;
  }

  /** D2-совместимость: тонирование по именованному пресету (ясный летний день). */
  applyTimeOfDay(mode: TimeOfDay): void {
    this.applyAtmosphere(ATMOSPHERE[mode], computeEnvironmentEffects('clear', 'summer'));
  }

  /** D4: тонирование подложки, фона и неба под час/сезон/погоду (с учётом подземного режима D3). */
  applyAtmosphere(p: AtmospherePreset, fx: EnvironmentEffects | null = null): void {
    this.currentPreset = p;
    this.currentEffects = fx;
    this.currentTod = p.key;
    const bright = p.osmBrightness * (fx?.osmBrightMul ?? 1);
    const sat = p.osmSaturation * (fx?.osmSatMul ?? 1);
    this.osmLayer.brightness = bright;
    this.osmLayer.saturation = sat;
    this.osmLayer.gamma = p.osmGamma;
    this.osmLayer.show = this.imageryVisible && !this.underground;
    this.scene.backgroundColor = Color.fromCssColorString(this.underground ? '#05070c' : p.background);
    this.scene.globe.baseColor = Color.fromCssColorString(this.underground ? '#05070c' : p.baseColor);
    const nightish = p.night > 0.5;
    if (this.scene.skyAtmosphere) this.scene.skyAtmosphere.show = !nightish && !this.underground;
    if (this.scene.sun) this.scene.sun.show = !nightish && !this.underground;
    if (this.scene.moon) this.scene.moon.show = nightish && !this.underground;
  }

  /** D4: сохранение/восстановление позы камеры для истории переходов. */
  getCameraPose(): CameraPose {
    const status = this.getCameraStatus();
    return {
      lat: status.lat,
      lon: status.lon,
      height: status.height,
      headingDeg: status.headingDeg,
      pitchDeg: status.pitchDeg,
    };
  }

  flyToPose(pose: CameraPose, duration = 1.15): void {
    if (duration <= 0) {
      this.setView(pose.lat, pose.lon, pose.height, pose.headingDeg, pose.pitchDeg);
      return;
    }
    this.viewer.camera.flyTo({
      destination: Cartesian3.fromDegrees(pose.lon, pose.lat, pose.height),
      orientation: {
        heading: CesiumMath.toRadians(pose.headingDeg),
        pitch: CesiumMath.toRadians(pose.pitchDeg),
        roll: 0,
      },
      duration,
    });
  }

  /** D4: точка земли под экранными координатами (CSS px относительно canvas). */
  pickEllipsoidAtCanvas(xCss: number, yCss: number): { lat: number; lon: number } | null {
    const cart = this.viewer.camera.pickEllipsoid(new Cartesian2(xCss, yCss), Ellipsoid.WGS84);
    if (!cart) return null;
    const c = Cartographic.fromCartesian(cart);
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return null;
    return { lat: CesiumMath.toDegrees(c.latitude), lon: CesiumMath.toDegrees(c.longitude) };
  }

  /** Домашний вид: Москва, центр, взгляд на север. */
  setHomeView(animate = true): void {
    const destination = Cartesian3.fromDegrees(HOME_VIEW.lon, HOME_VIEW.lat, HOME_VIEW.height);
    const orientation = {
      heading: CesiumMath.toRadians(HOME_VIEW.headingDeg),
      pitch: CesiumMath.toRadians(HOME_VIEW.pitchDeg),
      roll: 0,
    };
    if (animate) {
      this.viewer.camera.flyTo({ destination, orientation, duration: 1.8 });
    } else {
      this.viewer.camera.setView({ destination, orientation });
    }
  }

  /** Перелёт к точке с заданной дистанцией и наклоном камеры. */
  flyTo(options: FlyToOptions): void {
    const center = Cartesian3.fromDegrees(options.lon, options.lat, options.altitude ?? 0);
    const sphere = new BoundingSphere(center, 1);
    const offset = new HeadingPitchRange(
      CesiumMath.toRadians(options.headingDeg ?? 0),
      CesiumMath.toRadians(options.pitchDeg ?? -35),
      options.range,
    );
    this.viewer.camera.flyToBoundingSphere(sphere, {
      offset,
      duration: options.duration ?? 1.8,
    });
  }

  /** Мгновенная установка камеры (используется отладочным API и автотестами). */
  setView(lat: number, lon: number, height: number, headingDeg = 0, pitchDeg = -35): void {
    this.viewer.camera.cancelFlight();
    const destination = Cartesian3.fromDegrees(lon, lat, height);
    const orientation = {
      heading: CesiumMath.toRadians(headingDeg),
      pitch: CesiumMath.toRadians(pitchDeg),
      roll: 0,
    };
    this.viewer.camera.setView({ destination, orientation });
  }

  getCameraStatus(): CameraStatus {
    const cam = this.viewer.camera;
    const carto = cam.positionCartographic;
    const frustum = cam.frustum as unknown as { fovy?: number; fov?: number };
    const fovy = frustum.fovy ?? frustum.fov ?? CesiumMath.toRadians(60);
    return {
      lat: CesiumMath.toDegrees(carto.latitude),
      lon: CesiumMath.toDegrees(carto.longitude),
      height: carto.height,
      headingDeg: CesiumMath.toDegrees(cam.heading),
      pitchDeg: CesiumMath.toDegrees(cam.pitch),
      fovDeg: CesiumMath.toDegrees(fovy),
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (!this.viewer.isDestroyed()) this.viewer.destroy();
  }
}
