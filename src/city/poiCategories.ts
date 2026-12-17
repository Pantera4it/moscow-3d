/**
 * D6: категории городских учреждений (POI OpenMapTiles) — значки, цвета, приоритеты,
 * масштабные пороги подписей и привязка к переключателям слоёв.
 *
 * Категория определяется ТОЛЬКО по реальным тегам OSM/OpenMapTiles (class/subclass),
 * а не по выдуманным объектам. Тексты и цвета — визуальная интерпретация для UI.
 */
export type PoiCategoryId =
  | 'hospital'
  | 'clinic'
  | 'pharmacy'
  | 'police'
  | 'fire'
  | 'shop'
  | 'mall'
  | 'market'
  | 'school'
  | 'kindergarten'
  | 'college'
  | 'university'
  | 'library'
  | 'station'
  | 'post'
  | 'bank'
  | 'atm'
  | 'government'
  | 'museum'
  | 'theatre'
  | 'culture'
  | 'sport'
  | 'food'
  | 'hotel'
  | 'religion'
  | 'service';

export type PoiLayerKey =
  | 'poiHospitals'
  | 'poiClinics'
  | 'poiPharmacies'
  | 'poiPolice'
  | 'poiShops'
  | 'poiMarkets'
  | 'poiSchools'
  | 'poiOther';

export interface PoiCategoryMeta {
  id: PoiCategoryId;
  /** Полная подпись категории (для карточки). */
  label: string;
  /** Короткий тип для значка/подписи. */
  shortLabel: string;
  /** Цвет значка (CSS). */
  color: string;
  /** SVG-иконка (16×16, currentColor). */
  icon: string;
  /** Приоритет подписи: чем больше, тем выше шанс попасть на экран. */
  priority: number;
  /** Максимальная высота камеры (м), при которой показывается подпись. */
  maxHeight: number;
  /** Переключатель слоя, управляющий отображением категории. */
  layerKey: PoiLayerKey;
}

const svg = (body: string): string => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;

