import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
const cache = new Map();
async function getTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) return cache.get(key);
  const url = tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url);
  const buf = new Uint8Array(await res.arrayBuffer());
  const p = res.status === 200 && buf.length ? new VectorTile(new PbfReader(buf)) : null;
  cache.set(key, p);
  return p;
}
function tileXY(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}
function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  return a / 2;
}

// 1. Overshoot and duplicates across central tiles
const z = 14;
const cx = 9904, cy = 5121;
const tiles = {};
for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) tiles[`${cx + dx},${cy + dy}`] = await getTile(z, cx + dx, cy + dy);
{
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  const occ = new Map();
  const overshoots = [];
  for (const [k, vt] of Object.entries(tiles)) {
    const b = vt.layers.building;
    if (!b) continue;
    for (let i = 0; i < b.length; i++) {
      const f = b.feature(i);
      const rings = f.loadGeometry();
      let fminX = 1e9, fmaxX = -1e9, fminY = 1e9, fmaxY = -1e9;
      for (const r of rings) for (const p of r) { fminX = Math.min(fminX, p.x); fmaxX = Math.max(fmaxX, p.x); fminY = Math.min(fminY, p.y); fmaxY = Math.max(fmaxY, p.y); }
      minX = Math.min(minX, fminX); maxX = Math.max(maxX, fmaxX); minY = Math.min(minY, fminY); maxY = Math.max(maxY, fmaxY);
      if (fminX < -64 || fmaxX > 4160 || fminY < -64 || fmaxY > 4160) overshoots.push({ k, id: f.id, fminX, fmaxX, fminY, fmaxY });
      if (!occ.has(f.id)) occ.set(f.id, []);
      occ.get(f.id).push({ k, rings: rings.length, area: Math.abs(ringArea(rings[0])) / (4096 * 4096), fminX, fmaxX, fminY, fmaxY, h: f.properties.render_height });
    }
  }
  console.log('building vertex bounds across 3x3 tiles: x', minX, '..', maxX, 'y', minY, '..', maxY, '(tile units, extent 4096; buffer 64 => -64..4160)');
  console.log('features beyond 64-unit buffer:', overshoots.length, JSON.stringify(overshoots.slice(0, 8)));
  const dups = [...occ.entries()].filter(([, v]) => v.length > 1);
  console.log(`unique building ids: ${occ.size}, ids in >1 tile: ${dups.length}`);
  // For duplicates: check whether geometry identical (same area & bounds shifted by 4096) → full geometry present in both
  let identicalFull = 0, clipped = 0, examples = [];
  for (const [id, list] of dups) {
    const a = list[0];
    // compare first feature relative to own tile origin: if geometry full and identical, areas approximately equal and no edge touching boundary
    const touches = list.some((e) => e.fminX < 0 || e.fmaxX > 4096 || e.fminY < 0 || e.fmaxY > 4096);
    const areas = list.map((e) => e.area);
    const sameArea = Math.max(...areas) / Math.min(...areas) < 1.03;
    if (touches) clipped++;
    if (sameArea && !touches) identicalFull++;
    if (examples.length < 6) examples.push({ id, list: list.map((e) => ({ k: e.k, area: +(e.area * 1e6).toFixed(1), touch: e.fminX < 0 || e.fmaxX > 4096 || e.fminY < 0 || e.fmaxY > 4096, h: e.h })) });
  }
  console.log(`duplicates: identicalFull=${identicalFull}, touchBoundary=${clipped}`);
  console.log('dup examples:', JSON.stringify(examples, null, 1).slice(0, 1800));
}

// 2. hide_3d and height stats in center tile
{
  const vt = tiles['9904,5121'];
  const b = vt.layers.building;
  let hide = 0, hideWithParts = 0; const hideInfo = [];
  for (let i = 0; i < b.length; i++) {
    const f = b.feature(i);
    if (f.properties.hide_3d) { hide++; if (hideInfo.length < 8) hideInfo.push({ id: f.id, h: f.properties.render_height, mh: f.properties.render_min_height }); }
    if ((f.properties.render_min_height ?? 0) > 0) hideWithParts++;
  }
  console.log(`\ncenter tile: hide_3d=${hide}, features with min_height>0 (building parts)=${hideWithParts}`);
  console.log('hide examples:', JSON.stringify(hideInfo));
  // stroke/colour family
  let stroke = 0;
  for (let i = 0; i < b.length; i++) { const c = b.feature(i).properties.colour || ''; if (c.includes(';')) stroke++; }
  console.log('colour with ";" (stroked in OMT):', stroke);
}

