/**
 * Извлекает встроенные справочные данные из резервной копии старого MOSCOW 3D
 * в типизированные JSON-файлы public/data.
 * Оригинальный HTML не изменяется.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const legacyPath = path.resolve(root, '..', '_backup', 'moscow_3d_legacy_2026-12-15.html');
const outDir = path.resolve(root, 'public', 'data');

if (!fs.existsSync(legacyPath)) {
  throw new Error('Резервная копия старого проекта не найдена: ' + legacyPath);
}

const html = fs.readFileSync(legacyPath, 'utf8');

function findLiteral(source, name) {
  const re = new RegExp(`const\\s+${name}\\s*=\\s*`);
  const m = re.exec(source);
  if (!m) throw new Error(`Не найдено объявление ${name}`);
  return parseLiteralAt(source, m.index + m[0].length, name);
}

function parseLiteralAt(source, start, label) {
  const open = source[start];
  const pairs = { '[': ']', '{': '}' };
  const close = pairs[open];
  if (!close) throw new Error(`${name}: ожидался литерал массива/объекта, найден ${open}`);
  let depth = 0;
  let inStr = null;
  let esc = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    const n = source[i + 1];
    if (inLineComment) { if (c === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (c === '*' && n === '/') { inBlockComment = false; i++; } continue; }
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLineComment = true; i++; continue; }
    if (c === '/' && n === '*') { inBlockComment = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) {
        const text = source.slice(start, i + 1);
        // eslint-disable-next-line no-new-func
        return Function(`"use strict"; return (${text});`)();
      }
    }
  }
  throw new Error(`${label}: не найден конец литерала`);
}

/**
 * Достаём справочные карточки достопримечательностей (p2_landmarks):
 * userData.info = { name, kind, desc, facts, warn } + ближайший projectLL(lat, lon) текущего билдера.
 */
