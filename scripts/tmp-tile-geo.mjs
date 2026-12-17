import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
const z = 14, x = 9904, y = 5121;
const url = tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
const res = await fetch(url);
console.log('url', url, 'status', res.status, 'len', res.headers.get('content-length'), 'etag', res.headers.get('etag'), 'last-modified', res.headers.get('last-modified'));
const buf = new Uint8Array(await res.arrayBuffer());
const vt = new VectorTile(new PbfReader(buf));
for (const layerName of ['place', 'water_name', 'transportation_name', 'park', 'poi']) {
  const l = vt.layers[layerName];
  if (!l) continue;
  const names = [];
  for (let i = 0; i < l.length; i++) {
    const p = l.feature(i).properties;
    if (p.name) names.push(p.name);
  }
  console.log(layerName, names.length, [...new Set(names)].slice(0, 25).join(' | '));
}
const b = vt.layers.building;
const f = b.feature(0);
const geom = f.loadGeometry();
const n = 2 ** z;
const lon = ((x + geom[0][0].x / b.extent) / n) * 360 - 180;
const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + geom[0][0].y / b.extent)) / n)));
console.log('feature0 id', f.id, 'props', f.properties, 'first pt', geom[0][0], 'lon', lon.toFixed(6), 'lat', (latRad * 180 / Math.PI).toFixed(6));
// find IDs of some buildings and compare with OSM API coords
for (const idx of [0, 50, 100, 200, 300, 400, 500, 600]) {
  const ft = b.feature(idx);
  console.log('bld', ft.id, JSON.stringify(ft.properties), 'rings', ft.loadGeometry().length, 'pts', ft.loadGeometry()[0].length);
}
// OSM API test: does the way actually exist and where
for (const id of [b.feature(0).id, b.feature(300).id]) {
  const r = await fetch(`https://api.openstreetmap.org/api/0.6/way/${id}.json`, { headers: { 'User-Agent': 'moscow-3d-research/0.1' } });
  const t = await r.text();
  console.log(`\nway/${id}.json status ${r.status}:`, t.slice(0, 600));
  await new Promise((r) => setTimeout(r, 400));
}