// 3. Known buildings heights
console.log('\n=== Известные здания: render_height ===');
const known = [
  ['ГУМ', 55.7547, 37.6215],
  ['Большой театр', 55.7601, 37.6186],
  ['МГУ главный корпус', 55.7033, 37.5306],
  ['Башня Федерация', 55.7497, 37.5377],
  ['Останкинская башня', 55.8197, 37.6117],
  ['Храм Христа Спасителя', 55.7447, 37.6055],
  ['Сталинская высотка МИД', 55.7460, 37.5840],
  ['ЖК на Тверской', 55.7640, 37.6050],
];
for (const [name, lat, lon] of known) {
  const [tx, ty] = tileXY(lon, lat, 14);
  const vt = await getTile(14, tx, ty);
  const n = 2 ** 14;
  const lx = (((lon + 180) / 360) * n - tx) * 4096;
  const latRad = (lat * Math.PI) / 180;
  const wy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const ly = (wy - ty) * 4096;
  const b = vt.layers.building;
  let found = null;
  if (b) {
    for (let i = 0; i < b.length; i++) {
      const f = b.feature(i);
      const rings = f.loadGeometry();
      const outer = rings[0];
      // point in ring (ray)
      let inside = false;
      for (let a = 0, c = outer.length - 1; a < outer.length; c = a++) {
        const xi = outer[a].x, yi = outer[a].y, xj = outer[c].x, yj = outer[c].y;
        if (yi > ly !== yj > ly && lx < ((xj - xi) * (ly - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) { found = { id: f.id, props: f.properties, ringPts: outer.length }; break; }
    }
  }
  console.log(`${name}: tile ${tx},${ty} local ${lx.toFixed(0)},${ly.toFixed(0)} →`, found ? JSON.stringify(found) : 'не найден в центре (возможно, контур рядом)');
  // nearest buildings with height>25 in tile
  if (b) {
    let best = null, bestD = 1e9;
    for (let i = 0; i < b.length; i++) {
      const f = b.feature(i);
      const d = Math.hypot(f.loadGeometry().flat().reduce((s, p) => s + p.x, 0) / 15 - lx, 0);
    }
  }
}

// 4. Class stats across several tiles
console.log('\n=== Классы transportation / landcover / landuse / park / water / waterway (несколько тайлов) ===');
const samplePts = [[55.7518, 37.6176], [55.7547, 37.6215], [55.7601, 37.6186], [55.7033, 37.5306], [55.7497, 37.5377], [55.826, 37.637], [55.606, 37.533], [55.715, 37.553], [55.845, 37.36], [55.745, 37.86]];
const combos = { transportation: new Map(), 'transportation:poly': new Map(), brunnel: new Map(), layer: new Map(), landcover: new Map(), landuse: new Map(), park: new Map(), water: new Map(), waterway: new Map() };
const keysSeen = { transportation: new Set(), waterway: new Set(), waterName: new Set() };
const waterNames = new Set(), parkNames = new Set();
for (const [lat, lon] of samplePts) {
  const [tx, ty] = tileXY(lon, lat, 14);
  const vt = await getTile(14, tx, ty);
  if (!vt) continue;
  const inc = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  const t = vt.layers.transportation;
  if (t) for (let i = 0; i < t.length; i++) {
    const f = t.feature(i); const p = f.properties;
    for (const k of Object.keys(p)) keysSeen.transportation.add(k);
    const k = `${p.class ?? ''}/${p.subclass ?? ''}/${p.brunnel ?? '-'}`;
    inc(f.type === 3 ? combos['transportation:poly'] : combos.transportation, k);
    if (p.brunnel) inc(combos.brunnel, p.brunnel);
    inc(combos.layer, `${p.layer ?? 'нет'}`);
  }
  const lc = vt.layers.landcover;
  if (lc) for (let i = 0; i < lc.length; i++) { const p = lc.feature(i).properties; inc(combos.landcover, `${p.class}/${p.subclass}`); }
  const lu = vt.layers.landuse;
  if (lu) for (let i = 0; i < lu.length; i++) { const p = lu.feature(i).properties; inc(combos.landuse, `${p.class}`); }
  const pk = vt.layers.park;
  if (pk) for (let i = 0; i < pk.length; i++) { const f = pk.feature(i); const p = f.properties; inc(combos.park, `${p.class}${f.type === 3 ? '/poly' : '/pt'}`); if (p.name) parkNames.add(p.name); }
  const w = vt.layers.water;
  if (w) for (let i = 0; i < w.length; i++) { const p = w.feature(i).properties; inc(combos.water, `${p.class}/${p.brunnel ?? '-'}/${p.intermittent ?? 0}`); }
  const ww = vt.layers.waterway;
  if (ww) for (let i = 0; i < ww.length; i++) { const p = ww.feature(i).properties; for (const k of Object.keys(p)) keysSeen.waterway.add(k); inc(combos.waterway, `${p.class}/${p.brunnel ?? '-'}`); }
  const wn = vt.layers.water_name;
  if (wn) for (let i = 0; i < wn.length; i++) { const p = wn.feature(i).properties; if (p.name) waterNames.add(`${p.name} [${p.class}]`); }
}
for (const [name, m] of Object.entries(combos)) {
  console.log(`\n[${name}]`, [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(', ').slice(0, 1400));
}
console.log('\ntransportation keys:', [...keysSeen.transportation].join(', '));
console.log('waterway keys:', [...keysSeen.waterway].join(', '));
console.log('water names sample:', [...waterNames].slice(0, 25).join(' | '));
console.log('park names sample:', [...parkNames].slice(0, 25).join(' | '));
