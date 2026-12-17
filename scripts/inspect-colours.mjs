import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
const colours = new Map();
const heightsMissing = { total: 0, noH: 0, zeroH: 0, noMin: 0 };
for (const [tx, ty] of [[9904, 5121], [9900, 5122], [9904, 5115], [9892, 5114], [9900, 5125]]) {
  const url = tpl.replace('{z}', 14).replace('{x}', tx).replace('{y}', ty);
  const vt = new VectorTile(new PbfReader(new Uint8Array(await (await fetch(url)).arrayBuffer())));
  const b = vt.layers.building;
  if (!b) continue;
  for (let i = 0; i < b.length; i++) {
    const p = b.feature(i).properties;
    heightsMissing.total++;
    if (p.render_height == null) heightsMissing.noH++;
    else if (Number(p.render_height) === 0) heightsMissing.zeroH++;
    if (p.render_min_height == null) heightsMissing.noMin++;
    if (p.colour != null) colours.set(String(p.colour), (colours.get(String(p.colour)) || 0) + 1);
  }
  // other layers keys
  if (tx === 9904 && ty === 5115) {
    for (const ln of ['water', 'waterway', 'landcover', 'landuse', 'park', 'water_name', 'transportation_name', 'poi', 'housenumber', 'place']) {
      const l = vt.layers[ln];
      if (!l) continue;
      const f = l.feature(0);
      console.log(`\n[${ln}] len=${l.length} extent=${l.extent} keys=${Object.keys(f.properties).join(',')} sample=${JSON.stringify(f.properties).slice(0, 260)} type=${f.type}`);
    }
  }
}
console.log('\nheights stats:', JSON.stringify(heightsMissing));
const arr = [...colours.entries()].sort((a, b) => b[1] - a[1]);
console.log('unique colours:', arr.length);
console.log('non-hex colours:', arr.filter(([k]) => !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(k)).slice(0, 60).map(([k, v]) => `${k}:${v}`).join(' | '));
console.log('top hex:', arr.filter(([k]) => /^#/.test(k)).slice(0, 12).map(([k, v]) => `${k}:${v}`).join(' '));