const ICONS = {
  cross: svg('<path d="M6 1.5h4v4.5h4.5v4H10v4.5H6V10H1.5V6H6z" fill="currentColor"/>'),
  clinic: svg('<path d="M6.4 2h3.2v4.4H14v3.2H9.6V14H6.4V9.6H2V6.4h4.4z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8 1.5v3M1.5 8h3" stroke="currentColor" stroke-width="0"/>'),
  pharmacy: svg('<circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.8 4.6h2.4v2.2H11v2.4H9.2v2.2H6.8V9.2H5V6.8h1.8z" fill="currentColor"/>'),
  shield: svg('<path d="M8 1.4l5.8 2v4.9c0 3.4-2.4 5.7-5.8 6.6-3.4-.9-5.8-3.2-5.8-6.6V3.4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.4v4.2M8 10.9v.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  flame: svg('<path d="M8.4 1.5c1.9 2.6 4.4 3.8 4.4 7.2A4.8 4.8 0 0 1 8 13.5a4.8 4.8 0 0 1-4.8-4.8c0-1.9 1-3 2-4.2.6 1.4 1.4 2 2.2 2.2-.3-1.8.2-3.6 1-5.2z" fill="currentColor"/>'),
  cart: svg('<path d="M1.5 2.5h2.2l1.5 7.3h7l1.6-5.3H4.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="6.3" cy="12.9" r="1.2" fill="currentColor"/><circle cx="11.2" cy="12.9" r="1.2" fill="currentColor"/>'),
  mall: svg('<path d="M2.2 6.2L3.5 2h9l1.3 4.2M3 6.2V14h10V6.2M6 14V9.4h4V14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  market: svg('<path d="M1.8 5.2L3 2h10l1.2 3.2zM3.2 5.2V14h9.6V5.2M5.6 14v-4.4h4.8V14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  school: svg('<path d="M1.5 6.2L8 2.5l6.5 3.7L8 10z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M4.3 8.1v4.1c1 1.2 2.3 1.7 3.7 1.7s2.7-.5 3.7-1.7V8.1M14 6.4V11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  kindergarten: svg('<circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2.2v1.8M8 12v1.8M2.2 8H4M12 8h1.8M3.9 3.9l1.3 1.3M10.8 10.8l1.3 1.3M12.1 3.9l-1.3 1.3M5.2 10.8l-1.3 1.3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  book: svg('<path d="M2 3.2c2.2-.8 4.2-.6 6 .7 1.8-1.3 3.8-1.5 6-.7v9.4c-2.2-.7-4.2-.5-6 .7-1.8-1.2-3.8-1.4-6-.7zM8 3.9v9.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  train: svg('<rect x="3" y="1.8" width="10" height="9.6" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 7h10M5.2 13.6l1.6-2.2M10.8 13.6l-1.6-2.2M5.8 4.4h4.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  mail: svg('<rect x="1.6" y="3.4" width="12.8" height="9.2" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2.2 4.4L8 8.7l5.8-4.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'),
  bank: svg('<path d="M1.8 5.2L8 1.6l6.2 3.6zM3 6.4V13M6 6.4V13M10 6.4V13M13 6.4V13M1.8 14h12.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  gov: svg('<path d="M2 6.2L8 2l6 4.2M3 6.6V13M5.4 6.6V13M8 6.6V13M10.6 6.6V13M13 6.6V13M1.8 14h12.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  atm: svg('<rect x="2" y="3.2" width="12" height="9.6" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4.2 6.2h4.2M4.2 9h2.6M10.6 6.4h1.6v3.2h-1.6z" fill="none" stroke="currentColor" stroke-width="1.5"/>'),
  museum: svg('<path d="M1.8 5.6L8 1.8l6.2 3.8zM2.8 6.6V12M6 6.6V12M10 6.6V12M13.2 6.6V12M1.6 13.6h12.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  theatre: svg('<path d="M2 3.2h12v5.2c0 3.1-2.6 5.5-6 5.5s-6-2.4-6-5.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M5.2 6.4v1.2M10.8 6.4v1.2M5.4 10.4c1.6 1.4 3.6 1.4 5.2 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>'),
  culture: svg('<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.4v3.8l2.6 1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  sport: svg('<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.8c2.2 2.4 3.3 5 3.3 6.2S10.2 11.8 8 14.2M8 1.8C5.8 4.2 4.7 6.8 4.7 8s1.1 3.8 3.3 6.2M2 6.2c2 .8 4 .8 6 .2 2 .6 4 .6 6-.2M2 9.8c2-.8 4-.8 6-.2 2 .6 4 .6 6 .2" fill="none" stroke="currentColor" stroke-width="1.4"/>'),
  food: svg('<path d="M3 2v5.2c0 .9.7 1.6 1.6 1.6h.8V14M5.4 2v4M7.2 2v4M11 2c-1.4 1.4-2 3-2 5.2 0 1.2.6 2 1.8 2V14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  hotel: svg('<path d="M1.8 13V3.2M1.8 9.2h12.4V13M14.2 9.2V7.4c0-1.4-1.1-2.4-2.5-2.4H7V9.2M4.3 5.6a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  temple: svg('<path d="M8 1.5l5.4 3.6v.8H2.6v-.8zM3.6 5.9V13M8 5.9V13M12.4 5.9V13M1.8 13.8h12.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  service: svg('<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.6v2.2M8 12.2v2.2M1.6 8h2.2M12.2 8h2.2M3.5 3.5l1.5 1.5M11 11l1.5 1.5M12.5 3.5L11 5M5 11l-1.5 1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
};

function meta(
  id: PoiCategoryId,
  label: string,
  shortLabel: string,
  color: string,
  icon: string,
  priority: number,
  maxHeight: number,
  layerKey: PoiLayerKey,
): PoiCategoryMeta {
  return { id, label, shortLabel, color, icon, priority, maxHeight, layerKey };
}

export const POI_CATEGORIES: Record<PoiCategoryId, PoiCategoryMeta> = {
  hospital: meta('hospital', 'Больница', 'Больница', '#b03a2e', ICONS.cross, 100, 5200, 'poiHospitals'),
  clinic: meta('clinic', 'Поликлиника / медцентр', 'Поликлиника', '#2471a3', ICONS.clinic, 90, 2300, 'poiClinics'),
  pharmacy: meta('pharmacy', 'Аптека', 'Аптека', '#1e8449', ICONS.pharmacy, 68, 1600, 'poiPharmacies'),
  police: meta('police', 'Полиция', 'Полиция', '#2c3e50', ICONS.shield, 96, 2600, 'poiPolice'),
  fire: meta('fire', 'Пожарная часть / спасатели', 'Пожарная', '#c0392b', ICONS.flame, 92, 2600, 'poiPolice'),
  shop: meta('shop', 'Магазин', 'Магазин', '#ca6f1e', ICONS.cart, 48, 1500, 'poiShops'),
  mall: meta('mall', 'Торговый центр', 'ТЦ', '#d35400', ICONS.mall, 82, 3400, 'poiShops'),
  market: meta('market', 'Рынок', 'Рынок', '#9a7d0a', ICONS.market, 84, 3000, 'poiMarkets'),
  school: meta('school', 'Школа', 'Школа', '#7d3c98', ICONS.school, 86, 2800, 'poiSchools'),
  kindergarten: meta('kindergarten', 'Детский сад', 'Детсад', '#9b59b6', ICONS.kindergarten, 66, 2000, 'poiSchools'),
  college: meta('college', 'Колледж / техникум', 'Колледж', '#884ea0', ICONS.book, 74, 2400, 'poiSchools'),
  university: meta('university', 'Университет', 'Вуз', '#6c3483', ICONS.book, 88, 4200, 'poiSchools'),
  library: meta('library', 'Библиотека', 'Библиотека', '#5b2c6f', ICONS.book, 62, 2000, 'poiSchools'),
  station: meta('station', 'Вокзал / железнодорожная станция', 'Вокзал', '#2e4053', ICONS.train, 97, 5000, 'poiOther'),
  post: meta('post', 'Почтовое отделение', 'Почта', '#1f618d', ICONS.mail, 72, 2000, 'poiOther'),
  bank: meta('bank', 'Банк', 'Банк', '#1a5276', ICONS.bank, 68, 1600, 'poiOther'),
  atm: meta('atm', 'Банкомат', 'Банкомат', '#2874a6', ICONS.atm, 30, 800, 'poiOther'),
  government: meta('government', 'Госучреждение / МФЦ', 'Госучреждение', '#566573', ICONS.gov, 80, 2600, 'poiOther'),
  museum: meta('museum', 'Музей', 'Музей', '#8e6e53', ICONS.museum, 80, 3000, 'poiOther'),
  theatre: meta('theatre', 'Театр', 'Театр', '#9c640c', ICONS.theatre, 82, 3000, 'poiOther'),
  culture: meta('culture', 'Культурный центр', 'Культура', '#a04000', ICONS.culture, 64, 2000, 'poiOther'),
  sport: meta('sport', 'Спортивный объект', 'Спорт', '#1e8449', ICONS.sport, 60, 2000, 'poiOther'),
  food: meta('food', 'Кафе / ресторан', 'Кафе', '#af601a', ICONS.food, 40, 900, 'poiOther'),
  hotel: meta('hotel', 'Гостиница', 'Отель', '#6e2c2c', ICONS.hotel, 56, 1800, 'poiOther'),
  religion: meta('religion', 'Храм / культовое сооружение', 'Храм', '#7e5109', ICONS.temple, 70, 2000, 'poiOther'),
  service: meta('service', 'Организация / офис', 'Организация', '#5d6d7e', ICONS.service, 24, 700, 'poiOther'),
};

export const POI_LAYER_LABELS: Record<PoiLayerKey, string> = {
  poiHospitals: 'Больницы',
  poiClinics: 'Поликлиники и медцентры',
  poiPharmacies: 'Аптеки',
  poiPolice: 'Полиция и службы безопасности',
  poiShops: 'Магазины и торговые центры',
  poiMarkets: 'Рынки',
  poiSchools: 'Школы и образование',
  poiOther: 'Другие учреждения',
};

const SHOP_CLASSES = new Set([
  'shop',
  'grocery',
  'supermarket',
  'alcohol_shop',
  'bakery',
  'butcher',
  'seafood',
  'deli',
  'florist',
  'clothing_store',
  'shoes',
  'jewelry',
  'furniture',
  'electronics',
  'mobile_phone',
  'hardware',
  'doityourself',
  'garden_centre',
  'toys',
  'books',
  'newsagent',
  'stationery',
  'gift',
  'pet',
  'bicycle',
  'sports',
  'cosmetics',
  'beauty',
  'hairdresser',
  'tobacco',
  'wine',
  'greengrocer',
  'convenience',
  'department_store',
  'kiosk',
  'variety_store',
  'houseware',
  'appliance',
  'travel_agency',
  'copyshop',
  'photo',
  'tailor',
  'dry_cleaning',
  'laundry',
]);

const CULTURE_CLASSES = new Set(['museum', 'theatre', 'cinema', 'arts_centre', 'art_gallery', 'music', 'music_school']);
const SPORT_CLASSES = new Set(['sports_centre', 'stadium', 'ice_rink', 'swimming', 'athletics', 'golf', 'gym', 'fitness_centre', 'sports_hall']);
const FOOD_CLASSES = new Set(['restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'beer', 'ice_cream', 'food_court', 'canteen']);
const SERVICE_CLASSES = new Set(['office', 'information', 'laundry', 'hairdresser', 'car', 'veterinary', 'recycling', 'toilets', 'fuel', 'charging_station']);

/**
 * Категория POI по реальным class/subclass OpenMapTiles. null — служебный/неинформативный POI
 * (ворота, парковка, урна, площадка, остановки — они обрабатываются отдельно).
 */
export function categorizePoi(cls: string, subclass: string, name?: string): PoiCategoryId | null {
  const c = cls.toLowerCase();
  const s = subclass.toLowerCase();
  if (!c) return null;

  if (c === 'hospital') return s === 'clinic' || s === 'dentist' || s === 'doctors' ? 'clinic' : 'hospital';
  if (c === 'doctors' || c === 'dentist' || c === 'dentistry') return 'clinic';
  if (c === 'pharmacy') return 'pharmacy';

  if (c === 'police' || c === 'prison') return 'police';
  if (c === 'fire_station' || c === 'fire' || c === 'rescue_station' || c === 'ambulance_station') return 'fire';

  if (c === 'marketplace' || c === 'market' || s === 'marketplace') return 'market';
  if (c === 'mall' || c === 'department_store' || (c === 'shop' && (s === 'mall' || s === 'department_store'))) return 'mall';
  if (SHOP_CLASSES.has(c)) return 'shop';

  if (c === 'school' || c === 'kindergarten' || c === 'college' || c === 'university' || c === 'library') {
    if (s === 'kindergarten' || c === 'kindergarten') return 'kindergarten';
    if (s === 'university' || c === 'university') return 'university';
    if (s === 'college' || c === 'college') return 'college';
    if (c === 'library' || s === 'library' || s === 'books') return 'library';
    return 'school';
  }

  if (c === 'railway') {
    if (s === 'station' || s === 'halt' || s === 'train_station' || s === 'stop') return 'station';
    if (s === 'tram_stop' || s === 'subway' || s === 'subway_entrance' || s === 'tram_entrance') return null;
    return null;
  }

  if (c === 'post' || c === 'post_office') return 'post';
  if (c === 'bank') return 'bank';
  if (c === 'atm') return 'atm';
  if (c === 'town_hall' || c === 'community_centre' || c === 'courthouse' || c === 'embassy' || c === 'government') return 'government';
  if (c === 'office' && (s === 'government' || s === 'diplomatic' || s === 'notary' || s === 'tax_advisor' || s === 'estate_agent')) return 'government';
  if (name && /(^|\s)мфц(\s|$)|мои документы/i.test(name)) return 'government';

  if (CULTURE_CLASSES.has(c)) {
    if (c === 'museum') return 'museum';
    if (c === 'theatre') return 'theatre';
    return 'culture';
  }
  if (c === 'theatre' || c === 'concert_hall' || c === 'cinema') return c === 'theatre' ? 'theatre' : 'culture';
  if (SPORT_CLASSES.has(c)) return 'sport';
  if (FOOD_CLASSES.has(c)) return 'food';
  if (c === 'lodging' || c === 'hotel' || c === 'hostel') return 'hotel';
  if (c === 'place_of_worship' || c === 'religion') return 'religion';
  if (SERVICE_CLASSES.has(c)) return 'service';
  return null;
}

/** Категория по строке вида "hospital/clinic" (как в BuildingInfo.poiClasses). */
export function categorizePoiClassString(classString: string, name?: string): PoiCategoryId | null {
  const [cls, sub = ''] = classString.split('/');
  return categorizePoi(cls, sub, name);
}

export interface InstitutionInfo {
  category: PoiCategoryId;
  meta: PoiCategoryMeta;
  /** Рекомендуемый оттенок фасада (процедурная стилизация реального здания с учреждением). */
  tint: string | null;
}

const INSTITUTION_TINT: Partial<Record<PoiCategoryId, string>> = {
  hospital: '#dfe6e8',
  clinic: '#dfe6e8',
  police: '#c8d0da',
  fire: '#d6cfc9',
  school: '#d9c7a3',
  kindergarten: '#d9c7a3',
  college: '#d2cbb8',
  university: '#d2cbb8',
  library: '#d2cbb8',
  station: '#ced5db',
  museum: '#d5c7b2',
  theatre: '#d5c7b2',
  market: '#cbb191',
  government: '#cfd3d6',
};

/** Наиболее значимое учреждение в здании по списку строк POI "cls/sub". */
export function institutionForClasses(poiClasses: readonly string[] | undefined, poiNames?: readonly string[]): InstitutionInfo | null {
  if (!poiClasses || !poiClasses.length) return null;
  let best: PoiCategoryMeta | null = null;
  for (const cs of poiClasses) {
    const cat = categorizePoiClassString(cs, poiNames?.find((n) => /мфц/i.test(n)));
    if (!cat) continue;
    const m = POI_CATEGORIES[cat];
    if (!best || m.priority > best.priority) best = m;
  }
  if (!best) return null;
  return { category: best.id, meta: best, tint: INSTITUTION_TINT[best.id] ?? null };
}
