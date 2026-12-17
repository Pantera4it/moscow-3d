/**
 * Типы данных «городской поверхности» D1 (тайлы OpenFreeMap / OpenMapTiles).
 *
 * Все координаты геометрии — в якорной ENU-системе Three.js (см. GeoMath, GEO_ANCHOR):
 * X — восток, Y — вверх, Z — юг, метры.
 */

/** Подслои городской поверхности (управляются переключателями в панели «Слои»). */
export type CityLayerKey = 'buildings' | 'roads' | 'water' | 'parks' | 'rail' | 'landuse' | 'trees';

export const CITY_LAYER_KEYS: CityLayerKey[] = ['buildings', 'roads', 'water', 'parks', 'rail', 'landuse', 'trees'];

export type BuildingStyle =
  | 'highrise'
  | 'modern'
  | 'panel'
  | 'stalin'
  | 'historic'
  | 'business'
  | 'commercial'
  | 'industrial'
  | 'lowrise';
export type RoofForm = 'flat' | 'gable' | 'hip' | 'crown';

/** Описание одного здания (фрагмента здания) в пределах тайла. */
export interface BuildingInfo {
  /** Идентификатор объекта в MVT-слое building (НЕ OSM id — см. MIGRATION.md). */
  fid: number;
  /** Итоговая высота верха, м (clamp render_height). */
  height: number;
  /** Сырое значение render_height из тайла (0 — отсутствовало). */
  rawHeight: number;
  /** Нижняя отметка (render_min_height), м. */
  minHeight: number;
  /** Часть здания (building:part): minHeight > 0. */
  isPart: boolean;
  /** В тайле помечено hide_3d (OpenMapTiles). */
  hide3d: boolean;
  /** Контур обрезан границей тайла (здание пересекает границу). */
  clipped: boolean;
  /** Высота взята из данных (иначе — визуальная оценка по умолчанию). */
  hasDataHeight: boolean;
  /** Цвет фасада взят из properties.colour. */
  hasDataColour: boolean;
  /** Итоговый CSS-цвет фасада (реальный или процедурный). */
  colourCss: string;
  /** Детерминированный seed здания (0..1) для процедурных деталей фасада/LOD2. */
  seed: number;
  /** Площадь пятна в пределах тайла, м². */
  areaM2: number;
  /** Центр контура (в пределах тайла), градусы. */
  centroidLat: number;
  centroidLon: number;
  /** Оценка этажности по высоте (не данные OSM). */
  floorsEst: number;
  /** Процедурный архитектурный стиль (не данные OSM). */
  style: BuildingStyle;
  /** Процедурная форма крыши (не данные OSM). */
  roofForm: RoofForm;
  /** Верх стен (для скатных/ярусных крыш ниже height), м над уровнем земли. */
  eaveHeight: number;
  /** Высота поверхности эллипсоида в точке здания (якорные Y), м. */
  groundY: number;
  /** Найденные POI внутри контура (имена, до 3). */
  poiNames: string[];
  /** Классы этих POI (например, shop/cafe). */
  poiClasses: string[];
  /** D6: наиболее значимая категория учреждения по реальным POI внутри контура (для стилизации). */
  institution?: string | null;
  /** Номер дома из слоя housenumber внутри контура (если есть). */
  houseNumber: string | null;
  /** Ближайшая именованная улица из transportation_name. */
  nearestStreet: string | null;
  nearestStreetClass: string | null;
  nearestStreetDistM: number | null;
  /** Внешнее кольцо (якорные XZ, [x0,z0,x1,z1,...]) — для генерации LOD2. */
  ringOffset: number;
  ringLength: number;
}

export type TreeSpecies = 'conifer' | 'deciduous';

/** Инстансы деревьев, подготовленные воркером (позиции в якорной ENU). */
export interface TreeInstances {
  count: number;
  /** [x,y,z] на дерево (y — основание ствола). */
  xyz: Float32Array;
  /** Масштаб (высота дерева ~ 6.5 м * scale). */
  scale: Float32Array;
  /** Поворот вокруг Y, радианы. */
  yaw: Float32Array;
  /** Индекс зелёного объекта в objects, к которому относится дерево. */
  objIndex: Uint32Array;
}

export type CityObjectKind = 'road' | 'rail' | 'water' | 'waterway' | 'landcover' | 'landuse' | 'park';

