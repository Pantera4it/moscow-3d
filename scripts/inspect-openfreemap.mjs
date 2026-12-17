/**
 * Исследование актуального TileJSON и структуры MVT-тайлов OpenFreeMap.
 * Запуск: node scripts/inspect-openfreemap.mjs
 * Используется только для разработки/документирования (в рантайме приложение
 * само запрашивает TileJSON и декодирует тайлы в Web Worker).
 */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const UA = { 'User-Agent': 'moscow-3d-research/0.2' };

function tileXY(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

const tjRes = await fetch('https://tiles.openfreemap.org/planet', { headers: UA });
const tj = await tjRes.json();
console.log(`TileJSON status=${tjRes.status} version=${tj.version} minzoom=${tj.minzoom} maxzoom=${tj.maxzoom}`);
console.log('tiles:', JSON.stringify(tj.tiles));
console.log('attribution:', tj.attribution);
console.log('\n=== vector_layers ===');
for (const l of tj.vector_layers) {
  console.log(`\n[${l.id}] minzoom=${l.minzoom} maxzoom=${l.maxzoom}`);
  console.log('  fields:', JSON.stringify(l.fields));
}

const tpl = tj.tiles[0];
async function fetchTile(z, x, y) {
  const url = tpl.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const t0 = performance.now();
  const res = await fetch(url, { headers: UA });
  const ms = Math.round(performance.now() - t0);
  const buf = new Uint8Array(await res.arrayBuffer());
  return { res, url, buf, ms };
}

function stats(tile) {
  const out = {};
  const vt = new VectorTile(new PbfReader(tile.buf));
  for (const [name, layer] of Object.entries(vt.layers)) {
    const types = [0, 0, 0, 0];
    const keys = new Set();
    const classes = new Map();
    const vals = new Map();
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      types[f.type]++;
      for (const [k, v] of Object.entries(f.properties)) {
        keys.add(k);
        if (k === 'class' || k === 'subclass' || k === 'type' || k === 'brunnel' || k === 'colour') {
          const m = vals.get(k) ?? new Map();
          const s = String(v);
          if (m.size < 40) m.set(s, (m.get(s) ?? 0) + 1);
          vals.set(k, m);
        }
      }
      const cls = `${f.properties.class ?? ''}/${f.properties.subclass ?? ''}`;
      if (layer.length && f.properties.class !== undefined) classes.set(cls, (classes.get(cls) ?? 0) + 1);
    }
    out[name] = { n: layer.length, extent: layer.extent, types, keys: [...keys], classes, vals };
  }
  return out;
}

const z = 14;
const [cx, cy] = tileXY(37.6173, 55.7558, z);
console.log(`\n=== Детальный анализ тайла z${z} x${cx} y${cy} (центр Москвы) ===`);
const tile = await fetchTile(z, cx, cy);
console.log(`status=${tile.res.status} bytes=${tile.buf.length} ms=${tile.ms} cache=${tile.res.headers.get('cache-control')} cors=${tile.res.headers.get('access-control-allow-origin')} enc=${tile.res.headers.get('content-encoding')}`);
const st = stats(tile);
for (const [name, s] of Object.entries(st)) {
  console.log(`\n[${name}] n=${s.n} extent=${s.extent} point/line/poly=${s.types[1]}/${s.types[2]}/${s.types[3]}`);
  console.log('  keys:', s.keys.join(', ').slice(0, 700));
  for (const [k, m] of s.vals) console.log(`  ${k}:`, [...m.entries()].map(([a, b]) => `${a}:${b}`).join(', ').slice(0, 600));
}

