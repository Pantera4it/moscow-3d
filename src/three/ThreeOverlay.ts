import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  FogExp2,
  Group,
  HemisphereLight,
  Matrix4,
  PCFShadowMap,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { Cartesian3, type Viewer } from 'cesium';
import {
  applyAffine,
  cesiumCameraPose,
  clamp,
  degToRad,
  ecefToGeodetic,
  geoRootMatrix,
  geodeticToThreeLocal,
  radToDeg,
  type GeoOrigin,
} from './GeoMath';
import { GEO_ANCHOR, QUALITY_PRESETS, computeThreePixelRatio, type QualityKey } from '../app/config';
import { ATMOSPHERE, type AtmospherePreset, type TimeOfDay } from './atmosphere';
import { computeEnvironmentEffects, type EnvironmentEffects } from './weather';

export interface OverlayFrameInfo {
  /** Время кадра, секунды */
  time: number;
  /** Дельта времени, секунды */
  dt: number;
  /** Высота камеры над эллипсоидом, метры (может быть отрицательной под землёй) */
  cameraHeight: number;
  /** Текущее «плавающее начало» (под камерой на эллипсоиде) */
  origin: GeoOrigin;
  /** Точка под камерой в якорной ENU (X — восток, Z — юг), метры. */
  cameraX: number;
  cameraZ: number;
}

export interface OverlayLayer {
  /** Корневая группа слоя. Её координаты — якорная ENU-система (Three: X восток, Y вверх, Z юг). */
  readonly root: Object3D;
  setVisible?(visible: boolean): void;
  update?(frame: OverlayFrameInfo): void;
  dispose?(): void;
}

export interface ProjectionCheck {
  lat: number;
  lon: number;
  height: number;
  cesium: { x: number; y: number } | null;
  three: { x: number; y: number };
  deltaPx: number;
}

/**
 * Прозрачный слой Three.js поверх CesiumJS.
 *
 * Принцип:
 *  - собственный canvas с pointer-events: none, выровненный по canvas Cesium;
 *  - рендер выполняется в scene.postRender Cesium (единый кадр, без второго rAF);
 *  - камера Three каждый кадр получает позу камеры Cesium (positionWC/directionWC/upWC/rightWC)
 *    и вертикальный FOV; near/far выбираются адаптивно по высоте камеры;
 *  - контент строится в фиксированной якорной ENU-системе (GEO_ANCHOR), а группа geoRoot
 *    каждый кадр переносится/поворачивается в систему «плавающего начала» под камерой.
 *    Это даёт точность float32 вблизи камеры и отсутствие дрожания на масштабах города.
 *
 * Глубина: объекты Three корректно перекрывают друг друга внутри слоя. Геометрия Cesium
 * (глобус, 3D Tiles, полигоны) не участвует в depth-буфере Three — поэтому слои зданий
 * не дублируются одновременно в Cesium и Three (см. MIGRATION.md).
 */
export class ThreeOverlay {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  /** Корневая группа контента; matrix обновляется chaque кадр (floating origin). */
  readonly geoRoot: Group;
  readonly anchor: GeoOrigin = GEO_ANCHOR;

  readonly sun: DirectionalLight;
  readonly hemi: HemisphereLight;

  private readonly fog: FogExp2;
  private readonly sunDir = new Vector3();
  private readonly tmpDir = new Vector3();
  private readonly tmpColor = new Color();
  private timeOfDay: TimeOfDay = 'day';
  private shadowsActive = false;
  // D4: погода/сезоны и лёгкие частицы осадков (Points, без постобработки)
  private currentAtmosphere: AtmospherePreset = ATMOSPHERE.day;
  private currentEffects: EnvironmentEffects | null = computeEnvironmentEffects('clear', 'summer');
  private rainSys: { points: Points; positions: Float32Array; count: number } | null = null;
  private snowSys: { points: Points; positions: Float32Array; count: number } | null = null;
  private rainSeed = 0x1234567;
  private snowSeed = 0x7654321;