/** Описание не-зданий: дороги, вода, зелёные зоны, землепользование, ж/д. */
export interface CityObjectInfo {
  kind: CityObjectKind;
  id: number | null;
  /** Класс объекта OSM (road: primary, water: lake, landcover: grass, ...). */
  cls: string;
  /** Подкласс (footway, park, wood, ...). */
  subclass: string;
  /** brunnel: 'bridge' | 'tunnel' | null. */
  brunnel: string | null;
  name: string | null;
  /** Поле layer из transportation (условно). */
  layer: number;
  /** Визуальная ширина линейного объекта, м (0 для площадных). */
  widthM: number;
  /** Площадь площадного объекта (в пределах тайла), м². */
  areaM2: number;
  /** Точка привязки (центр контура / середина линии), градусы. */
  lat: number;
  lon: number;
}

/** Буферы треугольной геометрии (non-indexed) в якорной ENU. */
export interface MeshBuffers {
  positions: Float32Array;
  /** Нормали (для освещаемых мешей — здания, деревья). */
  normals: Float32Array | null;
  colors: Float32Array;
  /**
   * Для каждого треугольника — индекс объекта:
   * для зданий (lod0/lod1/lod2): индекс в buildings;
   * для остальных мешей: индекс в objects.
   */
  triRef: Uint32Array;
  /**
   * LOD1 зданий: координаты фасада для шейдерных окон/балконов.
   * 2 x Uint16 (normalized) на вершину: U вдоль стены, V — высота над землёй
   * в единицах 1/1024 м (масштаб FACADE_UV_SCALE в шейдере).
   * У крыш/не-стеновых треугольников facadeInfo = (0, 0) (окна не рисуются).
   */
  facadeUV?: Uint16Array | null;
  /** LOD1 зданий: 2 x Uint8 (normalized) на вершину: [styleId/15, seed]. */
  facadeInfo?: Uint8Array | null;
}

/** Масштаб упаковки U/V фасада (метры → normalized Uint16): 1024 м. */
export const FACADE_UV_SCALE = 1024;

/** Остановка общественного транспорта из POI OpenMapTiles (локальные координаты ENU). */
export interface CityStopInfo {
  kind: 'bus' | 'tram' | 'metro';
  x: number;
  y: number;
  z: number;
  /** Поворот вокруг Y, рад: локальный +X вдоль улицы, +Z — входом к проезжей части. */
  yaw: number;
  name: string | null;
}

/** Инстансы уличных фонарей тайла (позиции в якорной ENU). */
export interface CityLampInstances {
  count: number;
  /** [x, y, z] на фонарь (y — основание столба). */
  xyz: Float32Array;
  /** Поворот вокруг Y: локальный +Z (кронштейн) направлен к проезжей части. */
  yaw: Float32Array;
}

/**
 * Дорожная сеть тайла для LivingCity (трафик, светофоры, динамическое освещение):
 * отрезки дорог и узлы перекрёстков в якорной ENU. Геометрия для отрисовки уже
 * запечена в roads/markings; здесь — только топология для агентов D3.
 */
export interface CityRoadNetwork {
  segmentCount: number;
  /** 8 float на отрезок: ax, ay, az, bx, by, bz, halfW (м), rank. y — уровень полотна. */
  segments: Float32Array;
  /** Индекс объекта в objects (имя/класс улицы) для каждого отрезка. */
  segmentRef: Uint32Array;
  /**
   * Направленность отрезка (D3): 0 — двусторонний; 1 — oneway только a→b; 2 — oneway только b→a.
   * Источник — свойство oneway слоя transportation OpenMapTiles (где оно есть).
   */
  segmentFlags: Uint8Array;
  nodeCount: number;
  /** 3 float на узел перекрёстка: x, y, z (уровень тротуара). */
  nodes: Float32Array;
  /** Ж/д и трамвайные отрезки для поездов: 7 float (ax,ay,az,bx,by,bz,halfW). */
  railSegmentCount: number;
  railSegments: Float32Array;
  /**
   * Вид ж/д отрезка (D3): 1 — обычная железная дорога, 2 — трамвай,
   * 3 — метро / лёгкое метро / монорельс (в MVT встречается редко).
   */
  railKinds: Uint8Array;
  /** Индекс объекта в objects (название/класс) для каждого ж/д отрезка. */
  railRef: Uint32Array;
}

