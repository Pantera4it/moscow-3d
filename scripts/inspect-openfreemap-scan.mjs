import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const template = tj.tiles[0];
function tileXY(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}
async function getTile(z, x, y) {
  const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url);
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  return new VectorTile(new PbfReader(buf));
}
for (const z of [13, 14]) {
  const [cx, cy] = tileXY(37.6173, 55.7558, z);
  console.log(`\n=== z${z} center tile ${cx},${cy} ===`);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const t = await getTile(z, cx + dx, cy + dy);
      if (!t) { console.log(`${cx + dx},${cy + dy}: fetch failed`); continue; }
      const b = t.layers.building?.length ?? 0;
      const w = t.layers.water?.length ?? 0;
      const r = t.layers.transportation?.length ?? 0;
      const bytes = 0;
      console.log(`${cx + dx},${cy + dy}: building=${b} water=${w} transport=${r} layers=${Object.keys(t.layers).length}`);
    }
  }
}