  private readonly container: HTMLElement;
  private viewer: Viewer | null = null;
  private removePostRender: (() => void) | null = null;
  private readonly layers = new Map<string, OverlayLayer>();
  private readonly frameListeners = new Set<(frame: OverlayFrameInfo) => void>();

  private width = 0;
  private height = 0;
  private pixelRatio = 1;
  private quality: QualityKey = 'medium';
  private lastTime = 0;
  private currentOrigin: GeoOrigin = GEO_ANCHOR;
  private disposed = false;
  private readonly tmpMatrix = new Matrix4();
  private readonly tmpVec = new Vector3();

  /** Последний кадр (для диагностики/HUD). */
  readonly stats = {
    frames: 0,
    fps: 0,
    drawCalls: 0,
    triangles: 0,
    currentOrigin: GEO_ANCHOR,
    cameraHeight: 0,
    near: 0.2,
    far: 6000,
    lastProjectionErrorPx: 0,
    weatherParticles: 0,
  };
  private fpsAccum = 0;
  private fpsFrames = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'three-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(this.canvas);

    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      premultipliedAlpha: true,
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.autoClear = true;
    this.renderer.shadowMap.enabled = false;

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(55, 1, 0.2, 6000);
    this.camera.matrixAutoUpdate = true;

    this.geoRoot = new Group();
    this.geoRoot.name = 'geo-root';
    this.geoRoot.matrixAutoUpdate = false;
    this.scene.add(this.geoRoot);

    // Свет: направление солнца в якорной ENU-системе задаётся пресетом времени суток.
    // Свет и его цель — дети geoRoot, поэтому направление не зависит от плавающего начала.
    this.hemi = new HemisphereLight(0xcfe3ff, 0x4a4238, 1.35);
    this.scene.add(this.hemi);

    this.sun = new DirectionalLight(0xfff1dc, 2.6);
    this.sun.castShadow = false;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.7;
    const sc0 = this.sun.shadow.camera;
    sc0.near = 100;
    sc0.far = 2600;
    this.geoRoot.add(this.sun);
    this.geoRoot.add(this.sun.target);

    this.fog = new FogExp2(ATMOSPHERE.day.fogColor, ATMOSPHERE.day.fogDensity);
    this.scene.fog = this.fog;

