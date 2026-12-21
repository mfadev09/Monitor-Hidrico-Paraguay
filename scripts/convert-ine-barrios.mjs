import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const SHP_PATH = path.resolve('INE/BARLOC_PARAGUAY_2024.shp');
const DBF_PATH = path.resolve('INE/BARLOC_PARAGUAY_2024.dbf');
const OUT_PATH = path.resolve('data/ine_barrios_2024.geojson.gz');
const SIMPLIFY_EPSILON = 0.00012; // ~13 m in Paraguay latitudes

// WGS84 ellipsoid + UTM Zone 21S parameters
const A = 6378137.0;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const K0 = 0.9996;
const LON0_RAD = (-57.0 * Math.PI) / 180;
const FALSE_EASTING = 500000.0;
const FALSE_NORTHING = 10000000.0;

function utm21sToWgs84(easting, northing) {
  const x = easting - FALSE_EASTING;
  const y = northing - FALSE_NORTHING;
  const m = y / K0;
  const mu =
    m /
    (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 * E2 * E2) / 256));

  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * Math.pow(e1, 3)) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * Math.pow(e1, 4)) / 32) * Math.sin(4 * mu) +
    ((151 * Math.pow(e1, 3)) / 96) * Math.sin(6 * mu) +
    ((1097 * Math.pow(e1, 4)) / 512) * Math.sin(8 * mu);

  const sinP = Math.sin(phi1);
  const cosP = Math.cos(phi1);
  const tanP = Math.tan(phi1);
  const n1 = A / Math.sqrt(1 - E2 * sinP * sinP);
  const t1 = tanP * tanP;
  const c1 = EP2 * cosP * cosP;
  const r1 = (A * (1 - E2)) / Math.pow(1 - E2 * sinP * sinP, 1.5);
  const d = x / (n1 * K0);

  const latRad =
    phi1 -
    ((n1 * tanP) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * Math.pow(d, 4)) /
          24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) *
          Math.pow(d, 6)) /
          720);

  const lonRad =
    LON0_RAD +
    (d -
      ((1 + 2 * t1 + c1) * Math.pow(d, 3)) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) *
        Math.pow(d, 5)) /
        120) /
      cosP;

  const lon = Math.round((lonRad * 180) / Math.PI * 1e5) / 1e5;
  const lat = Math.round((latRad * 180) / Math.PI * 1e5) / 1e5;
  return [lon, lat];
}

function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  }
  return sum;
}

