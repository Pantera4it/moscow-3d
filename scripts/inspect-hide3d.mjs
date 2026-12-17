import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
function tileXY(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}
for (const [name, lat, lon, tx, ty] of [['Сити', 55.7497, 37.5377, 9900, 5122], ['ГУМ', 55.7547, 37.6215, 9904, 5121], ['МГУ', 55.7033, 37.5306, 9900, 5125]]) {
  const url = tpl.replace('{z}', 14).replace('{x}', tx).replace('{y}', ty);
  const vt = new VectorTile(new PbfReader(new Uint8Array(await (await fetch(url)).arrayBuffer())));
  const b = vt.layers.building;
  console.log(`\n=== ${name} tile ${tx},${ty}: buildings=${b?.length ?? 0}`);
  if (!b) continue;
  const hs = [];
  let maxH = 0, maxInfo = null;
  for (let i = 0; i < b.length; i++) {
    const f = b.feature(i); const p = f.properties;
    const h = Number(p.render_height ?? 0), mh = Number(p.render_min_height ?? 0);
    if (h > maxH) { maxH = h; maxInfo = { id: f.id, h, mh, hide: !!p.hide_3d, colour: p.colour, pts: f.loadGeometry()[0].length }; }
    if (h >= 60) hs.push(`${f.id}: h=${h} mh=${mh} hide=${p.hide_3d ? 1 : 0} pts=${f.loadGeometry()[0].length}`);
  }
  console.log('max:', JSON.stringify(maxInfo), 'count h>=60:', hs.length);
  console.log(hs.slice(0, 14).join('\n'));
  // how many hide_3d have parts overlapping? count hide_3d with height >= 20
  let hideHi = 0, parts = 0, partsHi = 0;
  for (let i = 0; i < b.length; i++) {
    const f = b.feature(i); const p = f.properties;
    const h = Number(p.render_height ?? 0), mh = Number(p.render_min_height ?? 0);
    if (p.hide_3d && h >= 20) hideHi++;
    if (mh > 0) { parts++; if (h >= 20) partsHi++; }
  }
  console.log(`hide_3d & h>=20: ${hideHi}; parts(minH>0): ${parts}, of them h>=20: ${partsHi}`);
}