    this.setTimeOfDay('day');
    this.setQuality(this.quality);
    this.resizeFromViewer();
  }

  /** Время суток D2-совместимость: пресет + ясный летний день. */
  setTimeOfDay(mode: TimeOfDay): void {
    this.applyEnvironment(ATMOSPHERE[mode], computeEnvironmentEffects('clear', 'summer'));
  }

  /** D4: свет, дымка, направление солнца/луны и частицы осадков по часу/сезону/погоде. */
  applyEnvironment(p: AtmospherePreset, fx: EnvironmentEffects): void {
    this.timeOfDay = p.key;
    this.currentAtmosphere = p;
    this.currentEffects = fx;
    const lightMul = Math.max(0.25, fx.lightMul);
    this.hemi.color.setHex(p.hemiSky);
    this.hemi.color.multiply(this.tmpColor.setRGB(0.92 + 0.08 * fx.ambientTint[0], 0.92 + 0.08 * fx.ambientTint[1], 0.92 + 0.08 * fx.ambientTint[2]));
    this.hemi.groundColor.setHex(p.hemiGround);
    this.hemi.intensity = p.hemiIntensity * lightMul;
    this.sun.color.setHex(p.sunColor);
    this.sun.intensity = p.sunIntensity * lightMul;
    const az = degToRad(p.sunAzimuthDeg);
    const el = degToRad(p.sunElevationDeg);
    const east = Math.cos(el) * Math.sin(az);
    const north = Math.cos(el) * Math.cos(az);
    const up = Math.sin(el);
    // ENU → Three (x = e, y = u, z = −n)
    this.sunDir.set(east, up, -north);
    this.sun.position.copy(this.sunDir).multiplyScalar(1400);
    this.sun.target.position.set(0, 0, 0);
    this.fog.color.setHex(p.fogColor);
    if (fx.fogTintMix > 0) {
      this.tmpColor.set(fx.fogTint);
      this.fog.color.lerp(this.tmpColor, fx.fogTintMix);
    }
    this.fog.density = p.fogDensity * fx.fogMul * (1 + 0.15 * fx.cloud);
  }

  /** D4: лёгкие частицы дождя/снега (Points, фиксированный бюджет, без постобработки). */
  private ensureParticles(): void {
    if (!this.rainSys) {
      const count = 850;
      const positions = new Float32Array(count * 3);
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(positions, 3));
      const mat = new PointsMaterial({ color: 0x9fb8d8, size: 0.42, transparent: true, opacity: 0.55, depthWrite: false, sizeAttenuation: true });
      const points = new Points(geo, mat);
      points.name = 'weather-rain';
      points.frustumCulled = false;
      points.visible = false;
      this.scene.add(points);
      this.rainSys = { points, positions, count };
    }
    if (!this.snowSys) {
      const count = 700;
      const positions = new Float32Array(count * 3);
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(positions, 3));
      const mat = new PointsMaterial({ color: 0xffffff, size: 0.8, transparent: true, opacity: 0.85, depthWrite: false, sizeAttenuation: true });
      const points = new Points(geo, mat);
      points.name = 'weather-snow';
      points.frustumCulled = false;
      points.visible = false;
      this.scene.add(points);
      this.snowSys = { points, positions, count };
    }
  }

  private nextRand(which: 'rain' | 'snow'): number {
    if (which === 'rain') {
      let t = (this.rainSeed = (this.rainSeed + 0x6d2b79f5) | 0);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    let t = (this.snowSeed = (this.snowSeed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private seedParticles(sys: { points: Points; positions: Float32Array; count: number }, kind: 'rain' | 'snow'): void {
    const cam = this.camera.position;
    const range = kind === 'rain' ? 110 : 85;
    for (let i = 0; i < sys.count; i++) {
      const o = i * 3;
      sys.positions[o] = cam.x + (this.nextRand(kind) - 0.5) * range * 2;
      sys.positions[o + 1] = cam.y + (this.nextRand(kind) - 0.35) * 70;
      sys.positions[o + 2] = cam.z + (this.nextRand(kind) - 0.5) * range * 2;
    }
    (sys.points.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }

  private updateWeatherParticles(dt: number): void {
    const fx = this.currentEffects;
    const kind = fx?.particles ?? null;
    if (kind) this.ensureParticles();
    if (this.rainSys) this.rainSys.points.visible = kind === 'rain';
    if (this.snowSys) this.snowSys.points.visible = kind === 'snow';
    this.stats.weatherParticles = kind === 'rain' ? this.rainSys?.count ?? 0 : kind === 'snow' ? this.snowSys?.count ?? 0 : 0;
    if (!kind) return;
    const sys = kind === 'rain' ? this.rainSys : this.snowSys;
    if (!sys) return;
    const cam = this.camera.position;
    const range = kind === 'rain' ? 110 : 85;
    const step = clamp(dt, 0, 0.1);
    const windX = kind === 'rain' ? 6 : 2.2;
    const windZ = kind === 'rain' ? 2 : -1.4;
    let needs = false;
    // Первый кадр после включения — заполнить облако вокруг камеры
    if (sys.positions[0] === 0 && sys.positions[1] === 0 && sys.positions[2] === 0) {
      this.seedParticles(sys, kind);
      needs = false;
    }
    for (let i = 0; i < sys.count; i++) {
      const o = i * 3;
      let x = sys.positions[o];
      let y = sys.positions[o + 1];
      let z = sys.positions[o + 2];
      if (kind === 'rain') {
        y -= 52 * step;
        x += windX * step;
        z += windZ * step;
      } else {
        y -= 3.6 * step;
        const ph = i * 0.37 + this.stats.frames * 0.05;
        x += (windX + Math.sin(ph) * 0.8) * step;
        z += (windZ + Math.cos(ph * 0.8) * 0.6) * step;
      }
      if (y < cam.y - 32 || Math.abs(x - cam.x) > range || Math.abs(z - cam.z) > range) {
        x = cam.x + (this.nextRand(kind) - 0.5) * range * 2;
        z = cam.z + (this.nextRand(kind) - 0.5) * range * 2;
        y = cam.y + (kind === 'rain' ? 45 : 55) + this.nextRand(kind) * 15;
      }
      sys.positions[o] = x;
      sys.positions[o + 1] = y;
      sys.positions[o + 2] = z;
      needs = true;
    }
    if (needs) (sys.points.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }

  /** Диагностика D4: текущее окружение (час/погода/частицы). */
  getEnvironmentInfo(): { hour: number; weather: string | null; season: string | null; particles: number } {
    return {
      hour: this.currentAtmosphere.hour,
      weather: this.currentEffects?.weather ?? null,
      season: this.currentEffects?.season ?? null,
      particles: this.stats.weatherParticles,
    };
  }

  getTimeOfDay(): TimeOfDay {
    return this.timeOfDay;
  }

  /** Подключает слой к сцене Cesium: рендер в postRender, синхронно с кадром Cesium. */
  attach(viewer: Viewer): void {
    this.detach();
    this.viewer = viewer;
    this.lastTime = performance.now();
    this.removePostRender = viewer.scene.postRender.addEventListener(this.onPostRender);
  }

  detach(): void {
    if (this.removePostRender) {
      this.removePostRender();
      this.removePostRender = null;
    }
    this.viewer = null;
  }

  /** Колбэк на каждый кадр (после синхронизации камеры, до рендера слоя). */
  onFrame(listener: (frame: OverlayFrameInfo) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  addLayer(key: string, layer: OverlayLayer): void {
    const prev = this.layers.get(key);
    if (prev) {
      this.geoRoot.remove(prev.root);
      prev.dispose?.();
    }
    this.layers.set(key, layer);
    this.geoRoot.add(layer.root);
  }

  getLayer<T extends OverlayLayer = OverlayLayer>(key: string): T | undefined {
    return this.layers.get(key) as T | undefined;
  }

  setLayerVisible(key: string, visible: boolean): void {
    const layer = this.layers.get(key);
    if (!layer) return;
    layer.setVisible?.(visible);
    layer.root.visible = visible;
  }

  private readonly onPostRender = (): void => {
    this.renderFrame();
  };

  private resizeFromViewer(): void {
    const canvas = this.viewer?.scene.canvas;
    const el = canvas ?? this.container;
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    if (w > 0 && h > 0) this.resize(w, h);
  }

  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.pixelRatio = computeThreePixelRatio(this.quality, width, height);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setQuality(quality: QualityKey): void {
    this.quality = quality;
    const preset = QUALITY_PRESETS[quality];
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    this.pixelRatio = computeThreePixelRatio(quality, w, h);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = preset.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    if (!preset.shadows) {
      this.shadowsActive = false;
      this.sun.castShadow = false;
    }
  }

  get pixelRatioValue(): number {
    return this.pixelRatio;
  }

  getQuality(): QualityKey {
    return this.quality;
  }

  /** Главный шаг синхронизации: вызывается из scene.postRender Cesium. */
  private renderFrame(): void {
    if (this.disposed || !this.viewer) return;
    const viewer = this.viewer;
    if (viewer.isDestroyed()) return;
    const scene = viewer.scene;
    const cam = viewer.camera;
    const canvas = scene.canvas;
    if (!canvas) return;

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 2 || height < 2) return;
    if (width !== this.width || height !== this.height) this.resize(width, height);

    const now = performance.now();
    const rawDt = (now - this.lastTime) / 1000;
    const dt = clamp(rawDt > 0 ? rawDt : 0, 0, 0.1);
    this.lastTime = now;

    // 1. Плавающее начало: точка на эллипсоиде под камерой.
    const posWC = cam.positionWC;
    const geod = ecefToGeodetic({ x: posWC.x, y: posWC.y, z: posWC.z });
    const origin: GeoOrigin = { lat: geod.lat, lon: geod.lon, h: 0 };
    this.currentOrigin = origin;

    // 2. Перенос/поворот geoRoot из якорной системы в систему текущего начала.
    const transform = geoRootMatrix(this.anchor, origin);
    const r = transform.rotation;
    const t = transform.translation;
    this.geoRoot.matrix.set(
      r[0], r[1], r[2], t.x,
      r[3], r[4], r[5], t.y,
      r[6], r[7], r[8], t.z,
      0, 0, 0, 1,
    );
    this.geoRoot.matrixWorldNeedsUpdate = true;

    // 3. Камера Three из камеры Cesium (положение + ориентация).
    const pose = cesiumCameraPose(
      {
        position: { x: posWC.x, y: posWC.y, z: posWC.z },
        direction: { x: cam.directionWC.x, y: cam.directionWC.y, z: cam.directionWC.z },
        up: { x: cam.upWC.x, y: cam.upWC.y, z: cam.upWC.z },
        right: { x: cam.rightWC.x, y: cam.rightWC.y, z: cam.rightWC.z },
      },
      origin,
    );
    this.camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    const pr = pose.rotation;
    this.tmpMatrix.set(
      pr[0], pr[1], pr[2], 0,
      pr[3], pr[4], pr[5], 0,
      pr[6], pr[7], pr[8], 0,
      0, 0, 0, 1,
    );
    this.camera.quaternion.setFromRotationMatrix(this.tmpMatrix);

    // 4. Проекция: вертикальный FOV и адаптивные near/far по высоте камеры.
    const frustum = cam.frustum as unknown as { fovy?: number; fov?: number };
    const fovY = frustum.fovy ?? frustum.fov ?? degToRad(60);
    const alt = geod.h;
    const near = clamp(alt * 0.004, 0.2, 25);
    const far = clamp(alt * 30 + 6000, 6000, 250000);
    this.camera.fov = radToDeg(fovY);
    this.camera.aspect = width / height;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    // 5. Солнце и тени: на профиле high и вблизи земли карта теней следует за точкой обзора.
    // Тени считаются только для освещаемых материалов (здания, деревья, остановки);
    // плоские слои дорог/земли — MeshBasicMaterial и тени не принимают.
    const aGround = geodeticToThreeLocal(origin.lat, origin.lon, 0, this.anchor);
    const preset = QUALITY_PRESETS[this.quality];
    const wantShadows = preset.shadows && alt <= 950;
    if (wantShadows !== this.shadowsActive) {
      this.shadowsActive = wantShadows;
      this.sun.castShadow = wantShadows;
    }
    if (wantShadows) {
      this.camera.getWorldDirection(this.tmpDir);
      // Мировые координаты текущего начала → якорная ENU (транспонированная матрица поворота geoRoot)
      const ax = r[0] * this.tmpDir.x + r[3] * this.tmpDir.y + r[6] * this.tmpDir.z;
      const az = r[2] * this.tmpDir.x + r[5] * this.tmpDir.y + r[8] * this.tmpDir.z;
      const hl = Math.hypot(ax, az) || 1;
      const look = clamp(alt, 50, 650);
      const tx = aGround.x + (ax / hl) * look;
      const tz = aGround.z + (az / hl) * look;
      this.sun.target.position.set(tx, aGround.y, tz);
      this.sun.position.set(tx + this.sunDir.x * 1400, aGround.y + this.sunDir.y * 1400, tz + this.sunDir.z * 1400);
      this.sun.target.updateMatrixWorld();
      const sc = this.sun.shadow.camera;
      const radius = clamp(alt * 0.9, 70, 480);
      if (Math.abs(sc.right - radius) > 0.5) {
        sc.left = -radius;
        sc.right = radius;
        sc.top = radius;
        sc.bottom = -radius;
        sc.updateProjectionMatrix();
      }
    }

    // 5b. Частицы осадков (D4): дождь/снег вокруг камеры, фиксированный бюджет.
    this.updateWeatherParticles(dt);

    // 6. Обновление слоёв и рендер поверх кадра Cesium (тот же кадр, без второго rAF).
    const frame: OverlayFrameInfo = { time: now / 1000, dt, cameraHeight: alt, origin, cameraX: aGround.x, cameraZ: aGround.z };
    for (const layer of this.layers.values()) {
      if (layer.root.visible) layer.update?.(frame);
    }
    for (const listener of this.frameListeners) listener(frame);

    this.renderer.render(this.scene, this.camera);

    // 6. Статистика
    this.stats.frames++;
    this.stats.drawCalls = this.renderer.info.render.calls;
    this.stats.triangles = this.renderer.info.render.triangles;
    this.stats.currentOrigin = origin;
    this.stats.cameraHeight = alt;
    this.stats.near = near;
    this.stats.far = far;
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.stats.fps = this.fpsFrames / this.fpsAccum;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }
  }

  /**
   * Проекция точки в якорной ENU на экран (CSS-пиксели относительно canvas оверлея).
   * Нужна для выбора агентов D3 мышью; возвращает null, если проекция недоступна.
   */
  projectAnchorPoint(x: number, y: number, z: number): { x: number; y: number; onScreen: boolean } | null {
    if (!this.viewer || this.width === 0 || this.height === 0) return null;
    const pCur = applyAffine(geoRootMatrix(this.anchor, this.currentOrigin), { x, y, z });
    this.tmpVec.set(pCur.x, pCur.y, pCur.z).project(this.camera);
    if (!Number.isFinite(this.tmpVec.x) || !Number.isFinite(this.tmpVec.y) || !Number.isFinite(this.tmpVec.z)) return null;
    const onScreen = this.tmpVec.z > -1 && this.tmpVec.z < 1 && Math.abs(this.tmpVec.x) <= 1.02 && Math.abs(this.tmpVec.y) <= 1.02;
    return {
      x: (this.tmpVec.x + 1) * 0.5 * this.width,
      y: (1 - this.tmpVec.y) * 0.5 * this.height,
      onScreen,
    };
  }

  /**
   * Численная проверка синхронизации: проекция одной и той же геоточки средствами Cesium
   * (scene.cartesianToCanvasCoordinates) и средствами Three (камера слоя + geoRoot).
   * Возвращает расхождение в пикселях CSS.
   */
  verifyProjection(lat: number, lon: number, heightM = 0): ProjectionCheck | null {
    if (!this.viewer || this.width === 0 || this.height === 0) return null;
    const cesiumPx = this.viewer.scene.cartesianToCanvasCoordinates(Cartesian3.fromDegrees(lon, lat, heightM));
    const pAnchor = geodeticToThreeLocal(lat, lon, heightM, this.anchor);
    const pCurrent = applyAffine(geoRootMatrix(this.anchor, this.currentOrigin), pAnchor);
    this.tmpVec.set(pCurrent.x, pCurrent.y, pCurrent.z).project(this.camera);
    const three = {
      x: (this.tmpVec.x + 1) * 0.5 * this.width,
      y: (1 - this.tmpVec.y) * 0.5 * this.height,
    };
    if (!cesiumPx) return { lat, lon, height: heightM, cesium: null, three, deltaPx: Number.NaN };
    const deltaPx = Math.hypot(cesiumPx.x - three.x, cesiumPx.y - three.y);
    this.stats.lastProjectionErrorPx = deltaPx;
    return {
      lat,
      lon,
      height: heightM,
      cesium: { x: cesiumPx.x, y: cesiumPx.y },
      three,
      deltaPx,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    for (const layer of this.layers.values()) layer.dispose?.();
    this.layers.clear();
    this.frameListeners.clear();
    for (const sys of [this.rainSys, this.snowSys]) {
      if (!sys) continue;
      sys.points.removeFromParent();
      sys.points.geometry.dispose();
      (sys.points.material as PointsMaterial).dispose();
    }
    this.rainSys = null;
    this.snowSys = null;
    this.renderer.dispose();
    this.canvas.remove();
  }
}