function pointSegDistSq(pt, a, b) {
  let x = a[0];
  let y = a[1];
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((pt[0] - x) * dx + (pt[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = pt[0] - x;
  dy = pt[1] - y;
  return dx * dx + dy * dy;
}

function rdpStep(pts, first, last, sqEps, kept) {
  let maxDist = sqEps;
  let index = -1;
  for (let i = first + 1; i < last; i++) {
    const d = pointSegDistSq(pts[i], pts[first], pts[last]);
    if (d > maxDist) {
      index = i;
      maxDist = d;
    }
  }
  if (index !== -1) {
    if (index - first > 1) rdpStep(pts, first, index, sqEps, kept);
    kept.push(pts[index]);
    if (last - index > 1) rdpStep(pts, index, last, sqEps, kept);
  }
}

function simplifyRing(ring, epsilon) {
  if (ring.length <= 6) return ring;
  const sqEps = epsilon * epsilon;
  const last = ring.length - 1;
  const kept = [ring[0]];
  rdpStep(ring, 0, last, sqEps, kept);
  kept.push(ring[last]);
  if (kept.length < 4) return ring;
  return kept;
}

function readDbf(dbfBuf) {
  const numRecs = dbfBuf.readUInt32LE(4);
  const hdrLen = dbfBuf.readUInt16LE(8);
  const recLen = dbfBuf.readUInt16LE(10);
  const fields = [];
  for (let off = 32; off < hdrLen - 1; off += 32) {
    if (dbfBuf[off] === 0x0d) break;
    fields.push({
      name: dbfBuf.slice(off, off + 11).toString('ascii').replace(/\0/g, ''),
      len: dbfBuf[off + 16],
    });
  }

  const rows = [];
  for (let i = 0; i < numRecs; i++) {
    let pos = hdrLen + i * recLen + 1;
    const row = {};
    for (const f of fields) {
      row[f.name] = dbfBuf.slice(pos, pos + f.len).toString('utf8').trim();
      pos += f.len;
    }
    rows.push(row);
  }
  return rows;
}

function parsePolygonRecord(shpBuf, offset) {
  const shapeType = shpBuf.readInt32LE(offset);
  if (shapeType === 0) return null;
  if (shapeType !== 5) {
    throw new Error(`Unsupported shapeType ${shapeType}`);
  }
  const numParts = shpBuf.readInt32LE(offset + 36);
  const numPoints = shpBuf.readInt32LE(offset + 40);
  const parts = [];
  for (let i = 0; i < numParts; i++) {
    parts.push(shpBuf.readInt32LE(offset + 44 + i * 4));
  }
  const pointsStart = offset + 44 + numParts * 4;
  const rings = [];
  for (let p = 0; p < numParts; p++) {
    const startIdx = parts[p];
    const endIdx = p + 1 < numParts ? parts[p + 1] : numPoints;
    const ring = [];
    for (let idx = startIdx; idx < endIdx; idx++) {
      const ptOff = pointsStart + idx * 16;
      const e = shpBuf.readDoubleLE(ptOff);
      const n = shpBuf.readDoubleLE(ptOff + 8);
      const pt = utm21sToWgs84(e, n);
      const prev = ring[ring.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
        ring.push(pt);
      }
    }
    if (ring.length >= 4) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
      }
      const simplified = simplifyRing(ring, SIMPLIFY_EPSILON);
      rings.push(simplified);
    }
  }

  if (rings.length === 0) return null;

  // In Shapefile spec, outer rings are clockwise (signedArea > 0 in lon/lat shoelace)
  const polygons = [];
  let currentPoly = null;
  for (const ring of rings) {
    if (signedArea(ring) >= 0 || !currentPoly) {
      currentPoly = [ring];
      polygons.push(currentPoly);
    } else {
      currentPoly.push(ring);
    }
  }

  if (polygons.length === 1) {
    return {type: 'Polygon', coordinates: polygons[0]};
  }
  return {type: 'MultiPolygon', coordinates: polygons};
}

function main() {
  const shpBuf = fs.readFileSync(SHP_PATH);
  const dbfBuf = fs.readFileSync(DBF_PATH);
  const rows = readDbf(dbfBuf);

  const features = [];
  let offset = 100;
  let recIdx = 0;

  while (offset + 8 <= shpBuf.length) {
    const contentLenWords = shpBuf.readInt32BE(offset + 4);
    const contentBytes = contentLenWords * 2;
    const geometry = parsePolygonRecord(shpBuf, offset + 8);
    const row = rows[recIdx] || {};

    if (geometry) {
      features.push({
        type: 'Feature',
        properties: {
          claveBar: row.CLAVE_BAR || '',
          claveDist: row.CLAVE || '',
          dpto: row.DPTO_DESC || '',
          distrito: row.DIST_DESC_ || '',
          barrio: row.BARLO_DESC || '',
          area: row.AREA || '',
        },
        geometry,
      });
    }

    offset += 8 + contentBytes;
    recIdx++;
  }

  fs.mkdirSync(path.dirname(OUT_PATH), {recursive: true});
  const fc = {type: 'FeatureCollection', features};
  const jsonStr = JSON.stringify(fc);
  const gzBuf = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), {level: 9});
  fs.writeFileSync(OUT_PATH, gzBuf);
  const jsonMb = (Buffer.byteLength(jsonStr, 'utf8') / (1024 * 1024)).toFixed(2);
  const gzMb = (gzBuf.length / (1024 * 1024)).toFixed(2);
  console.log(
    `Converted ${features.length} barrios to ${OUT_PATH} (${gzMb} MB gz, ${jsonMb} MB sin comprimir)`
  );
}

main();