// Building specifics: heights, colour, hide_3d, geometry sizes
{
  const vt = new VectorTile(new PbfReader(tile.buf));
  const b = vt.layers.building;
  let minH = Infinity, maxH = -Infinity, hSum = 0, noColor = 0, hide = 0, minHmin = Infinity, minHmax = 0;
  const hist = new Map();
  for (let i = 0; i < b.length; i++) {
    const p = b.feature(i).properties;
    const h = Number(p.render_height);
    const mh = Number(p.render_min_height ?? 0);
    if (Number.isFinite(h)) { minH = Math.min(minH, h); maxH = Math.max(maxH, h); hSum += h; const bucket = Math.floor(h / 5) * 5; hist.set(bucket, (hist.get(bucket) ?? 0) + 1); }
    if (!p.colour) noColor++;
    if (p.hide_3d) hide++;
    minHmin = Math.min(minHmin, mh); minHmax = Math.max(minHmax, mh);
  }
  console.log(`\nbuilding: n=${b.length} height min=${minH} max=${maxH} avg=${(hSum / b.length).toFixed(1)} noColour=${noColor} hide3d=${hide} min_height=${minHmin}..${minHmax}`);
  console.log('building height histogram (5m buckets):', [...hist.entries()].sort((a, b2) => a[0] - b2[0]).map(([k, v]) => `${k}-${k + 4}:${v}`).join(', '));
}

// z13 building feature inspection
{
  const [x13, y13] = tileXY(37.6173, 55.7558, 13);
  const t13 = await fetchTile(13, x13, y13);
  const vt = new VectorTile(new PbfReader(t13.buf));
  const b = vt.layers.building;
  console.log(`\nz13 building tile ${x13},${y13}: n=${b?.length ?? 0}`);
  if (b && b.length) {
    for (let i = 0; i < Math.min(3, b.length); i++) {
      const f = b.feature(i);
      console.log(`  #${i} id=${f.id} type=${f.type} props=${JSON.stringify(f.properties)} geomRings=${f.loadGeometry().length}`);
    }
  }
}

// z15 / z16 check (maxzoom is 14)
for (const zz of [15, 16]) {
  const [x, y] = tileXY(37.6173, 55.7558, zz);
  const url = tpl.replace('{z}', String(zz)).replace('{x}', String(x)).replace('{y}', String(y));
  const res = await fetch(url, { headers: UA });
  const text = await res.text();
  console.log(`z${zz} ${x},${y}: status=${res.status} ct=${res.headers.get('content-type')} body=${text.slice(0, 120).replace(/\s+/g, ' ')}`);
}

// Sample around Moscow: several tiles across the city to estimate building counts / coverage
console.log('\n=== Выборка тайлов z14 по Москве ===');
const points = [
  ['Кремль', 55.7518, 37.6176],
  ['ВДНХ', 55.826, 37.637],
  ['МГУ', 55.703, 37.53],
  ['Сити', 55.749, 37.539],
  ['Лужники', 55.715, 37.553],
  ['Останкино', 55.82, 37.61],
  ['Ясенево', 55.606, 37.533],
  ['Митино', 55.845, 37.36],
  ['Новокосино', 55.745, 37.86],
  ['Бутово', 55.54, 37.53],
  ['Зеленоград', 55.99, 37.2],
  ['Коммунарка', 55.57, 37.47],
  ['Химки', 55.89, 37.44],
  ['Одинцово', 55.68, 37.28],
];
const seen = new Set();
let totalBuildings = 0;
for (const [name, lat, lon] of points) {
  const [x, y] = tileXY(lon, lat, 14);
  const key = `${x},${y}`;
  if (seen.has(key)) { console.log(`${name}: ${key} (уже в выборке)`); continue; }
  seen.add(key);
  const t = await fetchTile(14, x, y);
  if (t.res.status !== 200) { console.log(`${name}: ${key} status=${t.res.status}`); continue; }
  const v = new VectorTile(new PbfReader(t.buf));
  const nb = v.layers.building?.length ?? 0;
  totalBuildings += nb;
  console.log(`${name}: z14 ${key} bytes=${t.buf.length} ms=${t.ms} layers=${Object.keys(v.layers).length} building=${nb} water=${v.layers.water?.length ?? 0} park=${v.layers.park?.length ?? 0} transport=${v.layers.transportation?.length ?? 0}`);
}
console.log(`Всего зданий в выборке (${seen.size} тайлов): ${totalBuildings}`);
