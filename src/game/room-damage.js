import { vector } from '../physics/room-shapes.js';
import { caps, colors } from '../materials/spray-kit.js';

// Project only persistent material data. A contact can reference entire
// meshes, other parts, and the live physics world.
const scalars = ('piece tool seed stage ordinal index axis variant shard x y bay span grain unmapped reach rehit ' +
  'scoring landing broken pane brittle filling deviceWear deviceHeld electric displayPressure film textileLoad ' +
  'pressure woodSpan woodDepth keyJoint cutFace wallFace').split(' ');
const vectors = ['localPoint', 'localNormal', 'inward', 'localKerf', 'point', 'paintNormal'];
const xyz = v => v.toArray().map(n => Math.round(n * 100000) / 100000);

function detail(h) {
  const d = { cut: h.cut, masonry: h.masonry, film: h.film, wearPart: h.deviceWear?.index,
    removedKeys: !!h.keyLoss, perforated: !!(h.film && h.deviceCuts?.size) };
  for (const key of scalars) {
    const v = h[key];
    if (typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v)) d[key] = v;
  }
  for (const k of vectors) if (h[k]) d[k] = h[k].toArray();
  for (const k of ['timber', 'seam', 'plaster']) {
    const site = h[k];
    if (!site) continue;
    d[k] = { ...site, panels: site.panels?.map(p => p.index) };
    for (const field of ['origin', 'normal', 'point', 'anchor', 'feed'])
      if (site[field]?.toArray) d[k][field] = site[field].toArray();
  }
  return d;
}

export function captureDamage(hits, paint) {
  const surfaces = [], last = new Map();
  function add(h) {
    if (h.kind === 'unknown') return;
    if (h.cut && !h.plaster && !h.timber && !h.masonry && !h.film && !h.electric &&
        !h.deviceWear && !h.keyLoss && !h.displayPressure && h.shard !== -1 && h.role !== 'brick') {
      const previous = last.get(h.piece);
      // Coalesce the same adjacent samples as the damage shader's field.
      if (previous && previous[1] === h.tool && Math.abs(previous[2] - h.cut.angle) < 0.04 &&
          h.localPoint.distanceToSquared(previous[4]) < 0.004 ** 2 && h.localNormal.dot(previous[5]) > 0.99) {
        previous[3] = Math.max(previous[3], h.cut.radius);
        return;
      }
      const row = [h.piece, h.tool, h.cut.angle, h.cut.radius, h.localPoint, h.localNormal];
      last.set(h.piece, row);
      surfaces.push(row);
    } else {
      last.delete(h.piece);
      surfaces.push(detail(h));
    }
  }
  let cursor = 0;
  for (let i = 0; i <= hits.length; i++) {
    while (paint[cursor]?.[0] === i) {
      const s = paint[cursor++][1], chart = s.chart;
      surfaces.push({ paint: !chart ? s : { ...s, chart: { ...chart, n: xyz(chart.n),
        up: xyz(chart.up), right: xyz(chart.right) } } });
      last.clear();
    }
    if (i === hits.length) break;
    if (hits[i].back) add(hits[i].back);
    add(hits[i]);
  }
  for (const row of surfaces) if (Array.isArray(row)) {
    row[4] = xyz(row[4]);
    row[5] = xyz(row[5]);
  }
  return surfaces;
}

export function* installDamage(surfaces, room, marks, walls, hits) {
  if (!Array.isArray(surfaces) || surfaces.length > 20000) throw Error('Invalid damage data');
  for (const d of surfaces) {
    const s = d.paint;
    if (s) {
      if (![s.x, s.y, s.x0, s.y0, s.plane, s.r, s.dose].every(n => Number.isFinite(n) && Math.abs(n) < 100) ||
          s.r <= 0 || s.r > 0.6 || Math.hypot(s.x - s.x0, s.y - s.y0) > 0.6 ||
          !Number.isInteger(s.color) || !colors[s.color] || !Number.isInteger(s.cap) || !caps[s.cap])
        throw Error('Invalid paint');
      if (s.chart) for (const k of ['n', 'up', 'right']) s.chart[k] = vector(s.chart[k]);
      marks.spray.raster(s, walls, hits.length);
    } else if (Array.isArray(d)) {
      const [piece, tool, angle, radius, point, normal] = d, p = room.parts[piece];
      if (!Number.isInteger(piece) || !p || !Number.isFinite(angle) || !(radius > 0 && radius < 1))
        throw Error('Invalid scar');
      marks.add({ piece, tool, cut: { angle, radius }, id: p.id, role: p.role, kind: p.kind,
        localPoint: vector(point), localNormal: vector(normal) });
    } else {
      const p = room.parts[d.piece];
      if (!Number.isInteger(d.piece) || !p) throw Error('Invalid material');
      const h = { ...d, id: p.id, kind: p.kind, role: p.role, profile: p.profile, study: p.study, weave: p.weave };
      for (const k of vectors) if (h[k]) h[k] = vector(h[k]);
      for (const site of [h.timber, h.seam, h.plaster]) if (site) {
        for (const k of ['origin', 'normal', 'point', 'anchor', 'feed'])
          if (Array.isArray(site[k])) site[k] = vector(site[k]);
        if (site.panels) site.panels = site.panels.map(i => room.parts[i]);
      }
      if (d.wearPart !== undefined) h.deviceWear = room.parts[d.wearPart];
      if (d.removedKeys) room.devices?.restoreKeys(h);
      room.mark(h);
      if (h.timber || h.seam || h.plaster || h.masonry) hits.push(h);
    }
    yield;
  }
}