/** POI-точка тайла (организация/объект) для поиска D4 и подписей D6. */
export interface CityPoiInfo {
  /** Класс OpenMapTiles (shop, cafe, railway, entrance, ...). */
  cls: string;
  /** Подкласс (supermarket, bus_stop, station, ...). */
  subclass: string;
  name: string;
  lat: number;
  lon: number;
  /** Локальные координаты в якорной ENU (для возможной привязки). */
  x: number;
  z: number;
}

/** D6: подпись улицы (из transportation_name) для DOM-слоя подписей. */
export interface StreetLabelInfo {
  name: string;
  cls: string;
  subclass: string;
  /** Ранг дороги (9 — магистраль, 1 — тропинка). */
  rank: number;
  /** Якорные ENU-координаты середины линии (x — восток, y — земля, z — юг). */
  x: number;
  y: number;
  z: number;
  /** Единичное направление улицы в плоскости XZ (для поворота подписи). */
  dirX: number;
  dirZ: number;
  /** Длина участка линии в метрах (в пределах тайла). */
  lengthM: number;
  lat: number;
  lon: number;
}

/** D6: реальная адресная точка (узел housenumber OpenMapTiles) для подписи дома. */
export interface CityAddressPointInfo {
  housenumber: string;
  street: string | null;
  x: number;
  y: number;
  z: number;
  lat: number;
  lon: number;
}

export interface TilePayload {
  key: string;
  z: number;
  x: number;
  y: number;
  /** Время декодирования в воркере, мс. */
  decodeMs: number;
  /** Размер исходного PBF, байт. */
  bytes: number;
  buildings: BuildingInfo[];
  /** Пул внешних колец зданий (пары XZ). */
  ringPool: Float32Array;
  objects: CityObjectInfo[];
  trees: { conifer: TreeInstances; deciduous: TreeInstances };
  lod0: MeshBuffers | null;
  lod1: MeshBuffers | null;
  roads: MeshBuffers | null;
  markings: MeshBuffers | null;
  /** Железнодорожные пути (без трамвайных). */
  rail: MeshBuffers | null;
  /** D6: трамвайные пути отдельным мешем (управляются переключателем «Трамвайные пути»). */
  tramRail: MeshBuffers | null;
  /** D6: контактная сеть трамвая (провод над путями). */
  tramCatenary: MeshBuffers | null;
  /** D6: опоры контактной сети трамвая. */
  tramPoles: CityLampInstances;
  water: MeshBuffers | null;
  green: MeshBuffers | null;
  landuse: MeshBuffers | null;
  /** Остановки общественного транспорта тайла (POI bus_stop/tram_stop/subway_entrance). */
  stops: CityStopInfo[];
  /** Именованные POI тайла (организации, вокзалы, инфраструктура) для поиска D4. */
  pois: CityPoiInfo[];
  /** D6: подписи улиц тайла. */
  streetLabels: StreetLabelInfo[];
  /** D6: реальные адресные точки (housenumber). */
  addressPoints: CityAddressPointInfo[];
  /** Уличные фонари тайла (инстансы). */
  lamps: CityLampInstances;
  /** Дорожная сеть тайла для LivingCity. */
  roadNetwork: CityRoadNetwork;
  /** Диагностика состава слоёв (кол-во фич в исходном тайле). */
  featureCounts: Record<string, number>;
  /**
   * Тайл декодирован с запросом LOD1 зданий (даже если зданий в тайле нет).
   * Нужен менеджеру тайлов, чтобы при приближении передекодировать тайл с LOD1.
   */
  lod1Included: boolean;
}

export interface WorkerDecodeRequest {
  type: 'decode';
  jobId: number;
  key: string;
  z: number;
  x: number;
  y: number;
  buffer: ArrayBuffer;
  anchor: { lat: number; lon: number; h: number };
  /** Декодировать здания (имеет смысл только на z14 — там есть высоты OpenMapTiles). */
  includeBuildings?: boolean;
  /** Строить LOD1 зданий (полные стены/крыши); для дальних тайлов можно выключить. */
  includeLod1?: boolean;
  /** Расставлять деревья (только для близких тайлов z14). */
  includeTrees?: boolean;
}

export interface WorkerDecodeResponse {
  type: 'decoded';
  jobId: number;
  key: string;
  payload: TilePayload | null;
  error?: string;
}