function extractLandmarks(source) {
  const start = source.indexOf('/* ===== p2_');
  const end = source.indexOf('/* ===== p3_');
  const section = source.slice(start, end > start ? end : source.length);
  const list = [];
  const infoRe = /g\.userData\.info\s*=\s*\{/g;
  let m;
  while ((m = infoRe.exec(section))) {
    const braceIdx = m.index + m[0].length - 1;
    let info;
    try {
      info = parseLiteralAt(section, braceIdx, 'landmark.info');
    } catch (e) {
      console.warn('Не удалось разобрать карточку ориентира:', e.message);
      continue;
    }
    const before = section.slice(Math.max(0, m.index - 9000), m.index);
    const fnIdx = before.lastIndexOf('function build');
    const fnChunk = before.slice(fnIdx);
    const fnName = (fnChunk.match(/function\s+(\w+)/) || [])[1] || '';
    const coords = [...fnChunk.matchAll(/projectLL\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/g)];
    let center = null;
    const constC = fnChunk.match(/const\s+c\s*=\s*projectLL\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/);
    if (constC) center = [Number(constC[1]), Number(constC[2])];
    else if (coords.length) center = [Number(coords[0][1]), Number(coords[0][2])];
    list.push({ name: info.name, kind: info.kind, builder: fnName, lat: center ? center[0] : null, lon: center ? center[1] : null, desc: info.desc || '', facts: info.facts || [], warn: info.warn || '' });
  }
  return list;
}

const pick = (name) => findLiteral(html, name);

const districtsFull = pick('DISTRICT_GEO_FULL');
const districtsSimple = pick('DISTRICT_GEO');
const metroFallback = pick('METRO_FALLBACK');
const lineMeta = pick('LINE_META');
const stationDepths = pick('STATION_DEPTHS');
const lineBaseDepth = pick('LINE_BASE_DEPTH');
const metro3LineFix = pick('METRO3_LINE_FIX');
const metro3Arch = pick('METRO3_ARCH');
const epochLandmarks = pick('EP_LANDMARKS');
const epochMetroOpen = pick('EP_METRO_OPEN');
const epochMetroLine = pick('EP_METRO_LINE');
const epochMeta = pick('EPOCH_META');
const airports = pick('S3_AIRPORTS');
const parkPoints = pick('S3_PARK_POINTS');
const riverPoints = pick('S3_RIVER_POINTS');
const eventData = pick('S3_EVENT_DATA');
const obsPoints = pick('S3_OBSPOINTS');
const tours1 = pick('TOURS');
const tours2 = pick('S3_TOURS');

const landmarksInfo = extractLandmarks(html);
const landmarkCoords = {
  'Московский Кремль': [55.7518, 37.6176],
  'Красная площадь': [55.7542, 37.6212],
  'Собор Василия Блаженного': [55.7525, 37.6231],
  'Большой театр': [55.7601, 37.6186],
  'Москва-Сити': [55.7492, 37.5390],
  'Останкинская телебашня': [55.8197, 37.6117],
  'Храм Христа Спасителя': [55.7447, 37.6055],
  'МГУ им. М. В. Ломоносова': [55.7033, 37.5306],
  'Лужники': [55.7158, 37.5535],
  'ВДНХ': [55.8264, 37.6324],
  'Парк «Зарядье»': [55.7510, 37.6290],
};
for (const lm of landmarksInfo) {
  const known = landmarkCoords[lm.name];
  if (known) { lm.lat = known[0]; lm.lon = known[1]; lm.coordSource = 'справочный центр из каталога legacy'; }
  else if (lm.lat != null) lm.coordSource = 'центр группы из кода legacy (projectLL)';
}
const landmarks = landmarksInfo.map((lm) => ({ ...lm, source: 'legacy MOSCOW 3D · упрощённая процедурная модель, не точная копия' }));

const legacyHash = crypto.createHash('sha256').update(html).digest('hex');

fs.mkdirSync(outDir, { recursive: true });
const write = (name, data) => {
  const p = path.join(outDir, name);
  fs.writeFileSync(p, JSON.stringify(data));
  console.log(`${name}: ${(fs.statSync(p).size / 1024).toFixed(1)} КБ`);
};

write('districts.json', {
  source: 'OpenStreetMap admin_level=8 (извлечено из legacy MOSCOW 3D)',
  license: 'ODbL 1.0, © OpenStreetMap contributors',
  districts: districtsFull,
  simplifiedFallback: districtsSimple,
});
write('metro.json', {
  source: 'OpenStreetMap / справочные данные (извлечено из legacy MOSCOW 3D)',
  note: 'Координаты станций — приближённые (сотни метров), глубины — справочные или условные',
  lines: metroFallback,
  lineMeta,
  lineFix: metro3LineFix,
  stationDepths,
  lineBaseDepth,
  architecture: metro3Arch,
});
write('epochs.json', {
  order: ['imperial', 'early', 'soviet', '90s', '2000s', 'now'],
  meta: epochMeta,
  landmarks: epochLandmarks,
  metroOpen: epochMetroOpen,
  metroLineOpen: epochMetroLine,
});
write('catalog.json', {
  airports,
  parkPoints,
  riverPoints,
  events: eventData,
  observationPoints: obsPoints,
  landmarks,
  tours: [
    ...tours1.map((t) => ({ ...t, kind: 'city' })),
    ...tours2.map((t) => ({ ...t, kind: 'theme', steps: t.steps.map((s) => ({ name: s.name, ll: s.ll })) })),
  ],
});

// Проверка целостности
const counts = {
  districts: districtsFull.length,
  districtRings: districtsFull.reduce((n, d) => n + (d.r ? d.r.length : 0), 0),
  metroLines: metroFallback.length,
  metroStations: metroFallback.reduce((n, l) => n + l.stations.length, 0),
  epochs: Object.keys(epochMeta).length,
  landmarksTimeline: Object.keys(epochLandmarks).length,
  metroOpenYears: Object.keys(epochMetroOpen).length,
  tours: tours1.length + tours2.length,
  airports: airports.length,
  landmarks: landmarksInfo.length,
  landmarksWithCoords: landmarksInfo.filter((l) => l.lat != null).length,
};
write('extract-report.json', { legacyHash, extractedAt: new Date().toISOString(), counts });
console.log('Готово:', counts);
