import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import fs from 'node:fs';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
for (const [z, x, y] of [[14, 9900, 5139], [14, 9904, 5115], [14, 9892, 5114]]) {
  const url = tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const vt = new VectorTile(new PbfReader(buf));
  console.log(`\n${z}/${x}/${y} bytes=${buf.length}`);
  for (const [n, l] of Object.entries(vt.layers)) console.log(`  ${n}: ${l.length}`);
  if (x === 9900 && y === 5139) {
    fs.mkdirSync('src/city/__fixtures__', { recursive: true });
    fs.writeFileSync('src/city/__fixtures__/tile-z14-x9900-y5139.pbf', buf);
    console.log('  saved fixture');
  }
}
